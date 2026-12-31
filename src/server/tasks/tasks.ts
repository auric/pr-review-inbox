// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The state writes of a task (docs/plans/review-v2/spec.md section 6.2). No other code writes task.state or task_part.state.
// Each write runs in a transaction, and a caller transaction makes it a savepoint: the caller writes its step row in the same commit.
// The caller runs every effect (a run start, a push, a notification) after the commit, from the new state.
import type { Database } from "bun:sqlite";
import { existsSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { initialTransition, transition } from "xstate";
import type { z } from "zod";
import { oneLine } from "../../shared/consult";
import {
  type AttachmentMeta,
  type BranchCheckDto,
  type BuildDto,
  type CiState,
  fileOnly,
  type IssueContext,
  type IssueSubtask,
  listedOnly,
  MAX_TASK_COMMANDS,
  type PartCiDto,
  type PartHold,
  type PointerLeave,
  type RepoTaskSettingsDto,
  type RepoTaskSettingsInput,
  type RunConflict,
  type RunUsage,
  type TaskAdviceDto,
  type TaskAnswersInput,
  type TaskCloseInput,
  type TaskCommandFindDto,
  type TaskConflict,
  type TaskCreateInput,
  type TaskDto,
  type TaskExternalInput,
  type TaskInterviewDto,
  type TaskIssueDto,
  type TaskPartDto,
  type TaskPlanAgainInput,
  type TaskPlanDto,
  type TaskPlanInput,
  type TaskPointDto,
  type TaskQuestionDto,
  type TaskRowDto,
  type TaskStepDto,
  type TheirCommitsDto,
  type taskDocInput,
  type taskSizeInput,
} from "../../shared/dto";
import type { FindingPayload } from "../../shared/review";
import { CHECK_EVENT, TEST_PASS_EVENT } from "../../shared/run-log";
import {
  type AllowEntry,
  allowEntry,
  allowWarning,
  assumptionRows,
  BASH_TIMEOUT_DEFAULT_SEC,
  BUILDS_AT_ONCE_DEFAULT,
  BUILT_PARTS,
  blockedBranch,
  branchName,
  byKind,
  type CiLook,
  clickReason,
  INTERVIEW_QUESTIONS,
  INTERVIEW_TURNS,
  type InstructDetail,
  type InterviewResult,
  interviewJsonSchema,
  interviewResult,
  JIRA_STATUS_AGE_MS,
  JIRA_VIEW_AGE_MS,
  MAX_OPEN_CAP,
  MAX_OPEN_DEFAULT,
  MERGE_CONFLICTED,
  nameClash,
  nameClashText,
  PART_STATE_TEXT,
  type PartKind,
  type PartState,
  PLAN_CHECK_TURNS,
  type PlanCheck,
  type PlanProblem,
  planCheckJsonSchema,
  planCheckResult,
  RUN_CANCELLED,
  ruledBranch,
  runLimitsOf,
  SHELL_WARNING_FIRST,
  type ShellMode,
  type SizeSource,
  type SpecResult,
  type StartMode,
  type StepDetail,
  type StepState,
  SUBTASKS_READ,
  specJsonSchema,
  specResult,
  stepDetail,
  stepStrip,
  subtasksFirst,
  subtasksKept,
  subtaskTally,
  TASK_DEFAULTS,
  TASK_DOCS,
  TASK_STATE_TEXT,
  type TaskBlocked,
  type TaskCommand,
  type TaskDoc,
  type TaskEnd,
  type TaskSettings,
  type TaskSize,
  type TaskState,
  taskBlocked,
  taskCommand,
  taskProfileId,
  taskSettings,
} from "../../shared/task";
import { otherOpen, otherState, type PartFacts, partWaits, repoHold, sortRuns } from "../../shared/task-status";
import { NoCloneLink } from "../bitbucket/errors";
import type { ForgeProvider } from "../bitbucket/provider";
import { JiraRefusedError } from "../context/jira";
import { FAILED as JIRA_FAILED, LIST_CHANGED } from "../context/routes";
import { ContextError, type ContextSource, type JiraTransition } from "../context/source";
import { readLinked, writeFetch } from "../context/task-fetch";
import { foundOf, type TaskFileOptions, taskFileContext, taskIssue } from "../context/task-file";
import { BUILD_COLUMNS, buildOf, type RawBuild, toBuild } from "../inbox/builds";
import { followKey } from "../inbox/queries";
import type { Live } from "../live";
import { log } from "../log";
import { interviewAgent, type Profile, planCheckAgent, profileOf, specAgent } from "../review/catalog";
import { DESCRIPTION_COLUMNS, type DescriptionRow, descriptionStale } from "../review/description-head";
import { gitEnv } from "../review/git";
import { titleFormatOf } from "../review/instructions";
import type { ReviewJobs, TaskRunStart } from "../review/jobs";
import { type Ending, judgeTask } from "../review/judge";
import { buildInterviewPrompt, buildPlanCheckPrompt, buildSpecPrompt } from "../review/prompt";
import { repoPath } from "../review/validate";
import { type ContextFile, noUrl, remoteHead, type SnapshotRepo } from "../review/workspace";
import { branchPrefixesOf, type Settings } from "../settings";
import { pinOf, pinWorkflow, presetAgents } from "./agents";
import { type AskDbRow, earlierAnswers, insertAssumed, moveAsk } from "./asks";
import { buildToolLines, capabilities, capabilityLines } from "./capabilities";
import { hostProgram } from "./checks";
import { addExternal, advanceExternal, approveExternal, externalDtos, openChecklist } from "./external";
import {
  dropFetched,
  type Fetched,
  fetchFiles,
  pickProblem,
  saveFetched,
  setInclude,
  TaskFileError,
  taskFileDto,
  taskFileDtos,
  usedBytes,
} from "./files";
import { approvalsOf, gateOf } from "./gates";
import { type CutStep, clearCutHooks, keepCut } from "./implement";
import {
  type Answer,
  afterAnswers,
  afterInterview,
  answerProblem,
  answersFile,
  checkQuestions,
  type QuestionRow,
  recommendedAnswer,
} from "./interview";
import {
  type CommandFindState,
  MARK,
  type PartEvent,
  type PlanCheckEvent,
  partMachine,
  RESTART_ITEM,
  type TaskEvent,
  taskMachine,
} from "./machine";
import {
  atLeast,
  checkLines,
  checkPlan,
  checkProposals,
  convertDocs,
  type Docs,
  docsLevel,
  type ListedRepo,
  levelDocs,
  NEW_COMMAND,
  type ParseError,
  type Plan,
  type PlanPart,
  parseDoc,
  renderDocs,
  renderLevel,
  repoListFile,
  sizeFloor,
  toPlan,
} from "./plan";
import { planChanges } from "./plan-changes";
import {
  CHECK_WAITS_TEXT,
  checkWaits,
  couldNotRepair,
  keepProblems,
  nextCheck,
  pendingCheck,
  planCheckFile,
  type Repair,
  repairNeeded,
  sentProblems,
} from "./plan-check";
import { ruledName } from "./preflight";
import { dropProposals, staleProposal } from "./proposals";
import { blockedPush } from "./push";
import { relatedWorkFile } from "./related";
import {
  editRows,
  fullPath,
  liveState,
  type PrRow,
  prRows,
  type RepoDeps,
  repoAskLines,
  repoDtos,
  resolveTaskRepos,
  saveMainRepo,
  type TaskRepoRow,
  taskRepos,
  type UpdateRepo,
  unsettled,
  updateRepos,
} from "./repos";
import { nextPart, type Schedule } from "./schedule";
import { checkRules, hostsOf, mergeAllow, originsOf } from "./shell";
import { partSkips } from "./skips";
import {
  approveSubtasks,
  checkSubtaskPlan,
  findWork,
  type PlannedPart,
  prHistoryFile,
  type SubtaskPlan,
  type SubtaskRow,
  saveSubtasks,
  specParts,
  stackParts,
  subtaskDtos,
  subtaskRows,
} from "./subtasks";
import { partComments, partPrs, taskSorts } from "./task-pr";
import { firstFree, pathBlock, remoteBranches, whyHeld } from "./worktree";

type TaskSizeInput = z.infer<typeof taskSizeInput>;

export type Advanced<S> =
  | { status: 200; state: S; version: number }
  | { status: 404; error: string }
  | { status: 409; error: string; state: S; version: number };

// version: task.version as the caller saw it. A part change raises the version of its task too.
export type TaskRef = { task: number; version: number };
// gate: the PR of the event passed its review rules (spec.md section 6.10). The machine reads it only for the gate events.
// unpushed: task_part.pushed is NULL (part-session.md section 9.3.2, guard of RESTART).
export type Facts = { gate?: boolean; unpushed?: boolean };

export const TASK_CHANGED = "The task changed on another page. Check it again.";
// spec.md section 6.35: the 409 texts of Reopen.
export const REOPEN_MERGED = "This task cannot open again. Its PRs merged, or it closed before the app could open a closed task.";
export const REOPEN_AGAIN = (key: string, branch: string) =>
  `A newer task of ${key} continued on ${branch}. Reopen that task, or start a new one. The folder of this task keeps its files.`;
export const REOPEN_OTHER = (key: string) => `Another task of ${key} is open. Finish or abandon that task first, then reopen this one.`;
// The ref of the needs_you event of a task that the restart recovery stopped, before "@" and the time (notify.ts).
export const RESTART_REF = "restart";

const SQL = {
  task: "SELECT state, stopped_from, closed_from, size, version, settings_json FROM task WHERE id = $id",
  part: "SELECT p.state, t.version FROM task_part p JOIN task t ON t.id = p.task WHERE p.id = $part AND p.task = $task",
  setTask: `UPDATE task SET state = $state, stopped_from = $stopped, closed_from = $closed, version = version + 1, updated_at = $now
    WHERE id = $id AND version = $version`,
  setPart: "UPDATE task_part SET state = $state, updated_at = $now WHERE id = $id",
  bump: "UPDATE task SET version = version + 1, updated_at = $now WHERE id = $id AND version = $version",
  // The tasks that worked at the last stop: a running Claude step, a step that ran or waited for the run slot (checks and commits have
  // no run), or a part that the loop built while no reason blocked it. A held part does not build. A describe run is no step of the task, and
  // neither is a second opinion (pushback.md section 6.23.12) or a command search (find-commands.md section 2.2).
  running: `SELECT t.id, t.version FROM task t WHERE EXISTS (SELECT 1 FROM review_run r WHERE r.task = t.id AND r.status = 'running'
        AND r.kind NOT IN ('describe', 'advice') AND r.idem_key IS NOT 'task:' || t.id || ':commands')
      OR EXISTS (SELECT 1 FROM task_step s WHERE s.task = t.id AND s.state IN ('waiting', 'running'))
      OR (t.state = 'implementing' AND t.blocked_json IS NULL AND EXISTS (SELECT 1 FROM task_part p WHERE p.task = t.id
        AND p.state = 'implementing' AND json_extract(p.blocked_json, '$.kind') IS NOT 'held'))
    ORDER BY t.id`,
  noReason: "SELECT * FROM task WHERE state = 'implementing' AND blocked_json IS NULL ORDER BY id",
  // The cut query reads cut_json first. loop.ts Q.criticRan counts no cancelled critic row.
  failSteps: `UPDATE task_step SET state = iif(kind = 'review' AND item = 'critic', 'cancelled', 'failed'), ended_at = $now,
      cut_json = NULL
    WHERE state IN ('waiting', 'running') AND id NOT IN (SELECT value FROM json_each($keep))`,
  // docs/plans/review-v2/part-session.md section 2.5: the Claude steps whose run the restart cut. A resolve step has no snapshot.
  cut: `SELECT id, task, part, run, kind, item, cut_json AS cut FROM task_step WHERE state = 'running' AND run IS NOT NULL
    AND part IS NOT NULL AND kind IN ('tests', 'implement', 'fix', 'instruct')
    AND (SELECT t.state FROM task t WHERE t.id = task_step.task) NOT IN ('done', 'failed')`,
  // fix-setup-checks.md section 3.3: every Claude step whose run the restart cut, also a resolve step, gets its hooks folders emptied.
  cutHooks: `SELECT id, task, part FROM task_step WHERE state = 'running' AND run IS NOT NULL AND part IS NOT NULL
    AND kind IN ('tests', 'implement', 'fix', 'instruct', 'resolve')`,
  // spec.md section 6.25.3: part rows hold reasons only while the task builds. part-session.md section 9.4 rule 6: held stays, unless
  // $all.
  clearWaits: `UPDATE task_part SET blocked_json = NULL WHERE task = $id AND blocked_json IS NOT NULL
    AND ($all OR json_extract(blocked_json, '$.kind') IS NOT 'held')`,
  // spec.md section 6.18.4, Restart: an update that ran at the last stop. The loop aborts its rebase or merge and resets every repository
  // to the heads before it (loop.ts recoverUpdates).
  // part-session.md section 9.5: the open step rows of the parts, oldest first, before failSteps ends them.
  open: `SELECT s.id, s.task, s.part, s.kind, s.item, s.state, s.run, p.ord, t.state AS task_state, p.state AS part_state,
      CASE p.kind WHEN 'spec' THEN t.key || ' (plan)' END AS spec
    FROM task_step s JOIN task t ON t.id = s.task LEFT JOIN task_part p ON p.id = s.part
    WHERE s.state IN ('waiting', 'running') ORDER BY s.id`,
  building: `SELECT p.id, p.ord, CASE p.kind WHEN 'spec' THEN t.key || ' (plan)' END AS spec FROM task_part p JOIN task t ON t.id = p.task
    WHERE p.task = $task AND p.state = 'implementing'
    AND json_extract(p.blocked_json, '$.kind') IS NOT 'held' ORDER BY p.ord`,
  restartUpdates: `UPDATE task_step SET detail_json = json_insert(json_set(detail_json, '$.update.result', 'restart'), '$.notes[#]',
      iif(item = '${RESTART_ITEM}', 'The app stopped during Start this part again. The part keeps its commits.', 'The app stopped during the update.'))
    WHERE kind = 'update' AND state IN ('waiting', 'running') AND json_type(detail_json, '$.update') = 'object'`,
  noteRestart: "INSERT INTO task_event (task, kind, ref, created_at) VALUES ($task, 'needs_you', $ref, $now) ON CONFLICT DO NOTHING",
  // ps4-plan.md WP-7: the result "stopped" gives the text back to the box (spec.md section 6.18.1). A running row ends by its run.
  stopSends: `UPDATE task_step SET detail_json = json_set(detail_json, '$.instruct.result', 'stopped')
    WHERE task = $task AND ($part IS NULL OR part = $part) AND kind = 'instruct' AND state IN ('waiting', 'running')
      AND json_type(detail_json, '$.instruct') = 'object' AND json_extract(detail_json, '$.instruct.result') IS NULL`,
  openSends: `SELECT id, part FROM task_step WHERE task = $task AND ($part IS NULL OR part = $part) AND kind = 'instruct'
    AND state IN ('waiting', 'running')`,
  asksFrom: `SELECT a.value AS ask FROM task_step s, json_each(s.detail_json, '$.asks') a WHERE s.part = $part AND s.id >= $from`,
  // The own reviews of one repository at one commit that failed for a reason of the review itself. workspace: the run did not reach Claude.
  reviewFails: `SELECT MAX(s.id) AS id, COUNT(*) AS n FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.part = $part
    AND s.kind = 'review' AND s.item = 'review' AND s.state = 'failed' AND r.idem_key LIKE $key
    AND COALESCE(r.error_kind, '') NOT IN ('usage_limit', 'auth', 'restart', 'workspace')`,
  reviewOk: `SELECT 1 FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.part = $part AND s.kind = 'review' AND s.item = 'review'
    AND s.state = 'ok' AND r.idem_key LIKE $key`,
  cancelSends: `UPDATE task_step SET state = 'cancelled', ended_at = $now, detail_json = json_insert(detail_json, '$.notes[#]', $note)
    WHERE task = $task AND ($part IS NULL OR part = $part) AND kind = 'instruct' AND state = 'waiting'`,
  cancelRepairs: `UPDATE task_step SET state = 'cancelled', ended_at = $now, detail_json = json_insert(detail_json, '$.notes[#]', $note)
    WHERE task = $task AND ($part IS NULL OR part = $part) AND kind = 'fix' AND item = 'repair' AND state = 'waiting'`,
  cancelFixes: `UPDATE task_step SET state = 'cancelled', ended_at = $now, detail_json = json_insert(detail_json, '$.notes[#]', $note)
    WHERE task = $task AND ($part IS NULL OR part = $part) AND kind = 'fix' AND item IN ('points', 'pushback') AND state = 'waiting'`,
  // spec.md AC-PRG122. The one-PR route names the branch.
  appOpened: `SELECT 1 FROM task_step s JOIN pull_request p ON p.id = $pr
    WHERE s.id = (SELECT MAX(id) FROM task_step WHERE part = $part AND kind = 'pr' AND state = 'ok' AND item IN ($name, $branch))
      AND json_extract(s.detail_json, '$.byApp') = 1 AND (p.seen_at IS NULL OR p.seen_at < s.ended_at)`,
  mergedMulti: `SELECT * FROM task_part p WHERE task = $task AND state = 'merged' AND adopted = 0
    AND EXISTS (SELECT 1 FROM task_pr x WHERE x.part = p.id)`,
  mergedParts: "SELECT id FROM task_part WHERE task = $task AND state = 'merged'",
};

export const SEND_STOPPED = "Stopped. The message did not run. The text is back in the box.";
export const REPAIR_STOPPED = "Stopped. The search for a fix did not start.";
export const FIX_STOPPED = "Stopped. The fix of the review points that you chose did not start.";
// spec.md AC-PRG39: the work of the follow-up rows from the row `from` on is undone or never ran, so each decision that they changed is an
// assumption again.
export function revertAsks(db: Database, task: number, part: number, from: number, now = Date.now()) {
  for (const { ask } of db.query(SQL.asksFrom).all({ part, from }) as { ask: number }[]) moveAsk(db, task, ask, "REVERT", null, now);
}

// The start of review_run.idem_key of the own reviews of a part at one commit. repo: the task_repo ID, null for the main repository.
export const ownReviewKey = (task: number, part: number, repo: number | null, head: string) =>
  `task:${task}:part:${part}:review:${repo === null ? "" : `${repo}:`}${head}:`;
// spec.md AC-PRG43: after so many failed own reviews of one repository at one commit, the build goes on without one. Returns the step of
// the last one, null while the review is still due or one ended ok.
const REVIEW_TRIES = 2;
export function reviewGivenUp(db: Database, part: number, key: string): number | null {
  const at = { part, key: `${key}%` };
  const r = db.query(SQL.reviewFails).get(at) as { id: number | null; n: number };
  return r.n >= REVIEW_TRIES && !db.query(SQL.reviewOk).get(at) ? r.id : null;
}

function appOpened(db: Database, r: Pick<PrRow, "project" | "repo" | "role" | "branch" | "part" | "pr">): boolean {
  const name = `${r.project}/${r.repo}`;
  return !!db.query(SQL.appOpened).get({ pr: r.pr, part: r.part, name, branch: r.role === "main" ? r.branch : name });
}

// ps4-plan.md WP-7: a Stop of the task, a Skip, or a Start again of the part ends each message that waits for the next GO. part null:
// every part of the task. fix-setup-checks.md section 6.2: a waiting repair row ends too, and so does a waiting fix of review points.
export function stopSends(db: Database, task: number, part: number | null, now = Date.now()) {
  const open = db.query(SQL.openSends).all({ task, part }) as { id: number; part: number }[];
  for (const s of open) revertAsks(db, task, s.part, s.id, now);
  db.query(SQL.stopSends).run({ task, part });
  db.query(SQL.cancelSends).run({ task, part, now, note: SEND_STOPPED });
  db.query(SQL.cancelFixes).run({ task, part, now, note: FIX_STOPPED });
  cancelRepairs(db, task, part, now);
  dropProposals(db, task, part);
}
// fix-setup-checks.md section 6.2: a Hold of the part ends its waiting repair row too.
export function cancelRepairs(db: Database, task: number, part: number | null, now = Date.now()) {
  db.query(SQL.cancelRepairs).run({ task, part, now, note: REPAIR_STOPPED });
}

type StateRow = {
  state: TaskState;
  stopped_from: TaskState | null;
  closed_from: TaskState | null;
  size: TaskSize | null;
  version: number;
  settings_json: string;
};

function write(db: Database, sql: string, params: Record<string, string | number | null>) {
  // The version check of the same statement. The read in the same transaction already saw this version.
  if (db.query(sql).run(params).changes !== 1) throw new Error(TASK_CHANGED);
}

// add-repo.md section 12.4: another repository of a merged part goes on. merged-below.md: or a merged part is not in the target, and the
// part that took its PR has merged. A task from before that rule has such parts.
function otherGoesOn(db: Database, task: number): boolean {
  const merged = db.query(SQL.mergedMulti).all({ task }) as PartRow[];
  const t = merged.length ? taskRow(db, task) : null;
  if (
    t !== null &&
    merged.some((p) => {
      const rows = prRows(db, t, p);
      return otherOpen(rows) || unsettled(p.state, rows).length > 0;
    })
  )
    return true;
  return (db.query(SQL.mergedParts).all({ task }) as { id: number }[]).some((p) => (awayOf(db, p.id)?.state ?? "waits") !== "waits");
}

// The guard nothingLeft of ALL_MERGED.
export const nothingLeft = (db: Database, task: number) => !openChecklist(db, task) && !otherGoesOn(db, task);

// _facts: the task machine reads no fact of the caller (spec-pr-path.md section 3.2). The callers keep the argument of advancePart.
export function advance(db: Database, ref: TaskRef, event: TaskEvent, _facts: Facts = {}, now = Date.now()): Advanced<TaskState> {
  return db.transaction((): Advanced<TaskState> => {
    const row = db.query(SQL.task).get({ id: ref.task }) as StateRow | null;
    if (!row) return { status: 404, error: "Task not found." };
    if (row.version !== ref.version) return { status: 409, error: TASK_CHANGED, state: row.state, version: row.version };
    const snapshot = taskMachine.resolveState({
      value: row.state,
      context: {
        size: row.size,
        stoppedFrom: row.stopped_from,
        openChecklist: openChecklist(db, ref.task),
        closedFrom: row.closed_from,
        otherOpen: otherGoesOn(db, ref.task),
      },
    });
    if (!snapshot.can(event)) return { status: 409, error: TASK_STATE_TEXT[row.state], state: row.state, version: row.version };
    const [next] = transition(taskMachine, snapshot, event);
    const state = next.value as TaskState;
    // spec.md section 6.35: CLOSE stores the state before it, and a CLOSE of a done task keeps the stored value. CLOSE and REOPEN keep
    // stopped_from, so RESUME works after a Reopen.
    const keep = event.type === "CLOSE" || event.type === "REOPEN";
    const closed = event.type === "CLOSE" ? (row.state === "done" ? row.closed_from : row.state) : null;
    const stopped = keep ? row.stopped_from : state === "stopped" ? row.state : null;
    write(db, SQL.setTask, { id: ref.task, version: ref.version, state, stopped, closed, now });
    // ps4-plan.md section 2.6: Stop and ready keep a held part row. CLOSE and FAIL clear it. spec.md section 6.35: a CLOSE that REOPEN
    // can undo keeps it.
    const all = state === "stopped" || state === "ready" || closed !== null ? 0 : 1;
    if (state !== "implementing") db.query(SQL.clearWaits).run({ id: ref.task, all });
    if (state === "stopped") stopSends(db, ref.task, null, now);
    // fix-setup-checks.md section 6.3: Close, the last merge, and a failure drop the open command changes too.
    if (state === "done" || state === "failed") dropProposals(db, ref.task, null);
    // part-session.md section 9.3.1: ALL_MERGED and CLOSE delete the transcripts of the task.
    if (state === "done") dropSessions(db, { task: ref.task });
    return { status: 200, state, version: ref.version + 1 };
  })();
}

export function advancePart(
  db: Database,
  ref: TaskRef & { part: number },
  event: PartEvent,
  facts: Facts = {},
  now = Date.now(),
): Advanced<PartState> {
  return db.transaction((): Advanced<PartState> => {
    const row = db.query(SQL.part).get({ part: ref.part, task: ref.task }) as { state: PartState; version: number } | null;
    if (!row) return { status: 404, error: "Part not found." };
    if (row.version !== ref.version) return { status: 409, error: TASK_CHANGED, state: row.state, version: row.version };
    const snapshot = partMachine.resolveState({
      value: row.state,
      context: { gate: facts.gate === true, unpushed: facts.unpushed === true },
    });
    if (!snapshot.can(event))
      return { status: 409, error: `This part is ${PART_STATE_TEXT[row.state].toLowerCase()}.`, state: row.state, version: row.version };
    const [next] = transition(partMachine, snapshot, event);
    const state = next.value as PartState;
    write(db, SQL.bump, { id: ref.task, version: ref.version, now });
    db.query(SQL.setPart).run({ id: ref.part, state, now });
    // part-session.md section 9.3.2: the transcript of a part goes when its PR merges or declines, the part is skipped, or it starts
    // again.
    if (SESSION_ENDS.has(state) || event.type === "RESTART") dropSessions(db, { part: ref.part });
    return { status: 200, state, version: ref.version + 1 };
  })();
}

// spec.md section 6.14 and part-session.md sections 9.3.4 and 9.5 (Q-SM2): a step that ran at the last stop has no process now, so it
// ends failed. A critic row ends cancelled, so the critic runs again (user decision of 2026-11-14). An interview or spec task stops,
// so Resume runs its run again. Each task that stops gets one needs_you event (spec.md section 6.13). A task that builds or follows up
// keeps its state: each part with an open step row gets the reason error/restart, or the reason update for an update. A part that
// built between two steps gets error/restart with no step. Held and waiting part rows stay, and so does a waiting message (ps4-plan.md
// WP-7). A task with no part yet, or with a part that the scheduler starts, gets error/restart with no part: no driver starts by itself
// after a restart. A task whose planned parts all wait gets no reason. Call it before the run recovery (run-rows.ts SQL.recover), which
// ends the runs themselves with kind restart. dataDir: the data folder. With it, a cut run whose snapshot passes the checks keeps its
// work (implement.ts keepCut).
// spec.md section 6.22.5: the only writer of task.docs_json.check other than a new plan. It acts only when the check and the stored plan
// both have version (the version guard), and the machine takes the event. fields: the other fields of the check. true: it wrote.
export function moveCheck(
  db: Database,
  id: number,
  version: number,
  event: PlanCheckEvent["type"],
  fields: Partial<Omit<PlanCheck, "state" | "version">> = {},
  now = Date.now(),
): boolean {
  const t = taskRow(db, id);
  const docs = t && docsOf(t);
  const c = docs?.check;
  if (!t || !docs || !c || c.version !== version || docs.version !== version) return false;
  const state = nextCheck(c.state, event);
  if (state === null) return false;
  patch(db, id, t.version, { docs_json: JSON.stringify({ ...docs, check: { ...c, ...fields, state } }) }, now);
  return true;
}

export const CHECK_RESTART_TEXT = "The app stopped during the plan check.";

// part: the ord of a code part, or the name of the spec part (spec-pr-path.md section 4.7).
export const RESTART_TEXT = (part: number | string | null) =>
  `Needs you: the app stopped during the work on ${part === null ? "the task" : typeof part === "string" ? part : `part ${part}`}. Continue goes on from there.`;
export const UPDATE_RESTART = "The update stopped: the app stopped during the update. The branch is as it was.";
export function recoverTasks(db: Database, now = Date.now(), dataDir?: string) {
  db.transaction(() => {
    const tasks = db.query(SQL.running).all() as { id: number; version: number }[];
    const cut = dataDir === undefined ? [] : (db.query(SQL.cut).all() as CutStep[]);
    const hooked = dataDir === undefined ? [] : (db.query(SQL.cutHooks).all() as Pick<CutStep, "id" | "task" | "part">[]);
    const all = db.query(SQL.open).all() as {
      id: number;
      task: number;
      part: number | null;
      kind: string;
      item: string | null;
      state: string;
      run: number | null;
      ord: number | null;
      task_state: string;
      part_state: string | null;
      spec: string | null;
    }[];
    // ps4-plan.md WP-7: a message that never ran on a part in its build stays waiting for the next GO of that part. The reason of the part
    // can come from another row, and Continue puts only the step of a reason in the queue again. A built part keeps the WP-3 rule. A
    // stopped task has no GO, so its message fails.
    const keep = all.filter(
      (o) =>
        o.kind === "instruct" &&
        o.state === "waiting" &&
        o.run === null &&
        o.part_state === "implementing" &&
        o.task_state === "implementing",
    );
    const open = all.filter((o) => !keep.includes(o));
    for (const { id } of db.query(Q.waitingChecks).all() as { id: number }[]) {
      const v = docsOf(taskRow(db, id) as TaskRow)?.check?.version;
      if (v !== undefined) moveCheck(db, id, v, "STOPPED", { text: CHECK_RESTART_TEXT }, now);
    }
    db.query(SQL.restartUpdates).run();
    db.query(SQL.failSteps).run({ now, keep: JSON.stringify(keep.map((o) => o.id)) });
    for (const s of hooked) clearCutHooks(db, dataDir as string, s);
    for (const s of cut) keepCut(db, dataDir as string, s);
    for (const { id } of tasks) {
      const t = taskRow(db, id);
      // A done or failed task refuses STOP and keeps its state.
      if (t?.state !== "implementing" && t?.state !== "ready") {
        if (t && advance(db, { task: id, version: t.version }, { type: "STOP" }, {}, now).status === 200)
          db.query(SQL.noteRestart).run({ task: id, ref: `${RESTART_REF}@${now}`, now });
        continue;
      }
      // jenkins-logs.md section 4: a cut look (kind question) leaves its part as it was. Its row only failed above.
      const mine = open.filter((o) => o.task === id && o.kind !== "question");
      const cutParts = new Set(mine.map((o) => o.part));
      for (const part of cutParts) {
        const rows = mine.filter((o) => o.part === part);
        const update = rows.find((o) => o.kind === "update" && o.item !== RESTART_ITEM);
        const last = rows.at(-1) as (typeof rows)[number];
        const b: TaskBlocked = update
          ? { kind: "update", step: update.id, text: UPDATE_RESTART }
          : { kind: "error", cause: "restart", step: last.id, text: RESTART_TEXT(last.spec ?? last.ord) };
        holdBlocked(db, taskRow(db, id) as TaskRow, b, now);
      }
      if (t.state !== "implementing") continue;
      for (const p of db.query(SQL.building).all({ task: id }) as { id: number; ord: number; spec: string | null }[])
        if (!cutParts.has(p.id)) {
          const b: TaskBlocked = { kind: "error", cause: "restart", step: null, part: p.id, text: RESTART_TEXT(p.spec ?? p.ord) };
          holdBlocked(db, taskRow(db, id) as TaskRow, b, now);
        }
    }
    for (const t of db.query(SQL.noReason).all() as TaskRow[]) {
      const rows = db.query(Q.parts).all({ id: t.id }) as PartRow[];
      if (rows.length && !scheduleOf(db, t, rows)?.starts.length) continue;
      setBlocked(db, { task: t.id, version: t.version }, { kind: "error", cause: "restart", step: null, text: RESTART_TEXT(null) }, now);
    }
  })();
}

// ---------- Part sessions (part-session.md sections 2.2 and 5.3) ----------

// The part states that end the transcript of a part.
export const SESSION_ENDS = new Set<PartState>(["merged", "declined", "abandoned"]);
export type SessionHeads = { taskRepo: number; head: string }[];
export type PartSession = {
  part: number;
  sessionId: string | null;
  file: string | null;
  sha256: string | null;
  heads: SessionHeads;
  context: number | null;
  runs: number;
};

const SESSION_SQL = {
  get: "SELECT part, session_id, file, file_sha256, heads_json, context_tokens, runs FROM task_part_session WHERE part = $part",
  save: `INSERT INTO task_part_session (part, session_id, file, file_sha256, heads_json, context_tokens, runs, updated_at)
    VALUES ($part, $id, $file, $sha, $heads, $context, 1, $now)
    ON CONFLICT (part) DO UPDATE SET session_id = excluded.session_id, file = excluded.file, file_sha256 = excluded.file_sha256,
      heads_json = excluded.heads_json, context_tokens = excluded.context_tokens, runs = runs + 1, updated_at = excluded.updated_at`,
  heads: "UPDATE task_part_session SET heads_json = $heads, updated_at = $now WHERE part = $part",
  files: `SELECT s.part, s.file FROM task_part_session s JOIN task_part p ON p.id = s.part
    WHERE ($task IS NULL OR p.task = $task) AND ($part IS NULL OR s.part = $part)`,
  drop: "DELETE FROM task_part_session WHERE part = $part",
};

export const sha256File = (file: string) => new Bun.CryptoHasher("sha256").update(readFileSync(file)).digest("hex");

export function partSession(db: Database, part: number): PartSession | null {
  const r = db.query(SESSION_SQL.get).get({ part }) as {
    part: number;
    session_id: string | null;
    file: string | null;
    file_sha256: string | null;
    heads_json: string;
    context_tokens: number | null;
    runs: number;
  } | null;
  if (!r) return null;
  return {
    part: r.part,
    sessionId: r.session_id,
    file: r.file,
    sha256: r.file_sha256,
    heads: JSON.parse(r.heads_json) as SessionHeads,
    context: r.context_tokens,
    runs: r.runs,
  };
}

// A kept transcript leaves the disk. Its folder goes too when nothing else is in it.
function removeTranscript(file: string) {
  try {
    rmSync(file, { force: true });
    rmdirSync(dirname(file));
  } catch {}
}

// Stores the transcript of a session run that ended ok, and deletes the older file, so a part keeps one transcript.
export function saveSession(
  db: Database,
  part: number,
  s: { id: string | null; file: string; heads: SessionHeads; context: number | null },
  now = Date.now(),
) {
  const old = partSession(db, part)?.file;
  db.query(SESSION_SQL.save).run({
    part,
    id: s.id,
    file: s.file,
    sha: sha256File(s.file),
    heads: JSON.stringify(s.heads),
    context: s.context,
    now,
  });
  if (old && old !== s.file && existsSync(old)) rmSync(old, { force: true });
}

// part-session.md section 2.2, What moves the session heads: an app commit of the work of the session.
export const moveHeads = (db: Database, part: number, heads: SessionHeads, now = Date.now()) =>
  db.query(SESSION_SQL.heads).run({ part, heads: JSON.stringify(heads), now });

// Deletes the kept transcripts and the session rows of one part or of every part of a task.
export function dropSessions(db: Database, of: { part: number } | { task: number }) {
  const rows = db.query(SESSION_SQL.files).all({
    task: "task" in of ? of.task : null,
    part: "part" in of ? of.part : null,
  }) as { part: number; file: string | null }[];
  for (const r of rows) {
    if (r.file) removeTranscript(r.file);
    db.query(SESSION_SQL.drop).run({ part: r.part });
  }
}

// ---------- The task service (spec.md sections 6.1 to 6.5 and 6.11) ----------

export type TaskRow = {
  id: number;
  project: string;
  repo: string;
  key: string;
  title: string;
  origin_pr: number | null;
  state: TaskState;
  stopped_from: TaskState | null;
  size: TaskSize | null;
  size_by: SizeSource | null;
  target_branch: string;
  base_commit: string | null;
  spec_dir: string;
  spec_branch: string | null;
  issue_json: string | null;
  docs_json: string | null;
  estimate_json: string | null;
  settings_json: string;
  blocked_json: string | null;
  version: number;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
  // spec.md section 6.35: the state before Close. null: no Reopen.
  closed_from: TaskState | null;
  closed_as: TaskEnd | null;
  profile: string | null;
  // spec.md section 6.20.8: 1 builds the Jira sub-tasks of key, one PR per part.
  subtasks: number;
  // writing-subagents.md R6: the workflow pin (agents.ts WorkflowPin). null: App steps.
  workflow_json: string | null;
  // The note of the user for every Claude step (066_task_note.sql). null: no note.
  note: string | null;
  // task-commands.md section 3.1: the command list of the task. null: no approved plan, so the defaults of the repository apply.
  commands_json: string | null;
};

const Q = {
  row: "SELECT * FROM task WHERE id = $id",
  open: "SELECT * FROM task WHERE project = $project AND repo = $repo AND key = $key AND state NOT IN ('done', 'failed')",
  sameBranch: `SELECT n.task AS id, n.branch FROM task_part n JOIN task_part o ON o.branch = n.branch
    WHERE o.task = $task AND n.task > $task AND o.adopted = 0 AND n.adopted = 0 AND o.state <> 'planned' AND n.state <> 'planned'
    ORDER BY n.id DESC`,
  list: "SELECT * FROM task WHERE $all OR state NOT IN ('done', 'failed') ORDER BY updated_at DESC, id DESC LIMIT 200",
  insert: `INSERT INTO task (project, repo, key, title, origin_pr, state, target_branch, spec_dir, issue_json, profile, subtasks,
      workflow_json, note, created_at, updated_at)
    VALUES ($project, $repo, $key, $title, $origin, $state, $target, $spec_dir, $issue, $profile, $subtasks, $workflow, $note, $now, $now)
    RETURNING id`,
  // spec.md section 6.20.5: the part rows of an approved sub-task plan. ord: the plan part number; a tracked PR comes after the parts.
  insertPart: `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, pr, remote_pr, state, keys_json, start_mode, spec_dir, adopted,
      created_at, updated_at)
    VALUES ($task, $ord, $kind, $title, $branch, $base, $pr, $remote, $state, $keys, $start, $spec_dir, $adopted, $now, $now) RETURNING id`,
  afterPart: "UPDATE task_part SET after_part = $after WHERE id = $id",
  // spec.md section 6.20.11: the tasks that the status read of the sync covers.
  subtaskTasks: "SELECT id FROM task WHERE subtasks = 1 AND state NOT IN ('done', 'failed') ORDER BY id",
  subtaskStatus: "UPDATE task_subtask SET status = $status, category = $category, status_at = $at WHERE task = $task AND key = $key",
  // spec.md section 6.20.14: a key that is new in Jira after the approval, and a key that Jira no longer lists.
  subtaskNew: `INSERT INTO task_subtask (task, key, ord, summary, status, category, issue_json, links_json, read_at, status_at, added_at)
    VALUES ($task, $key, $ord, $summary, $status, $category, NULL, '[]', $at, $at, $at)`,
  subtaskGone: "UPDATE task_subtask SET removed_at = $at WHERE task = $task AND key = $key AND removed_at IS NULL",
  subtaskBack: "UPDATE task_subtask SET removed_at = NULL WHERE task = $task AND key = $key",
  // "Read Jira again" (spec.md section 6.20.12). A done sub-task keeps its last text and links.
  subtaskRead: `UPDATE task_subtask SET summary = $summary, status = $status, category = $category, issue_json = COALESCE($issue, issue_json),
      links_json = COALESCE($links, links_json), read_at = $at, status_at = $at
    WHERE task = $task AND key = $key`,
  setIssue: "UPDATE task SET issue_json = $issue WHERE id = $id",
  // "Ask Claude again" (spec.md section 6.20.4): the text of the user as an answered question of its own round.
  lastRound: "SELECT COALESCE(MAX(round), 0) AS round FROM task_question WHERE task = $task",
  againQuestion: `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, answer_json, step, asked_at,
      answered_at, state)
    VALUES ($task, 'interview', $round, 0, 'What should the new plan change?', 'You asked Claude to write the plan again.', 'text', '[]',
      NULL, $answer, NULL, $now, $now, 'answered')`,
  lastProfile: "SELECT profile FROM task WHERE project = $project AND repo = $repo AND profile IS NOT NULL ORDER BY id DESC LIMIT 1",
  pr: "SELECT id, project, repo, target_branch FROM pull_request WHERE id = $id",
  prTask: "SELECT 1 FROM pr_task WHERE pr = $pr AND key = $key",
  context: "SELECT json FROM task_context WHERE pr = $pr AND key = $key",
  storeContext: `INSERT INTO task_context (pr, key, source, json, fetched_at) VALUES ($pr, $key, 'jira', $json, $at)
    ON CONFLICT (pr, key) DO UPDATE SET source = excluded.source, json = excluded.json, fetched_at = excluded.fetched_at`,
  parts: "SELECT * FROM task_part WHERE task = $id ORDER BY ord",
  // The parts that changed another repository.
  multi: "SELECT * FROM task_part p WHERE task = $id AND EXISTS (SELECT 1 FROM task_pr x WHERE x.part = p.id)",
  partPr: `SELECT p.reviewers_json, ${DESCRIPTION_COLUMNS} FROM pull_request p WHERE p.id = $id`,
  // jenkins-logs.md section 4: the looks at the red builds of a part, and the newest fix of the finding of one look.
  looks: "SELECT id, state, detail_json FROM task_step WHERE part = $part AND kind = 'question' ORDER BY id DESC",
  lookFix: `SELECT id, state, detail_json FROM task_step WHERE part = $part AND kind = 'instruct'
    AND json_extract(detail_json, '$.instruct.ci.look') = $look ORDER BY id DESC LIMIT 1`,
  lowerPr: "SELECT state, source_head FROM pull_request WHERE id = $id",
  // AC-PRG194.
  unsent: `SELECT json_extract(detail_json, '$.unsent.text') AS text FROM task_step WHERE part = $part
    AND json_extract(detail_json, '$.unsent.head') = $head ORDER BY id DESC LIMIT 1`,
  // The parts of the listed tasks (rowDtos). One pass over the open steps serves every part, because task_step has no index by part.
  rowParts: `SELECT p.*, pr.state AS pr_state, pr.source_head, ${BUILD_COLUMNS},
      EXISTS (SELECT 1 FROM comment c WHERE c.pr = p.pr)
        OR EXISTS (SELECT 1 FROM task_pr x JOIN comment c ON c.pr = x.pr WHERE x.part = p.id) AS talks,
      EXISTS (SELECT 1 FROM task_pr x WHERE x.part = p.id) AS multi,
      EXISTS (SELECT 1 FROM task_base_change b JOIN task_repo r ON r.id = b.task_repo
        LEFT JOIN task_pr x ON x.part = b.part AND x.task_repo = b.task_repo
        WHERE b.part = p.id AND CASE r.role WHEN 'main' THEN p.head IS NOT NULL ELSE x.state <> 'merged' AND x.head <> x.base_commit END) AS picked,
      EXISTS (SELECT 1 FROM pr_merge_result m WHERE m.pr = p.pr AND m.merge_result IS NOT NULL)
        OR EXISTS (SELECT 1 FROM task_pr x JOIN pr_merge_result m ON m.pr = x.pr WHERE x.part = p.id AND m.merge_result IS NOT NULL) AS clash,
      p.id IN (SELECT part FROM task_step WHERE state IN ('waiting', 'running') AND part IS NOT NULL) AS working
    FROM task_part p LEFT JOIN pull_request pr ON pr.id = p.pr LEFT JOIN pr_build pb ON pb.pr = p.pr
    WHERE p.task IN (SELECT value FROM json_each($ids)) ORDER BY p.task, p.ord`,
  rowChecklist: `SELECT task, COUNT(*) AS n FROM task_external WHERE state = 'open' AND task IN (SELECT value FROM json_each($ids))
    GROUP BY task`,
  questions: "SELECT * FROM task_question WHERE task = $id ORDER BY round, ord, id",
  // cut_json can hold a large snapshot while a step runs, and no view needs it.
  lostPush: "SELECT 1 FROM task_step WHERE part = $part AND kind = 'push' AND json_extract(detail_json, '$.lost') = 1 LIMIT 1",
  steps: `SELECT id, part, ord, kind, run, state, attempt, item, detail_json, started_at, ended_at FROM task_step WHERE task = $id
    ORDER BY id DESC LIMIT 50`,
  // The extra pass over the changed tests of an own review: its result, or 1 in running while it works.
  testPass: `SELECT json_extract(summary_json, '$.testPass') AS result, status = 'running'
      AND EXISTS (SELECT 1 FROM run_event WHERE run = $run AND id = '${TEST_PASS_EVENT}start')
      AND NOT EXISTS (SELECT 1 FROM run_event WHERE run = $run AND id LIKE '${CHECK_EVENT}%') AS running
    FROM review_run WHERE id = $run`,
  busy: "SELECT 1 FROM task_step WHERE task = $id AND state IN ('waiting', 'running')",
  session: `SELECT 1 FROM task_step WHERE part = $part AND state = 'running' AND run IS NOT NULL
    AND kind IN ('implement', 'fix', 'instruct')`,
  stepInsert: `INSERT INTO task_step (task, kind, run, state, ord, item, started_at)
    VALUES ($task, $kind, $run, 'running', (SELECT COALESCE(MAX(ord), 0) + 1 FROM task_step WHERE task = $task), $item, $now)
    RETURNING id`,
  // spec.md section 6.22.5, Restart: the checks that wait or run.
  waitingChecks: "SELECT id FROM task WHERE json_extract(docs_json, '$.check.state') IN ('pending', 'repairing')",
  stepEnd: "UPDATE task_step SET state = $state, ended_at = $now WHERE run = $run AND state = 'running' RETURNING id",
  question: `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, step, asked_at, cause)
    VALUES ($task, 'interview', $round, $ord, $text, $why, $kind, $options, $recommended, $step, $now, 'decision')`,
  // The newest interview result: the answer column of its run (judgeTask).
  interview: `SELECT r.answer FROM task_step s JOIN review_run r ON r.id = s.run
    WHERE s.task = $id AND s.kind = 'interview' AND r.answer IS NOT NULL ORDER BY s.id DESC LIMIT 1`,
  settings: "SELECT * FROM repo_task_settings WHERE project = $project AND repo = $repo",
  // last_base: the base branch of the approved plan, the first pick of the next task (spec.md section 6.16.3). commands: the defaults with
  // the new commands of the plan (task-commands.md R1).
  approve: `INSERT INTO repo_task_settings (project, repo, commands_json, warned_at, last_base, updated_at)
    VALUES ($project, $repo, $commands, $warned, $base, $now)
    ON CONFLICT (project, repo) DO UPDATE SET commands_json = excluded.commands_json,
      warned_at = COALESCE(repo_task_settings.warned_at, excluded.warned_at), last_base = excluded.last_base, updated_at = excluded.updated_at`,
  lastBase: "SELECT last_base FROM repo_task_settings WHERE project = $project AND repo = $repo",
  // spec.md section 6.16.5, Proposals: a proposed repository has access none until Add.
  dropProposals: "DELETE FROM task_repo WHERE task = $task AND role = 'added' AND proposal = 'proposed'",
  propose: `INSERT OR IGNORE INTO task_repo (task, role, project, repo, depth, access, proposal, proposal_reason, created_at)
    VALUES ($task, 'added', $project, $repo, 0, 'none', 'proposed', $reason, $now)`,
  proposal: "SELECT role, project, repo, proposal FROM task_repo WHERE id = $id AND task = $task",
  choose: "UPDATE task_repo SET proposal = $proposal, access = $access, base_branch = $base WHERE id = $id",
  // spec.md section 6.16.3: the base pick of a repository other than the main one, and its last pick at the plan approval.
  repoBase: "UPDATE task_repo SET base_branch = $base WHERE id = $id",
  lastBasePick: `INSERT INTO repo_task_settings (project, repo, last_base, updated_at) VALUES ($project, $repo, $base, $now)
    ON CONFLICT (project, repo) DO UPDATE SET last_base = excluded.last_base, updated_at = excluded.updated_at`,
  openPr: `SELECT id FROM pull_request WHERE project = $project AND repo = $repo AND source_branch = $branch AND target_branch = $base
    AND state = 'OPEN' ORDER BY id DESC LIMIT 1`,
  // branch_prefix stays in the table. No code reads or writes it (spec.md section 6.16.1).
  saveSettings: `INSERT INTO repo_task_settings (project, repo, spec_dir, line_budget, max_open, approvals, commands_json,
      test_globs_json, exclude_globs_json, isolate_home, shell_mode, bash_timeout_sec, task_cache, run_checks, updated_at)
    VALUES ($project, $repo, $spec_dir, $budget, $max_open, $approvals, $commands, $tests, $excludes, $isolate, $mode, $timeout, $cache,
      $checks, $now)
    ON CONFLICT (project, repo) DO UPDATE SET spec_dir = excluded.spec_dir,
      line_budget = excluded.line_budget, max_open = excluded.max_open, approvals = excluded.approvals, commands_json = excluded.commands_json,
      test_globs_json = excluded.test_globs_json, exclude_globs_json = excluded.exclude_globs_json, isolate_home = excluded.isolate_home,
      shell_mode = excluded.shell_mode, bash_timeout_sec = excluded.bash_timeout_sec, task_cache = excluded.task_cache,
      run_checks = excluded.run_checks, updated_at = excluded.updated_at`,
  stepDetail: "SELECT detail_json FROM task_step WHERE id = $id",
  taskCommands: "SELECT project, repo, commands_json FROM task WHERE id = $id",
  // task-commands.md R8: the defaults only. The other settings keep their values or their column defaults.
  setDefaults: `INSERT INTO repo_task_settings (project, repo, commands_json, updated_at) VALUES ($project, $repo, $commands, $now)
    ON CONFLICT (project, repo) DO UPDATE SET commands_json = excluded.commands_json, updated_at = excluded.updated_at`,
  // spec.md section 6.21: the allowlist of a row that exists. The first warning time stays.
  saveAllow: `UPDATE repo_task_settings SET allow_json = $allow, shell_warned_at = COALESCE(shell_warned_at, $warned)
    WHERE project = $project AND repo = $repo`,
};

type SettingsRow = {
  spec_dir: string;
  line_budget: number;
  max_open: number;
  approvals: number;
  commands_json: string;
  test_globs_json: string | null;
  exclude_globs_json: string | null;
  isolate_home: number;
  warned_at: number | null;
  shell_mode: ShellMode;
  allow_json: string;
  shell_warned_at: number | null;
  bash_timeout_sec: number;
  task_cache: number;
  run_checks: number;
};

export const taskRow = (db: Database, id: number) => db.query(Q.row).get({ id }) as TaskRow | null;

// The text of a task in the row of its origin PR (task-file.ts taskIssue). read: a Jira read gave the issue, so writeFetch writes it
// (jira-context.md section 4.4). writeFetch drops a write when the PR no longer names the key, but the task still reads the row. That
// write and a status change after a move go in directly.
function storeContext(db: Database, pr: number, key: string, issue: IssueContext, at: number, read: boolean) {
  if (read && writeFetch(db, pr, key, { type: "MANUAL_OK", issue }, at)) return;
  db.query(Q.storeContext).run({ pr, key, json: JSON.stringify(issue), at });
}

// spec.md section 6.2: each step reads the profile of its task at the step start, as a review run reads its profile at its start.
export const taskProfile = (list: Profile[], t: Pick<TaskRow, "profile">): Profile => profileOf(list, taskProfileId(list, t.profile));

// The profile that the Build form preselects: the profile of the newest task of the repository, else the default profile.
export function preselectProfile(db: Database, list: Profile[], project: string, repo: string): string {
  const last = db.query(Q.lastProfile).get({ project, repo }) as { profile: string } | null;
  return taskProfileId(list, last?.profile ?? null);
}

// The settings of a repository, with the defaults of spec.md section 6.3 when no row exists (AC-UX4: no setup first).
export function repoSettings(db: Database, project: string, repo: string): RepoTaskSettingsDto {
  const r = db.query(Q.settings).get({ project, repo }) as SettingsRow | null;
  const json = <T>(s: string | null, fallback: T): T => (s === null ? fallback : (JSON.parse(s) as T));
  return {
    project,
    repo,
    specDir: r?.spec_dir ?? TASK_DEFAULTS.specDir,
    lineBudget: r?.line_budget ?? TASK_DEFAULTS.lineBudget,
    maxOpen: r?.max_open ?? TASK_DEFAULTS.maxOpen,
    approvals: r?.approvals ?? TASK_DEFAULTS.approvals,
    // task-builder-v2.md section 6.2 (D9): the run order.
    commands: byKind(json<TaskCommand[]>(r?.commands_json ?? null, [])),
    testGlobs: json<string[] | null>(r?.test_globs_json ?? null, null),
    excludeGlobs: json<string[] | null>(r?.exclude_globs_json ?? null, null),
    isolateHome: (r?.isolate_home ?? 1) === 1,
    warnedAt: r?.warned_at ?? null,
    shellMode: r?.shell_mode ?? "allowlist",
    allow: allowEntry
      .array()
      .catch([])
      .parse(JSON.parse(r?.allow_json ?? "[]")),
    bashTimeoutSec: r?.bash_timeout_sec ?? BASH_TIMEOUT_DEFAULT_SEC,
    shellWarnedAt: r?.shell_warned_at ?? null,
    taskCache: r?.task_cache === 1,
    runChecks: r?.run_checks === 1,
  };
}

// task-commands.md section 3.1: the command list of a task in run order, read at each call. NULL: no approved plan, so the defaults of
// the repository apply. A stored value that does not parse throws, and never falls back to the defaults.
export function taskCommands(db: Database, id: number): TaskCommand[] {
  const r = db.query(Q.taskCommands).get({ id }) as Pick<TaskRow, "project" | "repo" | "commands_json"> | null;
  if (!r) throw new Error("Task not found.");
  if (r.commands_json === null) return repoSettings(db, r.project, r.repo).commands;
  return byKind(taskCommand.array().parse(JSON.parse(r.commands_json)));
}

// task-commands.md R2: the IDs of the defaults, which a new command of a task does not take.
export const defaultIds = (db: Database, t: Pick<TaskRow, "project" | "repo">) =>
  repoSettings(db, t.project, t.repo).commands.map((c) => c.id);

// task-commands.md section 3.1: a version-checked write of the command list of a task. Returns the new version.
export const setTaskCommands = (db: Database, ref: TaskRef, commands: readonly TaskCommand[], now = Date.now()) =>
  patch(db, ref.task, ref.version, { commands_json: JSON.stringify(commands) }, now);

// task-commands.md R8, "Also save it for new tasks": the defaults after a change of the task list from before to after. A changed
// command updates the default whose argv and time limit equal its old values, and that default keeps its ID. A new command joins when
// no default has its argv or its name, up to the cap, with the first free ID. Nothing is removed. notes: one line per command that
// stays in the task only.
export function mergeDefaults(
  defaults: readonly TaskCommand[],
  before: readonly TaskCommand[],
  after: readonly TaskCommand[],
): { list: TaskCommand[]; notes: string[] } {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let list = [...defaults];
  const notes: string[] = [];
  for (const c of after) {
    const old = before.find((x) => x.id === c.id);
    if (old && same(old, c)) continue;
    if (old) {
      if (list.some((d) => same({ ...d, id: c.id }, c))) continue;
      const at = list.findIndex((d) => same(d.argv, old.argv) && d.timeoutSec === old.timeoutSec);
      const next = list.map((d, i) => (i === at ? { ...c, id: d.id } : d));
      if (at < 0) notes.push(`No command for new tasks matches “${old.name}”. The change stays in this task only.`);
      else if (nameClash(next) !== null)
        notes.push(`The list for new tasks has another command named “${c.name}”. This change stays in this task only.`);
      else list = next;
      continue;
    }
    if (list.some((d) => same(d.argv, c.argv))) continue;
    if (list.some((d) => d.name.trim() === c.name.trim())) {
      notes.push(`The list for new tasks has another command named “${c.name}”. This one stays in this task only.`);
      continue;
    }
    if (list.length >= MAX_TASK_COMMANDS) {
      notes.push(`The list for new tasks is full. “${c.name}” stays in this task only.`);
      continue;
    }
    let n = 1;
    while (list.some((d) => d.id === `cmd${n}`)) n++;
    list.push({ ...c, id: list.some((d) => d.id === c.id) ? `cmd${n}` : c.id });
  }
  return { list: byKind(list), notes };
}

// task-commands.md R8: merges a change of the task list into the defaults of its repository and writes only the defaults. Returns the
// notes of mergeDefaults.
export function saveToDefaults(
  db: Database,
  t: Pick<TaskRow, "project" | "repo">,
  before: readonly TaskCommand[],
  after: readonly TaskCommand[],
  now = Date.now(),
): string[] {
  const m = mergeDefaults(repoSettings(db, t.project, t.repo).commands, before, after);
  db.query(Q.setDefaults).run({ project: t.project, repo: t.repo, commands: JSON.stringify(m.list), now });
  return m.notes;
}

// find-commands.md section 2.4a: "Also save it for new tasks" of an approved removal. It removes the default with the same argv and
// name (R8, a match by content). No match gives a note and no write. Only the finder decision calls it. The R8 PUT still removes
// nothing.
export function removeFromDefaults(
  db: Database,
  t: Pick<TaskRow, "project" | "repo">,
  removed: readonly Pick<TaskCommand, "name" | "argv">[],
  now = Date.now(),
): string[] {
  const defaults = repoSettings(db, t.project, t.repo).commands;
  const notes: string[] = [];
  let list = defaults;
  for (const r of removed) {
    const at = list.findIndex((d) => JSON.stringify(d.argv) === JSON.stringify(r.argv) && d.name.trim() === r.name.trim());
    if (at < 0) notes.push(`No command for new tasks matches “${r.name}”. The removal stays in this task only.`);
    else list = list.filter((_, i) => i !== at);
  }
  if (list.length !== defaults.length)
    db.query(Q.setDefaults).run({ project: t.project, repo: t.repo, commands: JSON.stringify(list), now });
  return notes;
}

// spec.md section 6.21: the allowlist of a repository. warned: the first-use warning was accepted now. The row exists (Q.approve).
export function saveAllow(db: Database, project: string, repo: string, allow: readonly AllowEntry[], warned: number | null) {
  db.query(Q.saveAllow).run({ project, repo, allow: JSON.stringify(allow), warned });
}

// PUT /api/repos/:project/:repo/task-settings. hosts: the Bitbucket and Jira host names for allowProblem. Returns the reason for 400,
// or null. spec.md section 6.21: the first non-empty allowlist, the first switch to "Claude may run the approved checks", and each switch to
// Most commands or to Unrestricted need shellWarning. check-order.md fix 3: two commands with the same name give 400.
export function saveRepoSettings(
  db: Database,
  project: string,
  repo: string,
  s: RepoTaskSettingsInput,
  hosts: readonly string[] = [],
  now = Date.now(),
): string | null {
  const clash = nameClash(s.commands);
  if (clash !== null) return nameClashText(clash);
  const cur = repoSettings(db, project, repo);
  const mode = s.shellMode ?? cur.shellMode;
  let allow = cur.allow;
  if (s.allow) {
    // An entry with a stored pattern keeps its ID, source, and time.
    const given = new Map(s.allow.map((a) => [a.pattern.trim(), a.reason.trim()]));
    const keep = cur.allow.flatMap((x) => (given.has(x.pattern) ? [{ ...x, reason: given.get(x.pattern) ?? x.reason }] : []));
    const merged = mergeAllow(keep, s.allow, "user", hosts, now);
    if ("error" in merged) return merged.error;
    allow = merged;
  }
  const added = allow.some((e) => !cur.allow.some((x) => x.pattern === e.pattern));
  const toAny = mode !== "allowlist" && mode !== cur.shellMode;
  const runChecks = s.runChecks ?? cur.runChecks;
  const toChecks = runChecks && !cur.runChecks;
  if ((((added || toChecks) && cur.shellWarnedAt === null) || toAny) && !s.shellWarning) return SHELL_WARNING_FIRST;
  db.transaction(() => {
    db.query(Q.saveSettings).run({
      project,
      repo,
      spec_dir: s.specDir,
      budget: s.lineBudget,
      max_open: s.maxOpen,
      approvals: s.approvals,
      commands: JSON.stringify(s.commands),
      tests: s.testGlobs === null ? null : JSON.stringify(s.testGlobs),
      excludes: s.excludeGlobs === null ? null : JSON.stringify(s.excludeGlobs),
      isolate: s.isolateHome ? 1 : 0,
      mode,
      timeout: s.bashTimeoutSec ?? cur.bashTimeoutSec,
      cache: (s.taskCache ?? cur.taskCache) ? 1 : 0,
      checks: runChecks ? 1 : 0,
      now,
    });
    saveAllow(db, project, repo, allow, s.shellWarning ? now : null);
  })();
  return null;
}

// The checked plan of a spec run and what the finish stores with it.
type NewPlan = { plan: Plan; sub: SubtaskPlan | null; proposals: SpecResult["repos"]; head: string | null };

const settingsOf = (t: Pick<TaskRow, "settings_json">): TaskSettings => {
  const r = taskSettings.safeParse(JSON.parse(t.settings_json));
  return r.success ? r.data : {};
};
export const budgetOf = (db: Database, t: TaskRow) => settingsOf(t).lineBudget ?? repoSettings(db, t.project, t.repo).lineBudget;
export const docsOf = (t: TaskRow): Docs | null => (t.docs_json === null ? null : (JSON.parse(t.docs_json) as Docs));

// spec.md section 6.14 (PUT /docs) and spec-pr-path.md section 4.5 (a plan edit of the spec part): the stored plan with new texts of its
// plan files, and the version up by 1. Each text with the tasks grammar parses back into the stored parts. A parse error keeps the old plan.
export function editDocs(docs: Docs, texts: Partial<Record<TaskDoc, string>>): Docs | ParseError {
  let next: Docs = { ...docs, version: docs.version + 1 };
  for (const [doc, raw] of Object.entries(texts) as [TaskDoc, string][]) {
    const text = raw.replaceAll("\r\n", "\n");
    const parsed = parseDoc(doc, text, docs.parsed.parts);
    if (parsed && "error" in parsed) return parsed;
    next = { ...next, [doc]: text, parsed: parsed ? { ...next.parsed, parts: parsed.parts, external: parsed.external } : next.parsed };
  }
  return next;
}

// spec-pr-path.md section 4.5: docs_json takes the texts of the plan files of a commit of the spec part. The row is read in the write
// transaction, so a write of another field in between stays. false: no plan, or a text that does not parse.
export function syncDocs(db: Database, id: number, texts: Partial<Record<TaskDoc, string>>, now = Date.now()): boolean {
  return db.transaction((): boolean => {
    const t = taskRow(db, id);
    const docs = t && docsOf(t);
    const next = docs && editDocs(docs, texts);
    if (!t || !next || "error" in next) return false;
    patch(db, id, t.version, { docs_json: JSON.stringify(next) }, now);
    return true;
  })();
}

type Patch = Partial<
  Record<
    | "blocked_json"
    | "docs_json"
    | "estimate_json"
    | "size"
    | "size_by"
    | "base_commit"
    | "settings_json"
    | "target_branch"
    | "note"
    | "commands_json",
    string | null
  >
>;

// A version-checked write of task fields that are no state. Returns the new version.
function patch(db: Database, id: number, version: number, p: Patch, now: number): number {
  const keys = Object.keys(p) as (keyof Patch)[];
  const set = keys.map((k) => `${k} = $${k}`).join(", ");
  write(db, `UPDATE task SET ${set}${set ? ", " : ""}version = version + 1, updated_at = $now WHERE id = $id AND version = $version`, {
    ...p,
    id,
    version,
    now,
  });
  return version + 1;
}

// The remote reads of the plan approval wait at most this long, all together.
const APPROVE_CHECK_MS = 15_000;
// The server branches of one repository of the branch check. repo: "PROJ/lib", null for the main repository.
// ruled: the planned name that a branch rule of that repository forbids, with "PROJ/lib". held: why the task cannot continue on a branch.
type RepoHeads = { repo: string | null; heads: readonly string[]; ruled?: [name: string, repo: string] | null; held?: string | null };
// The first name that a branch of a repository blocks, with that branch and its repository. A branch above a name also blocks each suffix,
// so it comes before a branch below one. suffix: "Start a new branch" takes a free suffix, so a branch below the name blocks nothing.
const firstBlock = (
  names: readonly string[],
  read: readonly RepoHeads[],
  suffix = false,
): [name: string, by: string, repo: string | null] | null => {
  for (const below of suffix ? [false] : [false, true])
    for (const r of read)
      for (const name of names) {
        const by = pathBlock(
          name,
          r.heads.filter((h) => h.startsWith(`${name}/`) === below),
        );
        if (by !== null) return [name, by, r.repo];
      }
  return null;
};

const blocked = (b: TaskBlocked | null) => (b === null ? null : JSON.stringify(b));

// spec.md section 6.25: the reason in the row of a part that waits while the task holds the reason of another part. part-session.md
// section 9.4 rule 6: held is no waiting reason. It never moves up and does not count.
const WAIT = {
  first: `SELECT id, blocked_json FROM task_part WHERE task = $task AND blocked_json IS NOT NULL
    AND json_extract(blocked_json, '$.kind') IS NOT 'held' ORDER BY ord, id LIMIT 1`,
  clear: "UPDATE task_part SET blocked_json = NULL WHERE id = $id",
  set: "UPDATE task_part SET blocked_json = $b WHERE id = $id AND task = $task AND blocked_json IS NULL",
  count: `SELECT COUNT(*) AS n FROM task_part WHERE task = $task AND blocked_json IS NOT NULL
    AND json_extract(blocked_json, '$.kind') IS NOT 'held'`,
  stepPart: "SELECT part FROM task_step WHERE id = $id",
  // ps4-plan.md section 2.7: arm or disarm the first reason and each waiting row of kind usage.
  armTask: `UPDATE task SET blocked_json = iif(json_extract(blocked_json, '$.kind') = 'usage', json_set(blocked_json, '$.armed',
      json($armed)), blocked_json), version = version + 1, updated_at = $now WHERE id = $id AND version = $version`,
  armParts: `UPDATE task_part SET blocked_json = json_set(blocked_json, '$.armed', json($armed))
    WHERE task = $task AND json_extract(blocked_json, '$.kind') = 'usage'`,
};

// The first waiting reason by part order leaves its row. Call it only in the transaction that writes it to task.blocked_json.
function nextReason(db: Database, task: number): string | null {
  const r = db.query(WAIT.first).get({ task }) as { id: number; blocked_json: string } | null;
  if (r) db.query(WAIT.clear).run({ id: r.id });
  return r?.blocked_json ?? null;
}

// The number of part rows that hold a waiting reason.
export const waitingOf = (db: Database, task: number) => (db.query(WAIT.count).get({ task }) as { n: number }).n;

// The part of a reason: b.part, else the part of b.step (spec.md section 6.25.3, as currentPart).
export function partOf(db: Database, b: TaskBlocked | null): number | null {
  if (!b) return null;
  if (b.part !== undefined) return b.part;
  return b.step === null ? null : ((db.query(WAIT.stepPart).get({ id: b.step }) as { part: number | null } | null)?.part ?? null);
}

// Sets task.blocked_json (spec.md section 6.2) with the version check. Returns the new version. spec.md section 6.25.3: a clear moves the
// first waiting reason of a part up.
export const setBlocked = (db: Database, ref: TaskRef, b: TaskBlocked | null, now = Date.now()) =>
  db.transaction(() => patch(db, ref.task, ref.version, { blocked_json: b === null ? nextReason(db, ref.task) : blocked(b) }, now))();

// part-session.md section 9.4, usage rules: one arm or disarm sets armed on every usage reason of the task, first and waiting, with one
// version move. Returns the new version.
export const setUsageArmed = (db: Database, ref: TaskRef, armed: boolean, now = Date.now()) =>
  db.transaction(() => {
    const json = armed ? "true" : "false";
    write(db, WAIT.armTask, { id: ref.task, version: ref.version, armed: json, now });
    db.query(WAIT.armParts).run({ task: ref.task, armed: json });
    return ref.version + 1;
  })();

// spec.md section 6.1, "Keep one PR": new task settings, and the size reason goes. ps5-plan.md D1: "Change the limit" (clear false) keeps
// every reason. Returns the new version.
export function setSettings(db: Database, ref: TaskRef, s: TaskSettings, now = Date.now(), clear = true): number {
  return db.transaction(() =>
    patch(db, ref.task, ref.version, { settings_json: JSON.stringify(s), ...(clear && { blocked_json: nextReason(db, ref.task) }) }, now),
  )();
}
export const taskSettingsOf = settingsOf;

// spec.md section 6.7: the loop fixes the confirmed blocker and major points of its own review. The other points stay listed. ps5-plan.md
// D3: a point of "Go on without these fixes" stays listed too.
// docs/plans/review-v2/minor-fold.md D6: the loop never fixes a polish point without a click. review-v3.md WP-V6: a pre-existing
// problem is outside the task, so the loop never fixes it.
export const mustFixPoint = (p: Pick<FindingPayload, "verify" | "severity" | "skipFix" | "polish" | "preexisting">) =>
  p.verify?.verdict === "confirmed" &&
  (p.severity === "blocker" || p.severity === "major") &&
  p.skipFix !== true &&
  p.polish !== true &&
  p.preexisting !== true;

// The newest commit of Claude's work: no plan commit, line-end repair, plan change, or restart mark.
export const WORK_COMMIT = `SELECT MAX(id) AS id FROM task_step WHERE part = $part AND kind = 'commit' AND state = 'ok'
  AND item NOT IN ('plan', 'eol', 'spec', 'restart') AND id > ${MARK}`;
// Q57: an update whose resolve run wrote code, also with red checks, because the resolved code stays. AC-PRG107: an update that took the
// commits of other people too. An undone update left no code.
const RESOLVED_UPDATE = `SELECT MAX(id) AS id FROM task_step WHERE part = $part AND kind = 'update' AND state = 'ok' AND id > ${MARK}
  AND json_extract(detail_json, '$.update.result') IN ('green', 'red')
  AND (json_extract(detail_json, '$.update.resolved') = 1 OR json_extract(detail_json, '$.updateFrom') = 'branch')
  AND COALESCE(json_extract(detail_json, '$.update.undone'), 0) = 0`;
// part-session.md section 9.3.3, guard review: the step of the newest work that needs an own review, 0 for none.
export const workCommit = (db: Database, part: number) =>
  Math.max(...[WORK_COMMIT, RESOLVED_UPDATE].map((q) => (db.query(q).get({ part }) as { id: number | null }).id ?? 0));

// ps4-plan.md section 1 item 4: a critic row is a review row with item critic. It is no own review.
const POINTS = {
  part: "SELECT * FROM task_part WHERE id = $part",
  reviews: `SELECT s.id, s.run, r.idem_key FROM task_step s JOIN review_run r ON r.id = s.run
    WHERE s.part = $part AND s.kind = 'review' AND s.item = 'review' AND s.state = 'ok' AND s.id > ${MARK} ORDER BY s.id DESC`,
  fixed: "SELECT MAX(id) AS id FROM task_step WHERE part = $part AND kind = 'commit' AND item = 'points' AND state = 'ok'",
  key: "SELECT task, idem_key FROM review_run WHERE id = $run",
  items: "SELECT id, payload_json FROM review_item WHERE run = $run AND kind = 'finding' AND status <> 'discarded' ORDER BY id",
};

// ps5-plan.md section 4.4: the card of a push-back question from its review item (pushback.md section 6.23.2).
function pushbackOf(db: Database, id: number): TaskQuestionDto["point"] {
  const r = db.query("SELECT payload_json FROM review_item WHERE id = $id").get({ id }) as { payload_json: string } | null;
  if (!r) return null;
  const p = JSON.parse(r.payload_json) as FindingPayload;
  const b = p.pushback;
  return { id, check: p.verify?.reason ?? null, reason: b?.reason ?? "", cite: b?.cite ?? "", citeFound: b?.citeFound ?? false };
}

// The repository and the head of an own review, from its key (loop.ts reviewRun). repo 0: the main repository.
function reviewedOf(key: string): { repo: number; head: string | null } {
  const m = /^task:\d+:part:\d+:review:(?:(\d+):)?([0-9a-f]{40,64}):/.exec(key);
  return { repo: Number(m?.[1] ?? 0), head: m?.[2] ?? null };
}

// A point of a review run with its path from the main repository root. An own review of another repository names the path from the root
// of that repository.
export function fromRoot(db: Database, run: number, p: FindingPayload): FindingPayload {
  const r = db.query(POINTS.key).get({ run }) as { task: number | null; idem_key: string } | null;
  const { repo } = reviewedOf(r?.idem_key ?? "");
  const t = repo && r?.task ? taskRow(db, r.task) : null;
  const rows = t ? taskRepos(db, t) : [];
  const row = rows.find((x) => x.id === repo);
  return row ? { ...p, path: `${fullPath(rows, row)}/${p.path}` } : p;
}

// spec.md section 6.7: the points that "Fix all" fixes in one part that waits for its PR. They stay to read while the PR is open
// (AC-PRG295). The list is without the points that the verify phase
// discarded or demoted, or that the user discarded. Each repository of the part gives its own review after the newest commit of Claude's
// work. A review at the head that the repository still has counts too, because an unchanged head gets no new review (loop.ts reviewRun).
// Empty after the commit of their fix. The points of a repository go when its PR merged (AC-PRG298), until it has new commits.
export function openPoints(db: Database, part: number): (TaskPointDto & { payload: FindingPayload })[] {
  const p = db.query(POINTS.part).get({ part }) as (PartRow & { task: number }) | null;
  const t = p && taskRow(db, p.task);
  if (!t || !BUILT_PARTS.has(p.state)) return [];
  const work = workCommit(db, part);
  const fixed = (db.query(POINTS.fixed).get({ part }) as { id: number | null }).id ?? 0;
  const rows = prRows(db, t, p);
  const heads = new Map(rows.map((r) => [r.taskRepo, r.head]));
  const merged = new Set(rows.flatMap((r) => (otherState(r) === "merged" ? [r.taskRepo] : [])));
  heads.set(0, p.head);
  const reviews = (db.query(POINTS.reviews).all({ part }) as { id: number; run: number; idem_key: string }[]).map((r) => ({
    ...r,
    ...reviewedOf(r.idem_key),
  }));
  const runs = [...new Set(reviews.map((r) => r.repo))].flatMap((repo) => {
    if (merged.has(repo)) return [];
    const own = reviews.filter((r) => r.repo === repo && r.id > fixed);
    return own.find((r) => r.head !== null && r.head === heads.get(repo)) ?? own.find((r) => r.id > work) ?? [];
  });
  return runs
    .flatMap((r) =>
      (db.query(POINTS.items).all({ run: r.run }) as { id: number; payload_json: string }[]).flatMap((x) => {
        const f = JSON.parse(x.payload_json) as FindingPayload;
        if (f.discardedBy === "verify" || f.demoted || mustFixPoint(f)) return [];
        const payload = r.repo ? fromRoot(db, r.run, f) : f;
        return [{ id: x.id, severity: f.severity, path: payload.path, line: f.line ?? null, text: f.body, payload }];
      }),
    )
    .sort((a, b) => a.id - b.id);
}

// spec.md section 6.9, Reviewers: the reviewers of the task settings, else the reviewers of your newest PR in this repository. Several
// repositories (section 6.16.8): project and repo name the repository of a row.
export function defaultReviewers(db: Database, t: TaskRow, project = t.project, repo = t.repo): string[] {
  const own = settingsOf(t).reviewers;
  if (own) return own;
  const r = db
    .query(
      `SELECT reviewers_json FROM pull_request WHERE project = $project AND repo = $repo AND my_role = 'AUTHOR'
        AND reviewers_json IS NOT NULL ORDER BY pr_id DESC LIMIT 1`,
    )
    .get({ project, repo }) as { reviewers_json: string } | null;
  const list = r ? (JSON.parse(r.reviewers_json) as { slug: string; login?: string | null }[]) : [];
  return [...new Set(list.map((x) => x.login ?? x.slug))];
}

// A failed or cancelled run stops the task with its reason. Resume runs the step again. The usage limit stops it too, with the CLI
// text. A done or failed task keeps its state.
export function stopForRun(db: Database, ref: TaskRef, step: number | null, e: Pick<Ending, "status" | "text">, now = Date.now()) {
  const r = advance(db, ref, { type: "STOP" }, {}, now);
  if (r.status !== 200) return;
  const text = e.status === "cancelled" ? RUN_CANCELLED : (e.text ?? "The run failed.");
  patch(db, ref.task, r.version, { blocked_json: blocked({ kind: "error", step, text }) }, now);
}

// Throws out of a transaction so that it rolls back. The caller maps it to 409.
class Refused extends Error {
  constructor(
    message: string,
    readonly running?: RunConflict,
  ) {
    super(message);
  }
}

function interviewOf(db: Database, id: number): TaskInterviewDto | null {
  const r = db.query(Q.interview).get({ id }) as { answer: string } | null;
  return r ? (JSON.parse(r.answer) as TaskInterviewDto) : null;
}

// docs/plans/task-builder-v2.md section 7.3: an assumption is no question of the interview.
const interviewRows = (db: Database, id: number) =>
  (db.query(Q.questions).all({ id }) as FullQuestionRow[]).filter((q) => q.source === "interview" && q.state !== "assumed");

const openQuestions = (db: Database, id: number) => {
  const rows = interviewRows(db, id).filter((q) => q.answer_json === null);
  const round = Math.max(0, ...rows.map((q) => q.round));
  return rows.filter((q) => q.round === round);
};

export type PartRow = {
  id: number;
  ord: number;
  kind: TaskPartDto["kind"];
  title: string;
  branch: string;
  base_branch: string;
  pr: number | null;
  remote_pr: number | null;
  state: PartState;
  head: string | null;
  pushed: string | null;
  lines: number | null;
  files: number | null;
  usage_json: string | null;
  keys_json: string | null;
  start_mode: StartMode | null;
  after_part: number | null;
  base_commit: string | null;
  spec_dir: string | null;
  adopted: number;
  override: number;
  blocked_json: string | null;
  pin_wait: string | null;
};
type StepRow = {
  id: number;
  part: number | null;
  ord: number;
  kind: TaskStepDto["kind"];
  run: number | null;
  state: TaskStepDto["state"];
  attempt: number;
  item: string | null;
  detail_json: string;
  started_at: number;
  ended_at: number | null;
};
type FullQuestionRow = AskDbRow & { point: number | null; advice_json: string | null; asked_at: number; answered_at: number | null };

// pushback.md section 6.23.12: the key of a second opinion names its part and its push-back questions. A new push-back stop has new
// questions, so its key differs, and the advice of the old stop is no longer current.
export const adviceKey = (task: number, part: number, questions: readonly number[]) =>
  `task:${task}:part:${part}:advice:${questions.join(",")}`;

const ADVICE = {
  // The open push-back questions with the part of their fix step, in question order.
  open: `SELECT q.id, s.part FROM task_question q JOIN task_step s ON s.id = q.step
    WHERE q.task = $id AND q.source = 'loop' AND q.state = 'open' AND q.point IS NOT NULL AND s.part IS NOT NULL ORDER BY q.id`,
  runs: `SELECT id, idem_key, status, error_text, started_at, finished_at FROM review_run WHERE task = $id AND kind = 'advice'
    ORDER BY id DESC`,
};

// The open push-back questions of each part, in question order.
export function openPushbacks(db: Database, task: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const r of db.query(ADVICE.open).all({ id: task }) as { id: number; part: number }[])
    out.set(r.part, [...(out.get(r.part) ?? []), r.id]);
  return out;
}

function adviceRuns(db: Database, task: number): TaskAdviceDto[] {
  const open = openPushbacks(db, task);
  const rows = db.query(ADVICE.runs).all({ id: task }) as {
    id: number;
    idem_key: string;
    status: TaskAdviceDto["status"];
    error_text: string | null;
    started_at: number;
    finished_at: number | null;
  }[];
  return rows.map((r) => {
    const part = Number(/^task:\d+:part:(\d+):advice:/.exec(r.idem_key)?.[1] ?? 0);
    const now = open.get(part);
    return {
      run: r.id,
      part,
      status: r.status,
      error: r.error_text,
      current: !!now && r.idem_key === adviceKey(task, part, now),
      startedAt: r.started_at,
      finishedAt: r.finished_at,
    };
  });
}

// find-commands.md section 2.2: the key of the command search of a task. One search of a task runs at a time.
export const findKey = (task: number) => `task:${task}:commands`;

const FIND = {
  run: "SELECT id FROM review_run WHERE task = $id AND kind = 'spec' AND idem_key = $key AND status = 'running' LIMIT 1",
  row: "SELECT id, state, detail_json FROM task_step WHERE task = $id AND kind = 'spec' AND item = 'commands' ORDER BY id DESC LIMIT 1",
};

// find-commands.md section 2.6: the state of the command search from the rows, and its DTO. running: a search runs. open: the newest
// search row has open changes. commands: the task list now, for the stale check of each change.
export function commandFindOf(
  db: Database,
  id: number,
  commands: readonly TaskCommand[],
): { state: CommandFindState; dto: TaskCommandFindDto } {
  const run = (db.query(FIND.run).get({ id, key: findKey(id) }) as { id: number } | null)?.id ?? null;
  const r = db.query(FIND.row).get({ id }) as { id: number; state: "ok" | "failed" | "cancelled"; detail_json: string } | null;
  const d = r ? stepDetail.parse(JSON.parse(r.detail_json)) : null;
  const open = !!d && d.proposals.length > 0 && d.proposals.every((p) => p.decision === "open");
  const ask = open && r ? { step: r.id, proposals: d.proposals.map((p) => ({ ...p, stale: staleProposal(p, commands) })) } : null;
  // A row with changes shows Claude's summary. A row with none shows its first note: no new command, the failure, or the Stop.
  const text = d ? ((d.proposals.length ? d.summary : d.notes[0]) ?? d.summary ?? "") : "";
  return {
    state: run !== null ? "running" : open ? "open" : "idle",
    dto: { run, ask, last: r ? { state: r.state, text } : null },
  };
}

// A part row with its PR facts. talks: a PR of the part has a comment. multi: the part has a task_pr row. picked: the base branch of a
// repository with commits of the part changed. clash: a PR of the part has a stored merge result. working: a step of the part waits or runs.
type RowPart = PartRow &
  RawBuild & {
    task: number;
    pr_state: string | null;
    source_head: string | null;
    talks: number;
    multi: number;
    picked: number;
    clash: number;
    working: number;
  };

// The facts of the part waits (spec.md section 6.12). me: the user slug. The query says which facts a part can have, so only such a part
// reads its comments, bases, and PR rows. on: the loop works on the task now, also between two steps.
function waitFacts(db: Database, t: TaskRow, all: RowPart[], me: string | null, on: boolean): PartFacts[] {
  if (t.closed_at !== null || (t.state !== "implementing" && t.state !== "ready")) return [];
  const many = partsPlan(t);
  const code = all.filter((p) => p.kind !== "spec");
  // Without a parts plan, the task has the wait of the part that its view shows (web model.ts currentPart).
  const current = code.find((p) => p.state !== "merged" && p.state !== "abandoned" && p.state !== "declined");
  const last = code.at(-1);
  const one = last?.pr_state === "DECLINED" ? last : (current ?? last);
  const list = many ? all : one ? [one] : [];
  const moves = baseCheckOf(db, t.id)?.moves ?? [];
  return list.map((p): PartFacts => {
    const built = BUILT_PARTS.has(p.state);
    const shown = many ? p : (last as RowPart);
    const moved = moves.some((m) => m.part === p.id && (m.newCommits > 0 || m.theirs || m.rewrote));
    return {
      id: p.id,
      ord: p.ord,
      kind: p.kind,
      state: p.state,
      adopted: p.adopted === 1,
      head: p.head,
      pushed: p.pushed,
      prState: p.pr_state,
      bases: built && (p.picked || p.clash || moved) ? partBases(db, t, p) : [],
      busy: p.blocked_json !== null || p.working === 1 || (on && !many),
      lower: many && built && ((lowerHowOf(db, p.id) !== null && lowerOf(db, t, p, all) !== null) || awayOf(db, p.id)?.state === "gone"),
      // The wait "no-change" needs the row of a part with one repository too.
      prs: p.multi || p.state === "self_reviewed" ? prRows(db, t, p).map((r) => ({ ...r, build: buildOf(db, r.pr) })) : [],
      asked: moved && needsBaseOf(stepDtos(db, t.id)) !== null,
      comments: built && p.talks ? partComments(db, p, me) : null,
      build: toBuild(shown, shown.source_head),
      above: many && all.some((x) => x.state === "planned"),
      hold: partHoldOf(db, p.id),
    };
  });
}

// spec.md AC-PRG65: the switch of the PR grant. True only offers the tick: a task without it opens no PR by itself. False: the app opens no
// PR without a click, and a stored grant does nothing.
export const PR_GRANT = true;
const NO_GRANT = "This version of the app does not open PRs by itself. Reload the page, then approve the plan again.";
const grantSwitch = new WeakMap<Database, boolean>();
// ReviewJobsOptions.prGrant. Only the tests set it.
export const setPrGrant = (db: Database, on: boolean) => void grantSwitch.set(db, on);
export const grantOn = (db: Database): boolean => grantSwitch.get(db) ?? PR_GRANT;
export const hasGrant = (db: Database, t: TaskRow) => grantOn(db) && settingsOf(t).autoOpen === true;

// spec.md section 6.38: the parts that the PR grant leaves to the user's click, per database, at the head that it checked. text: the
// sentence of TaskPartDto.grantHold, null for a wait that needs none. The grant finds them again after a restart. Returns true for a change.
// questions, problems, folder: TaskPartDto.grantQuestions, grantProblems, and grantFolder.
type GrantHold = { head: string | null; text: string | null; questions?: string[]; problems?: string[]; folder?: string };
const grantHolds = new WeakMap<Database, Map<number, GrantHold>>();
export function setGrantHold(db: Database, part: number, hold: GrantHold | null): boolean {
  const all = grantHolds.get(db) ?? new Map<number, GrantHold>();
  grantHolds.set(db, all);
  const old = all.get(part) ?? null;
  if (hold) all.set(part, hold);
  else all.delete(part);
  return !Bun.deepEquals(old, hold);
}
export function grantHoldOf(db: Database, p: { id: number; head: string | null; state: string }): GrantHold | null {
  const h = grantHolds.get(db)?.get(p.id);
  return h && p.state === "self_reviewed" && h.head === p.head ? h : null;
}
// The one rule for the Tasks row, the counter, the notices, and the Task view: the app still opens the PRs of this part by itself.
export const opensItself = (db: Database, t: TaskRow, p: Parameters<typeof grantHoldOf>[1]) =>
  t.state === "implementing" && hasGrant(db, t) && p.state === "self_reviewed" && grantHoldOf(db, p) === null;

// The rows of the Tasks view. One query reads the parts of every task. on: the loop works on a task now.
export function rowDtos(
  db: Database,
  list: readonly TaskRow[],
  me: string | null,
  on: (task: number) => boolean = () => false,
): TaskRowDto[] {
  const ids = { ids: JSON.stringify(list.map((t) => t.id)) };
  const parts = Map.groupBy(db.query(Q.rowParts).all(ids) as RowPart[], (p) => p.task);
  const open = new Map((db.query(Q.rowChecklist).all(ids) as { task: number; n: number }[]).map((r) => [r.task, r.n]));
  return list.map((t) => {
    const all = parts.get(t.id) ?? [];
    const b = t.blocked_json === null ? null : taskBlocked.safeParse(JSON.parse(t.blocked_json));
    const code = all.filter((p) => p.kind !== "spec");
    const ended = all.filter((p) => p.state === "merged" || p.pr_state === "MERGED");
    const inTarget = new Set(all.length > 1 ? ended.filter((p) => !awayOf(db, p.id)) : ended);
    const merged = (p: RowPart) => inTarget.has(p);
    const docs = docsOf(t);
    const checking = t.state === "spec_draft" && checkWaits(docs?.check);
    const builds = t.state === "implementing" || t.state === "ready";
    const facts = waitFacts(db, t, all, me, on(t.id));
    const reasons = all.map((p) => parseBlocked(p.blocked_json)?.kind).filter((k) => k !== undefined);
    return {
      progress: {
        planReady: t.state === "spec_draft" ? docs !== null && !checking : builds && addingOf(docs) !== null,
        checking,
        part: code.find((p) => !merged(p) && p.state !== "abandoned")?.ord ?? 0,
        parts: code.length,
        waits: partWaits(facts).map((w) =>
          w.kind === "open-pr" && all.some((p) => p.id === w.part && opensItself(db, t, p)) ? { ...w, auto: true as const } : w,
        ),
        working: all.some((p) => p.working === 1) || on(t.id) || facts.some((f) => sortRuns(f.comments ?? [])),
        merged:
          code.length > 0 &&
          code.every((p) => merged(p) || p.state === "abandoned") &&
          !code.some((p) => merged(p) && p.multi && otherOpen(prRows(db, t, p))),
        building: code.filter((p) => p.state === "implementing").map((p) => p.ord),
        held: reasons.filter((k) => k === "held").length,
        checklist: open.get(t.id) ?? 0,
        ...(facts.some((f) => f.hold?.kind === "unread") && { unread: true as const }),
        spec: all.find((p) => p.kind === "spec")?.state ?? null,
      },
      id: t.id,
      project: t.project,
      repo: t.repo,
      key: t.key,
      title: t.title,
      state: t.state,
      size: t.size,
      blocked: b?.success ? b.data : null,
      queued: reasons.filter((k) => k !== "held").length,
      version: t.version,
      updatedAt: t.updated_at,
      closedAt: t.closed_at,
      closedFrom: t.closed_from,
      closedAs: t.closed_as,
    };
  });
}
export const rowDto = (db: Database, t: TaskRow, me: string | null, on?: (task: number) => boolean) =>
  rowDtos(db, [t], me, on)[0] as TaskRowDto;

// The commands of the plan screen in run order (task-builder-v2.md section 6.2): by kind, the saved ones of the repository before the
// new proposals. A proposal with the argv of a saved command is the same command, so it shows once. unused: a saved command that the plan
// does not keep (section 6.1). local: the check of argv[0] on this computer, null when only the run can judge it.
function commandsOf(p: Plan, saved: TaskCommand[]): TaskPlanDto["commands"] {
  const same = (a: TaskCommand, b: TaskCommand) => JSON.stringify(a.argv) === JSON.stringify(b.argv);
  const keep = p.testing.keep ?? null;
  const proposed = (c: TaskCommand) => p.testing.commands.some((x) => same(x, c));
  const local = (c: TaskCommand) => {
    const r = hostProgram(c.argv[0] as string);
    return r === null ? null : "path" in r ? "runs" : r.refused ? "refused" : "missing";
  };
  return byKind([
    ...saved.map((c) => ({ ...c, saved: true, unused: keep !== null && !keep.includes(c.id) && !proposed(c) })),
    ...p.testing.commands.filter((c) => !saved.some((s) => same(s, c))).map((c) => ({ ...c, saved: false, unused: false })),
  ]).map((c) => ({ ...c, local: local(c) }));
}

// task-builder-v2.md section 6.1: context/commands.md of a spec run, the saved commands of the repository in run order. The user
// approved each one, so the file has no untrusted banner.
export function commandsFile(saved: readonly TaskCommand[]): ContextFile {
  const rows = saved.map((c) => `- ${c.id} (${c.kind}) ${oneLine(c.name)}: \`${JSON.stringify(c.argv)}\``);
  return {
    name: "commands.md",
    text: ["# Saved commands", "", ...(rows.length ? rows : ["The repository has no saved commands."]), ""].join("\n"),
  };
}

// task-builder-v2.md section 6.1: the reason for 400 when a command cannot run on this computer, or null. A path relative to the worktree
// passes, because only the run can judge it.
function localProblem(c: TaskCommand): string | null {
  const r = hostProgram(c.argv[0] as string);
  if (r === null || "path" in r) return null;
  return r.refused ? `${c.name}: ${r.error}` : `${c.name} is not found on this computer. Untick it, or change the command.`;
}

// spec.md section 6.21 (D2): the saved patterns of the repository, then the proposals of the plan that the list does not hold. A plan
// stored before has no allow key.
function allowOf(p: Plan, saved: readonly AllowEntry[]): TaskPlanDto["allow"] {
  const fresh = (p.testing.allow ?? []).filter((a) => !saved.some((s) => s.pattern === a.pattern));
  return [
    ...saved.map((s) => ({ id: s.id, pattern: s.pattern, reason: s.reason, saved: true, warning: allowWarning(s.pattern) })),
    ...fresh.map((a, i) => ({ id: `${NEW_COMMAND}${i + 1}`, ...a, saved: false, warning: allowWarning(a.pattern) })),
  ];
}

// docs_json.subtasks: the checked sub-task plan of the spec run (spec.md section 6.20.4). null for a task without sub-tasks.
// docs_json.adding: the changed plan of "Add to plan" until its approval (section 6.20.14). Its part numbers come after every part
// of the task, and its parts, map entries, contracts, and risks join parsed at the approval. contracts and risks: only those of a part,
// so the plans of the approved parts stay as they are (section 6.22.3). Absent in a changed plan of an older version.
type Adding = SubtaskPlan & {
  parts: PlanPart[];
  map: Plan["map"];
  contracts?: Plan["contracts"];
  risks?: Plan["risks"];
  external?: Plan["external"];
};
type SubDocs = Docs & { subtasks?: SubtaskPlan; adding?: Adding };
const subPlanOf = (docs: Docs): SubtaskPlan | null => (docs as SubDocs).subtasks ?? null;
const addingOf = (docs: Docs | null): Adding | null => (docs as SubDocs | null)?.adding ?? null;

// The prompt lines of the plan run of "Add to plan" (spec.md section 6.20.14).
const addLines = (keys: string[]) =>
  [
    "# Add to the plan",
    "",
    `The plan is approved. These sub-tasks are new in Jira: ${keys.join(", ")}.`,
    "Plan parts for these sub-tasks only. The other sub-tasks have parts already.",
    "A new part can build on a part of the approved plan. Then set after to the key of its sub-task.",
  ].join("\n");

// The checked plan of "Add to plan" with each part number after top, so the new parts never take the number of a part of the task.
// Task IDs T<part>.<n> and acceptance IDs A<part>.<n> follow the new numbers.
function shiftAdded(plan: Plan, sub: SubtaskPlan, top: number): Adding {
  const id = (s: string) => s.replace(/^([TA])(\d+)\./, (_, k: string, n: string) => `${k}${Number(n) + top}.`);
  return {
    ...sub,
    starts: sub.starts.map((s) => ({
      ...s,
      n: s.n + top,
      after: s.after !== null && /^\d+$/.test(s.after) ? String(Number(s.after) + top) : s.after,
    })),
    parts: plan.parts.map((p) => ({
      ...p,
      n: p.n + top,
      acceptance: p.acceptance.map((a) => ({ ...a, id: id(a.id) })),
      tests: p.tests.map((x) => ({ ...x, proves: x.proves.map(id) })),
      tasks: p.tasks.map((x) => ({ ...x, id: id(x.id) })),
    })),
    map: plan.map,
    contracts: (plan.contracts ?? []).flatMap((x) => (x.part === null ? [] : [{ ...x, part: x.part + top }])),
    risks: (plan.risks ?? []).flatMap((x) => (x.part === null ? [] : [{ ...x, part: x.part + top }])),
    // A step for the whole task of "Add to plan" is new work too, so it stays.
    external: (plan.external ?? []).map((x) => ({ ...x, after: x.after === null ? null : x.after + top })),
  };
}

function planDto(db: Database, t: TaskRow, docs: Docs): TaskPlanDto {
  const repo = repoSettings(db, t.project, t.repo);
  const budget = settingsOf(t).lineBudget ?? repo.lineBudget;
  const floor = sizeFloor(docs.parsed.estimate, budget);
  const adding = addingOf(docs);
  const sub = adding ?? subPlanOf(docs);
  const parts = adding?.parts ?? docs.parsed.parts;
  return {
    maxOpen: sub?.maxOpen ?? null,
    starts: (sub?.starts ?? []).map((x) => {
      const part = parts.find((p) => p.n === x.n);
      return { ...x, title: part?.title ?? "", lines: part?.lines ?? null };
    }),
    notes: sub?.notes ?? [],
    adding: adding !== null,
    proposed: docs.parsed.proposed,
    minimum: floor.minimum,
    rules: floor.rules,
    budget,
    missing: docs.parsed.map.filter((e) => e.missing).length,
    base: docs.parsed.base,
    commands: commandsOf(docs.parsed, repo.commands),
    warning: repo.warnedAt === null,
    approved: docs.approved,
    contracts: docs.parsed.contracts ?? [],
    risks: docs.parsed.risks ?? [],
    checks: docs.parsed.checks ?? [],
    check: docs.check ? (({ version: _, ...c }) => c)(docs.check) : null,
    allow: allowOf(docs.parsed, repo.allow),
    shellWarning: repo.shellWarnedAt === null,
    grant: grantOn(db)
      ? {
          reviewers: editRows(taskRepos(db, t)).map((r) => {
            const { project, repo } = r as { project: string; repo: string };
            return { project, repo, logins: defaultReviewers(db, t, project, repo) };
          }),
        }
      : null,
  };
}

// ---------- Tell Claude and Update from the base branch (spec.md section 6.18) ----------

export const WORKING = "Claude or the checks are working.";
export const OPENING = "The app works on the PRs of this task now. Wait until it is done, then try again.";
// spec.md section 6.18.1: the reasons that keep the Tell Claude box. A part that the loop builds has a worktree; a built part waits.
const BOX_REASONS = new Set<TaskBlocked["kind"]>(["red", "size", "blocker", "denied_path", "update"]);
const HAS_WORKTREE = new Set<PartState>(["implementing", "self_reviewed", "pr_open", "changes_requested", "approved"]);
const parseBlocked = (json: string | null): TaskBlocked | null => {
  const r = json === null ? null : taskBlocked.safeParse(JSON.parse(json));
  return r?.success ? r.data : null;
};
export const blockedOf = (t: TaskRow): TaskBlocked | null => parseBlocked(t.blocked_json);

// spec.md section 6.18.5: the newest base check of each task, by database. The loop writes it, and the Task view reads it. part: the
// task_part of the check (spec.md section 6.20.10, the base check of each part).
export type BaseMoves = {
  part: number;
  taskRepo: number;
  newCommits: number;
  theirs?: TheirCommitsDto | null;
  rewrote?: string | undefined;
}[];
const baseChecks = new WeakMap<Database, Map<number, { at: number; moves: BaseMoves }>>();
export function setBaseMoves(db: Database, task: number, moves: BaseMoves, at: number) {
  const m = baseChecks.get(db) ?? new Map();
  m.set(task, { at, moves });
  baseChecks.set(db, m);
}
export const baseCheckOf = (db: Database, task: number) => baseChecks.get(db)?.get(task) ?? null;
// TaskPartDto.hold by part, from the last base check. After a restart, the next sync cycle asks for that check again (gates.ts endsDue).
const partHolds = new WeakMap<Database, Map<number, PartHold>>();
export function setPartHold(db: Database, part: number, hold: PartHold | null) {
  const all = partHolds.get(db) ?? new Map<number, PartHold>();
  partHolds.set(db, all);
  if (hold) all.set(part, hold);
  else all.delete(part);
}
export const partHoldOf = (db: Database, part: number) => partHolds.get(db)?.get(part);

// self-approved-plans.md section 5.1: the task builds its plan as several PRs on the part engine. task.subtasks stays 0 for a stack plan,
// because that flag also means the Jira sub-task reads. spec-pr-path.md section 4.1: a large plan with either plan review, and a medium
// plan for a spec PR.
export function partsPlan(t: Pick<TaskRow, "subtasks" | "size" | "settings_json">): boolean {
  const review = settingsOf(t).planReview;
  return t.subtasks === 1 || (t.size === "large" && review !== undefined) || (t.size === "medium" && review === "spec-pr");
}

// spec-pr-path.md section 4.1: a part of a parts plan that builds its own slice of the plan. The spec part and the code part of a medium
// plan get the full plan.
export const sliced = (t: Pick<TaskRow, "subtasks" | "size" | "settings_json">, part: { kind: PartKind }) =>
  partsPlan(t) && part.kind !== "spec" && t.size !== "medium";

// spec.md section 6.18.2: the part of a send: the part in the body, else the part of the reason, else the part that the loop builds,
// else the last part that is not merged. A parts plan takes the default focus of spec.md section 6.20.13 after the part of the reason.
export function currentPart(db: Database, t: TaskRow, partId?: number): PartRow | null {
  const all = db.query(Q.parts).all({ id: t.id }) as PartRow[];
  if (partId !== undefined) return all.find((p) => p.id === partId) ?? null;
  const b = blockedOf(t);
  const own = b?.step
    ? (db.query("SELECT part FROM task_step WHERE id = $id").get({ id: b.step }) as { part: number | null } | null)
    : null;
  const ownId = b?.part ?? own?.part;
  return (
    all.find((p) => p.id === ownId) ??
    (partsPlan(t) ? focusOf(db, t, all) : undefined) ??
    all.find((p) => p.state === "implementing") ??
    all.findLast((p) => p.adopted === 0 && HAS_WORKTREE.has(p.state)) ??
    null
  );
}

// spec.md section 6.20.13, the default focus after the part of the reason: a part ready for its PR click; a part whose lower part merged
// while its PR still targets the lower branch; a part with a moved base, conflicts, or commits not on the server; the part that Claude
// builds; the first part that waits for review.
function focusOf(db: Database, t: TaskRow, all: PartRow[]): PartRow | undefined {
  const mine = all.filter((p) => p.adopted === 0);
  const lowerMerged = (p: PartRow) => BUILT_PARTS.has(p.state) && lowerOf(db, t, p, all) !== null;
  const behind = (p: PartRow) =>
    BUILT_PARTS.has(p.state) &&
    ((p.pushed !== null && p.head !== p.pushed) || partBases(db, t, p).some((x) => x.newCommits > 0 || x.conflicted || x.changed));
  return (
    mine.find((p) => p.state === "self_reviewed") ??
    mine.find(lowerMerged) ??
    mine.find(behind) ??
    mine.find((p) => p.state === "implementing") ??
    mine.find((p) => HAS_PR.has(p.state))
  );
}

// ---------- The parts of a task with sub-tasks (spec.md section 6.20.6) ----------

const HAS_PR = new Set<PartState>(["pr_open", "changes_requested", "approved"]);

export const keysOf = (p: { keys_json: string | null }): string[] => (p.keys_json === null ? [] : (JSON.parse(p.keys_json) as string[]));

// part: "part 2 of 2", "plan", or empty, for the {part} of the PR title format (shared/pr-title.ts).
export type PartName = { key: string; text: string; commit: string; part: string };

// The names of each part. key: the first sub-task key, else the task key. text: the name in a sentence, "ABC-13 (2 of 2)" for part k of
// a sub-task in n parts. commit: the name in commit messages and the PR title, "ABC-13 (part 2 of 2)" for a split part. Combined
// sub-tasks give "ABC-15, ABC-16" in both.
// spec-pr-path.md section 4.7: the spec part is "ABC-10 (plan)", and the code parts count without it.
export function partNames(
  taskKey: string,
  rows: readonly { id: number; ord: number; keys_json: string | null; kind: PartKind }[],
): Map<number, PartName> {
  const out = new Map<number, PartName>();
  const code = rows.filter((x) => x.kind !== "spec");
  for (const p of rows) {
    if (p.kind === "spec") {
      out.set(p.id, { key: taskKey, text: `${taskKey} (plan)`, commit: `${taskKey} (plan)`, part: "plan" });
      continue;
    }
    const keys = keysOf(p);
    const key = keys[0] ?? taskKey;
    const twins = code.filter((x) => (keysOf(x)[0] ?? taskKey) === key).sort((a, b) => a.ord - b.ord);
    const k = twins.findIndex((x) => x.id === p.id) + 1;
    const split = twins.length > 1;
    if (keys.length > 1) out.set(p.id, { key, text: keys.join(", "), commit: keys.join(", "), part: "" });
    else
      out.set(p.id, {
        key,
        text: split ? `${key} (${k} of ${twins.length})` : key,
        commit: split ? `${key} (part ${k} of ${twins.length})` : key,
        part: split ? `part ${k} of ${twins.length}` : "",
      });
  }
  return out;
}

// merged-below.md rule 1: PR pr of a part merged into the branch into of another part, lower, and the stored rows do not show its code in
// the target. waits: lower did not reach the target. checks: the sync has not read the facts. gone: lower merged without the code. null: no
// such PR, or the target has the code. A part finds its PR by its branch after MISSED, until it moves. A tracked part that is merged
// already holds nothing (rule 8). old: the row ID of an earlier PR of the branch, also after the move (AC-PRG160). reverted: the commit of the
// lower PR that takes the change of the part out again (AC-PRG195), once the sync read the list of its newest head.
export type Away = { pr: number; into: string; lower: number; state: "waits" | "checks" | "gone"; reverted?: string };
const AWAY = `SELECT r.pr_id AS pr, r.target_branch AS branch, r.source_head AS head, g.hash AS merge, l.id AS lower, l.state AS state, l.pr AS lowerPr,
    m.meta_head = m.source_head || ':' || m.target_head AS listed,
    EXISTS (SELECT 1 FROM pr_commit c WHERE c.pr = l.pr AND c.hash IN (r.source_head, g.hash)) AS holds
  FROM task_part p JOIN task t ON t.id = p.task
  JOIN pull_request r ON r.id = CASE WHEN $old IS NOT NULL THEN $old WHEN p.pr IS NULL AND p.state = 'self_reviewed' THEN (SELECT x.id FROM pull_request x
    WHERE x.project = t.project AND x.repo = t.repo AND x.source_branch = p.branch AND x.target_branch = p.base_branch AND x.state = 'MERGED'
    ORDER BY x.pr_id DESC LIMIT 1) ELSE p.pr END
  JOIN task_part l ON l.task = p.task AND l.id <> p.id AND l.branch = r.target_branch
  LEFT JOIN pull_request m ON m.id = l.pr LEFT JOIN pr_merge_commit g ON g.pr = r.id
  WHERE p.id = $part AND r.state = 'MERGED' AND p.state <> 'abandoned' AND NOT (p.state = 'merged' AND p.adopted = 1)`;
// git-revert(1) writes "This reverts commit <hash>" into the message, with the full hash.
const REVERTS = "SELECT hash, message FROM pr_commit WHERE pr = $pr AND message LIKE '%This reverts commit %'";
// The commit of PR pr that takes out one of the commits, when no later commit of the PR takes that one out. null: none.
function revertIn(db: Database, pr: number, commits: readonly (string | null)[]): string | null {
  const rows = db.query(REVERTS).all({ pr }) as { hash: string; message: string }[];
  const by = (hash: string): string | null =>
    rows.find((c) => c.message.includes(`This reverts commit ${hash}`) && by(c.hash) === null)?.hash ?? null;
  for (const hash of commits) {
    const found = hash ? by(hash) : null;
    if (found) return found;
  }
  return null;
}
export function awayOf(db: Database, part: number, below: readonly number[] = [], old: number | null = null): Away | null {
  const r = db.query(AWAY).get({ part, old }) as {
    pr: number;
    branch: string;
    head: string | null;
    merge: string | null;
    lower: number;
    state: PartState;
    lowerPr: number | null;
    listed: number | null;
    holds: number;
  } | null;
  if (!r) return null;
  const reverted = r.lowerPr !== null && r.listed && r.holds ? revertIn(db, r.lowerPr, [r.merge, r.head]) : null;
  const as = (state: Away["state"]): Away => ({ pr: r.pr, into: r.branch, lower: r.lower, state, ...(reverted && { reverted }) });
  // below: two parts can hold a PR into each other.
  if (r.state !== "merged" || below.includes(r.lower) || awayOf(db, r.lower, [...below, part])) return as("waits");
  if (r.lowerPr === null) return as("gone");
  if (!r.listed) return as("checks");
  if (r.holds) return reverted ? as("gone") : null;
  return as(r.merge === null ? "checks" : "gone");
}

// spec.md section 6.20.10: the lower part of a started part after it merged, while the PR of the part still targets the lower branch.
// aFinal: the last head of the lower part, its pushed head for an app part, the synced source head for a tracked PR. The sync marks the
// merge in the part state (WP-ST5) or in the synced PR state. null: no merged lower part, or the part moved. Also null while the target
// does not have the code of the lower part, except for a tracked PR that is gone, because the app cannot bring that one to the target.
export type LowerPart = { id: number; name: string; branch: string; aFinal: string | null; remotePr: number | null };
type LowerRow = Pick<PartRow, "id" | "ord" | "kind" | "keys_json" | "branch" | "state" | "pushed" | "adopted" | "pr" | "remote_pr">;
export function lowerOf(
  db: Database,
  t: Pick<TaskRow, "id" | "key" | "subtasks" | "size" | "settings_json" | "target_branch">,
  part: Pick<PartRow, "after_part" | "base_branch" | "base_commit" | "adopted">,
  rows: readonly LowerRow[] = db.query(Q.parts).all({ id: t.id }) as PartRow[],
): LowerPart | null {
  if (!partsPlan(t) || part.after_part === null || part.base_commit === null || part.adopted === 1) return null;
  const lower = rows.find((p) => p.id === part.after_part);
  if (!lower || lower.branch !== part.base_branch || part.base_branch === t.target_branch) return null;
  const pr =
    lower.pr === null ? null : (db.query(Q.lowerPr).get({ id: lower.pr }) as { state: string | null; source_head: string | null } | null);
  if (lower.state !== "merged" && pr?.state !== "MERGED") return null;
  const away = awayOf(db, lower.id);
  if (away && !(lower.adopted === 1 && away.state === "gone")) return null;
  return {
    id: lower.id,
    name: partNames(t.key, rows).get(lower.id)?.text ?? t.key,
    branch: lower.branch,
    aFinal: lower.adopted === 1 ? (pr?.source_head ?? null) : lower.pushed,
    remotePr: lower.remote_pr,
  };
}

// AC-PRG198: the PRs of parts that merged into each other. No sync cycle ends them, because each part waits for the other one.
export function awayLoop(db: Database, part: number): boolean {
  const seen = new Set<number>();
  for (let a = awayOf(db, part); a?.state === "waits" && !seen.has(a.lower); a = awayOf(db, a.lower)) {
    if (a.lower === part) return true;
    seen.add(a.lower);
  }
  return false;
}

// AC-PRG197: a part without a PR whose base is the target already. The commits of its branch are on the server, so "Move" can find that the
// target has its change and end it as merged.
export const canSettle = (
  t: Parameters<typeof partsPlan>[0] & { target_branch: string },
  p: Pick<PartRow, "kind" | "state" | "remote_pr" | "adopted" | "pushed" | "base_commit" | "base_branch">,
) =>
  partsPlan(t) &&
  p.kind !== "spec" &&
  p.adopted === 0 &&
  p.state === "self_reviewed" &&
  p.remote_pr === null &&
  p.pushed !== null &&
  p.base_commit !== null &&
  p.base_branch === t.target_branch;

// AC-PRG193: why a part takes no new work while its PR is merged into the branch of another part. A push of the app cannot send a commit of
// it, and the part can end as merged at each sync. null: it takes work, also after MISSED, because the part then has no PR.
export function inLower(db: Database, t: TaskRow, part: Pick<PartRow, "id">): string | null {
  const away = awayOf(db, part.id);
  if (!away) return null;
  const rows = db.query(Q.parts).all({ id: t.id }) as PartRow[];
  if (rows.find((p) => p.id === part.id)?.pr === null) return null;
  const names = partNames(t.key, rows);
  const name = names.get(part.id)?.text ?? t.key;
  const low = names.get(away.lower)?.text ?? t.key;
  const lower = rows.find((p) => p.id === away.lower) as PartRow;
  const go =
    away.state !== "waits"
      ? `The app checks whether ${t.target_branch} has it. Try again after the next sync.`
      : lower.state === "declined"
        ? `Open the PR of ${low} again on Bitbucket, then tell Claude on ${low}.`
        : BUILT_PARTS.has(lower.state) && lower.adopted === 0 && awayOf(db, lower.id) === null
          ? `Tell Claude on ${low} instead, or wait until ${t.target_branch} has ${name}.`
          : awayLoop(db, part.id)
            ? `Merge ${away.into} into ${t.target_branch} on Bitbucket.`
            : `Wait until ${t.target_branch} has ${name}.`;
  return `PR #${away.pr} of ${name} merged into ${away.into}, so ${name} takes no new work. ${go}`;
}

// AC-PRG197: the started part on top of part, which Drop and Skip of part refuse.
export const onTop = (rows: readonly PartRow[], part: Pick<PartRow, "id" | "branch">) =>
  rows.find(
    (p) =>
      p.after_part === part.id &&
      p.base_commit !== null &&
      p.base_branch === part.branch &&
      (HAS_WORKTREE.has(p.state) || p.state === "declined"),
  );
// AC-PRG197: the click that the server takes now and that takes on, or a part on top of it, off the part below. null: no click does.
export function wayOff(db: Database, t: TaskRow, part: number): string | null {
  const rows = db.query(Q.parts).all({ id: t.id }) as PartRow[];
  const on = rows.find((p) => p.id === part) as PartRow;
  const name = partNames(t.key, rows).get(on.id)?.text ?? t.key;
  if (lowerOf(db, t, on, rows)) return `move ${name}`;
  const top = onTop(rows, on);
  if (top) return wayOff(db, t, top.id);
  if (rows.some((p) => awayOf(db, p.id)?.lower === on.id)) return null;
  // no-main-pr.md section 6: a part without a main PR whose other PR merged has no PR to decline.
  if (
    on.pr === null &&
    db.query("SELECT 1 FROM task_pr WHERE part = $part AND (state = 'merged' OR earlier_json IS NOT NULL)").get({ part })
  )
    return null;
  if (HAS_PR.has(on.state)) return `decline the PR of ${name} on Bitbucket and drop ${name}`;
  return on.state === "declined" ? `drop ${name}` : `skip ${name}`;
}

// spec.md section 6.20.10: a part whose lower part merged updates from the task base, and its base check reads the task base.
export const updateBase = <P extends Parameters<typeof lowerOf>[2] & { base_branch: string }>(
  db: Database,
  t: Parameters<typeof lowerOf>[1],
  part: P,
  rows?: readonly LowerRow[],
): P => (lowerOf(db, t, part, rows) ? { ...part, base_branch: t.target_branch } : part);

// How the lower part of each part merged (TaskPartDto.lower), from the newest base check or update of the part. By database and part ID.
type LowerHow = NonNullable<TaskPartDto["lower"]>["how"];
const lowerHows = new WeakMap<Database, Map<number, LowerHow>>();
export function setLowerHow(db: Database, part: number, how: LowerHow) {
  const m = lowerHows.get(db) ?? new Map<number, LowerHow>();
  m.set(part, how);
  lowerHows.set(db, m);
}
export const lowerHowOf = (db: Database, part: number): LowerHow | null => lowerHows.get(db)?.get(part) ?? null;

// part-session.md section 2.19: a part that committed its plan.md before PS9 (a plan commit after its restart mark) keeps that level.
const PLAN_COMMIT = `SELECT 1 FROM task_step WHERE part = $part AND kind = 'commit' AND item = 'plan'
  AND id > ${MARK}`;
export const committedPlan = (db: Database, part: number) => db.query(PLAN_COMMIT).get({ part }) !== null;

// spec.md section 6.20.6, Plan file: the docs of one part of a parts plan. The plan holds only this part (task_part.ord is its plan part
// number) and the map entries of its files, under the first key and the summary of its sub-task, else the task key and the part title.
// Every other part keeps the docs of the task (sliced). The part takes the small level, the card (self-approved-plans.md section 7). null:
// no plan, or no plan part with this number.
export function partDocsOf(
  db: Database,
  t: TaskRow,
  part: { id: number; ord: number; kind: PartKind; keys_json: string | null; title: string },
): Docs | null {
  const docs = docsOf(t);
  if (!docs || !sliced(t, part)) return docs;
  const pp = docs.parsed.parts.find((x) => x.n === part.ord);
  if (!pp) return null;
  const files = new Set(pp.tasks.flatMap((x) => x.files).map((f) => repoPath(f) ?? f));
  const e = docs.parsed.estimate;
  // spec.md section 6.22.3: the contracts and risks of this part and of the whole task.
  const own = (x: { part: number | null }) => x.part === null || x.part === pp.n;
  const plan: Plan = {
    ...docs.parsed,
    estimate: { ...e, parts: 1, lines: pp.lines ?? e.lines },
    map: docs.parsed.map.filter((m) => files.has(repoPath(m.path) ?? m.path)),
    parts: [pp],
    partCount: docs.parsed.parts.length,
    contracts: (docs.parsed.contracts ?? []).filter(own),
    risks: (docs.parsed.risks ?? []).filter(own),
    external: (docs.parsed.external ?? []).filter((x) => x.after === null || x.after === pp.n),
  };
  const key = keysOf(part)[0] ?? t.key;
  const summary = subtaskRows(db, t.id).find((r) => r.key === key)?.summary ?? part.title;
  const level = committedPlan(db, part.id) ? "plan" : "card";
  return { ...renderLevel(key, summary, level, plan, "small"), version: docs.version, parsed: plan, approved: docs.approved };
}

type ScheduleRow = {
  id: number;
  ord: number;
  kind: PartKind;
  state: PartState;
  keys_json: string | null;
  start_mode: StartMode | null;
  after_part: number | null;
  override: number;
  adopted: number;
  pin_wait: string | null;
};

// add-repo.md WAR-5, Start commits: a submodule (path) that a planned part needs at other start commits than its row holds (pinned,
// base), while parts work on those of the row. on, head: the lower part of the check and its pushed head, null for the task base.
export type PinWait = {
  repo: number;
  path: string;
  pinned: string | null;
  base: string | null;
  parts: number[];
  on: number | null;
  head: string | null;
};

// The stored check of p while it holds, with every way out, else null: then the next start checks again.
function pinWaitOf(db: Database, t: TaskRow, p: ScheduleRow): { on: number | null; text: string } | null {
  if (p.state !== "planned" || p.pin_wait === null) return null;
  const w = JSON.parse(p.pin_wait) as PinWait;
  const row = db.query("SELECT pinned, base_commit FROM task_repo WHERE id = $id").get({ id: w.repo }) as {
    pinned: string | null;
    base_commit: string | null;
  } | null;
  if (row?.pinned !== w.pinned || row.base_commit !== w.base) return null;
  // Every part: "Start now" asks the scheduler without the parts that build.
  const all = db.query(Q.parts).all({ id: t.id }) as PartRow[];
  if (w.on !== null && all.find((x) => x.id === w.on)?.pushed !== w.head) return null;
  const names = partNames(t.key, all);
  const users = all.filter((x) => w.parts.includes(x.id) && liveState(x.state));
  if (!users.length) return null;
  const name = (x: PartRow) => names.get(x.id)?.text ?? t.key;
  const out = users.map((x) => {
    if (x.state === "declined") return `Reopen the PR of ${name(x)}, or drop ${name(x)}.`;
    return `Merge the PR of ${name(x)}${BUILT_PARTS.has(x.state) && x.state !== "self_reviewed" ? "" : `, or skip ${name(x)}`}.`;
  });
  const who = `${users.map(name).join(" and ")} ${users.length === 1 ? "builds" : "build"}`;
  return { on: w.on, text: `Waits: ${who} on another commit of ${w.path} than this part needs. ${out.join(" ")}` };
}

// spec.md section 6.20.6: the scheduler over the part rows of a parts plan. null for every other task. The sync sends GATE_PASSED when
// the part gate passes and GATE_FAILED when it fails later (section 6.20.7), so the state approved holds the gate result. A part without
// keys is never done by Jira.
export function scheduleOf(db: Database, t: TaskRow, rows: readonly ScheduleRow[]): Schedule | null {
  if (!partsPlan(t)) return null;
  const done = new Set(
    subtaskRows(db, t.id)
      .filter((r) => r.category === "done")
      .map((r) => r.key),
  );
  const names = partNames(t.key, rows);
  // Only for the parts that changed another repository, because prRows reads many rows.
  const multi = rows.some((p) => p.state === "planned") ? (db.query(Q.multi).all({ id: t.id }) as PartRow[]) : [];
  const parts = rows.map((p) => {
    const keys = keysOf(p);
    const away = awayOf(db, p.id);
    const changed = multi.find((x) => x.id === p.id);
    return {
      id: p.id,
      ord: p.ord,
      label: names.get(p.id)?.text ?? t.key,
      state: p.state,
      spec: p.kind === "spec",
      start: p.start_mode,
      after: p.after_part,
      gate: p.state === "approved",
      override: p.override === 1,
      adopted: p.adopted === 1,
      done: keys.length > 0 && keys.every((k) => done.has(k)),
      pins: pinWaitOf(db, t, p),
      away: away && `Its PR merged into ${away.into}, and ${t.target_branch} does not have it yet.`,
      hold: changed && repoHold(p.state, prRows(db, t, changed)),
      unsent: p.adopted === 0 && changed?.pushed === null,
    };
  });
  return nextPart(parts, Math.min(settingsOf(t).maxOpen ?? MAX_OPEN_DEFAULT, MAX_OPEN_CAP), buildsAtOnceOf(t));
}

// spec.md section 6.20.6: the parts of a task with sub-tasks that build at the same time. Every other task builds one part at a time.
export const buildsAtOnceOf = (t: TaskRow): number => (t.subtasks === 1 ? (settingsOf(t).buildsAtOnce ?? BUILDS_AT_ONCE_DEFAULT) : 1);

// spec.md section 6.20.6: the parts of one task build at the same time, and the task holds one reason. A pause and a wait for the run
// slot hold no part, so another reason replaces them. Every other reason stays until the user acts on it.
export const PAUSED = "Building is paused after the step. Continue?";
export const softReason = (b: TaskBlocked | null) =>
  b !== null && (b.kind === "slot" || (b.kind === "question" && b.step === null && b.text === PAUSED));

// spec.md section 6.25.1: the part whose row keeps b while the task holds the hard reason of another part, else null. A reason with no
// step, a pause, and a wait for the run slot never wait in a part row. A part holds at most one reason.
export function waitingPart(db: Database, t: TaskRow, b: TaskBlocked): number | null {
  if (b.step === null || softReason(b)) return null;
  const part = partOf(db, b);
  if (part === null || part === partOf(db, blockedOf(t))) return null;
  const row = db.query("SELECT blocked_json FROM task_part WHERE id = $id AND task = $task").get({ id: part, task: t.id }) as {
    blocked_json: string | null;
  } | null;
  return row && row.blocked_json === null ? part : null;
}

// Sets b unless the task already holds a reason that is not soft. Then b waits in the row of its part when that part can keep it
// (spec.md section 6.25.3), and the task version moves. Else the part halts without its reason and finds it again at the resume.
export function holdBlocked(db: Database, t: TaskRow, b: TaskBlocked, now = Date.now()): boolean {
  if (t.blocked_json === null || softReason(blockedOf(t))) {
    setBlocked(db, { task: t.id, version: t.version }, b, now);
    return true;
  }
  return db.transaction((): boolean => {
    const part = waitingPart(db, t, b);
    if (part === null || db.query(WAIT.set).run({ id: part, task: t.id, b: JSON.stringify(b) }).changes !== 1) return false;
    write(db, SQL.bump, { id: t.id, version: t.version, now });
    return true;
  })();
}

// spec.md section 6.20.2: the app never pushes to the branch of a PR that it did not create, and never changes it.
export const ADOPTED = "This PR is in review outside the app. The app does not change it.";
// spec.md section 6.25.5: the 409 of Tell Claude while a part row holds a reason.
export const WAITING = "Another part waits for you. Act on each reason first.";
// spec-pr-path.md section 4.5: a message and the PR comments of the spec part become plan edits. A build fix is no plan edit.
export const SPEC_CI = "Claude changes only the plan of a spec PR, so it does not fix its build.";

// ps4-plan.md WP-7: an implement, fix, or instruct run of the part runs now. Only these runs take live input (part-session.md section 2.9).
export const sessionRunning = (db: Database, part: number) => db.query(Q.session).get({ part }) !== null;

// part-session.md section 9.4: a held part goes on by "Continue with part" only, so it takes no send.
export const HELD_TELL = (ord: number) => `Part ${ord} is on hold. Continue it first.`;

// The part of a Tell Claude send (spec.md section 6.18.1), or the sentence of the 409 in a state without the box. A session run of the
// part lets the send through (ps4-plan.md WP-7). held: the part is on hold, which comes before the WORKING of a driver.
export function instructTarget(db: Database, t: TaskRow, partId?: number): { part: PartRow } | { error: string; held?: true } {
  if (t.state !== "implementing" && t.state !== "ready") return { error: TASK_STATE_TEXT[t.state] };
  const part = currentPart(db, t, partId);
  if (partId !== undefined && part?.adopted) return { error: ADOPTED };
  if (part && parseBlocked(part.blocked_json)?.kind === "held") return { error: HELD_TELL(part.ord), held: true };
  // spec.md section 6.25.5: a send to a part goes on only after each waiting reason.
  if (waitingOf(db, t.id)) return { error: WAITING };
  const b = blockedOf(t);
  if (b && !BOX_REASONS.has(b.kind) && !clickReason(b)) return { error: b.text };
  const live = !!part && sessionRunning(db, part.id);
  if (!live && db.query(Q.busy).get({ id: t.id })) return { error: WORKING };
  if (!part || !HAS_WORKTREE.has(part.state))
    return { error: partId === undefined ? TASK_STATE_TEXT[t.state] : "This part has no worktree." };
  const inside = inLower(db, t, part);
  if (inside) return { error: inside };
  // No reason and a part in the build: the loop works on it.
  if ((!b || clickReason(b)) && !BUILT_PARTS.has(part.state) && !live) return { error: WORKING };
  return { part };
}

// The part of "Update from <base>" (spec.md section 6.18.3): a built part with no step that runs. "Try again" after a stopped update.
export function updateTarget(db: Database, t: TaskRow, partId: number): { part: PartRow } | { error: string } {
  if (t.state !== "implementing" && t.state !== "ready") return { error: TASK_STATE_TEXT[t.state] };
  if (currentPart(db, t, partId)?.adopted) return { error: ADOPTED };
  const b = blockedOf(t);
  if (b && b.kind !== "update" && (!clickReason(b) || waitingOf(db, t.id))) return { error: b.text };
  if (db.query(Q.busy).get({ id: t.id })) return { error: WORKING };
  const part = currentPart(db, t, partId);
  if (part?.state === "merged") return { error: "The main PR of this part merged, so the app cannot merge new commits into it." };
  if (!part || !BUILT_PARTS.has(part.state)) return { error: "This part is not built yet." };
  const inside = inLower(db, t, part);
  return inside ? { error: inside } : { part };
}

// "Undo the update" (spec.md section 6.18.3, Checks): the newest update of the part ended with its checks, and no push and no commit
// came after it.
export function undoTarget(
  db: Database,
  t: TaskRow,
  partId: number,
): { part: PartRow; step: number; detail: NonNullable<StepDetail["update"]> } | { error: string } {
  const none = { error: "No update of this part waits for Undo." };
  if (t.state !== "implementing" && t.state !== "ready") return { error: TASK_STATE_TEXT[t.state] };
  const b = blockedOf(t);
  if (b && b.kind !== "red" && (!clickReason(b) || waitingOf(db, t.id))) return { error: b.text };
  const part = currentPart(db, t, partId);
  if (!part) return none;
  const u = db
    .query(
      `SELECT id, state, detail_json FROM task_step WHERE part = $part AND kind = 'update' AND item IS NOT '${RESTART_ITEM}'
      ORDER BY id DESC LIMIT 1`,
    )
    .get({ part: part.id }) as { id: number; state: string; detail_json: string } | null;
  const { update: d = null, updateFrom } = stepDetail.parse(JSON.parse(u?.detail_json ?? "{}"));
  if (u?.state !== "ok" || !d || d.undone || (d.result !== "green" && d.result !== "red")) return none;
  // AC-PRG202: a merge by hand came before this step, so there is nothing to take out. An update from the base can still have a mark to
  // give back (AC-WAR27).
  if (updateFrom && d.postHeads.every((h) => d.preHeads.some((p) => p.taskRepo === h.taskRepo && p.head === h.head))) return none;
  const push = (where: string) =>
    db.query(`SELECT 1 FROM task_step WHERE part = $part AND kind = 'push' AND id > $id AND ${where}`).get({ part: part.id, id: u.id });
  if (push("state = 'ok'")) return { error: "The update is on the server now. Undo works only before the next push." };
  if (push("json_extract(detail_json, '$.lost') = 1"))
    return { error: "The app got no answer to its last push, so the update can be on the server. Push again and go on from there." };
  if (db.query(Q.busy).get({ id: t.id })) return { error: WORKING };
  const rows = repoDtos(db, t);
  // library-again.md section 3: the heads of before the update belong to the merged PR, and the start commit of the round does not.
  const round = db
    .query("SELECT task_repo FROM task_pr WHERE part = $part AND earlier_json ->> '$[#-1].step' >= $id")
    .get({ part: part.id, id: u.id }) as { task_repo: number } | null;
  if (round) {
    const r = rows.find((x) => x.id === round.task_repo);
    return { error: `The PR of ${r?.project}/${r?.repo} merged after the update, and its next PR started. Undo works only before that.` };
  }
  for (const h of d.postHeads) {
    const role = rows.find((r) => r.id === h.taskRepo)?.role;
    const now =
      role === "main"
        ? part.head
        : role === "submodule"
          ? ((
              db.query("SELECT head FROM task_pr WHERE part = $part AND task_repo = $repo").get({ part: part.id, repo: h.taskRepo }) as {
                head: string | null;
              } | null
            )?.head ?? h.head)
          : h.head;
    if (now !== h.head) return { error: "The branch changed after the update." };
  }
  return { part, step: u.id, detail: d };
}

// spec.md section 6.18.6, TaskDto bases: each repository that the update can change, with the count of the newest base check and the
// merge result of its synced PR. outcome CONFLICTED with current true marks the PR conflicted (Gate G18 has not verified the value).
function basesOf(db: Database, t: TaskRow): TaskDto["bases"] {
  const part = t.state === "implementing" || t.state === "ready" ? currentPart(db, t) : null;
  return part ? partBases(db, t, part) : [];
}

// The bases of one built part that the app created (spec.md section 6.20.10, the base check of each part).
export function partBases(db: Database, t: TaskRow, part: PartRow): TaskDto["bases"] {
  // AC-PRG193: "Update" refuses a part whose PR is in the branch of another part.
  if (!BUILT_PARTS.has(part.state) || part.adopted === 1 || inLower(db, t, part) !== null) return [];
  const check = baseCheckOf(db, t.id);
  const conflicted = (pr: number | null) => {
    const r =
      pr === null
        ? null
        : (db.query("SELECT merge_result FROM pr_merge_result WHERE pr = $id").get({ id: pr }) as { merge_result: string | null } | null);
    if (!r?.merge_result) return false;
    const m = JSON.parse(r.merge_result) as { outcome?: unknown; current?: unknown };
    return m.outcome === MERGE_CONFLICTED && m.current === true;
  };
  const moveOf = (r: UpdateRepo) => check?.moves.find((m) => m.part === part.id && m.taskRepo === r.row.id);
  return updateRepos(db, t, updateBase(db, t, part)).map((r) => ({
    taskRepo: r.row.id,
    branch: r.base,
    newCommits: moveOf(r)?.newCommits ?? 0,
    changed: r.picked,
    conflicted: conflicted(
      r.row.role === "main"
        ? part.pr
        : ((
            db.query("SELECT pr FROM task_pr WHERE part = $part AND task_repo = $repo").get({ part: part.id, repo: r.row.id }) as {
              pr: number | null;
            } | null
          )?.pr ?? null),
    ),
    ...(moveOf(r)?.theirs && { theirs: moveOf(r)?.theirs as TheirCommitsDto }),
    ...(moveOf(r)?.rewrote && { rewrote: moveOf(r)?.rewrote as string }),
  }));
}

// spec.md section 6.20.13, the step strip of a task with sub-tasks: the code parts that merged or were dropped, of all code parts, as
// the header and the part labels count them (subtaskTally). null for a task without sub-tasks.
function subtaskCount(db: Database, t: TaskRow, rows: PartRow[]): { done: number; total: number } | null {
  if (t.subtasks !== 1) return null;
  const n = subtaskTally(
    subtaskRows(db, t.id),
    rows.map((p) => ({ kind: p.kind, state: p.state, keys: keysOf(p) })),
  );
  return { done: n.done, total: n.build };
}

// spec.md section 6.18.2: the newest Claude step that asked for the newest base, when no update from the base ran after it (AC-PRG111).
// steps: newest first.
function needsBaseOf(steps: { kind: string; state: string; detail: TaskStepDto["detail"] }[]): TaskDto["needsBase"] {
  for (const s of steps) {
    if (s.kind === "update" && s.state === "ok" && !s.detail.update?.undone && !s.detail.updateFrom) return null;
    if (s.detail.needsBase) return s.detail.needsBase;
  }
  return null;
}

// jenkins-logs.md section 4, the one state of a red build at the commit of the PR. look: the newest look at this build. fix: the newest fix
// of its finding. build: what the last sync stored. null: Red without a question, or no state, because the build is green or the PR has
// another commit. The red-build row of the page is the same in both.
export function ciState(
  look: { state: StepState; detail: CiLook },
  fix: ({ state: StepState } & Pick<InstructDetail, "result" | "committed">) | null,
  build: BuildDto | null,
): CiState | null {
  if (!build || build.head !== look.detail.head || build.counts.failed === 0) return null;
  const { key, name } = look.detail.build;
  const now = build.builds?.find((b) => (key ? b.key === key : b.name === name));
  if (now && now.state !== "FAILED") return null;
  if (look.state === "cancelled") return null;
  if (look.state === "waiting" || look.state === "running") return "looking";
  const finding = look.detail.result?.caused;
  if (!finding) return "failed";
  if (fix?.result === "done" || fix?.committed) return "fixed";
  if (!fix || fix.state === "cancelled" || fix.result === "stopped") return finding;
  return fix.result === "no_change" ? "no_change" : "fixing";
}

// The newest look per PR and build of the part, newest first.
function partCi(db: Database, part: number): PartCiDto[] {
  type Row = { id: number; state: StepState; detail_json: string };
  const seen = new Set<string>();
  return (db.query(Q.looks).all({ part }) as Row[]).flatMap((r): PartCiDto[] => {
    const detail = stepDetail.parse(JSON.parse(r.detail_json)).look;
    if (!detail) return [];
    const { pr, head, build, target, result, error } = detail;
    const id = `${pr} ${build.key ?? build.name}`;
    if (seen.has(id)) return [];
    seen.add(id);
    const f = db.query(Q.lookFix).get({ part, look: r.id }) as Row | null;
    const fix = f && stepDetail.parse(JSON.parse(f.detail_json));
    const state = ciState({ state: r.state, detail }, f && fix && { ...(fix.instruct as InstructDetail), state: f.state }, buildOf(db, pr));
    if (state === null) return [];
    const summary = state === "no_change" ? (fix?.summary ?? null) : null;
    return [{ step: r.id, pr, head, build, state, why: result?.why ?? null, lines: result?.lines ?? [], target, error, summary }];
  });
}

// docs/plans/task-builder-v2.md section 7.3: TaskDto.questions holds the blocking asks, and TaskDto.assumptions the others.
const questionDto = (db: Database, q: FullQuestionRow): TaskQuestionDto => ({
  id: q.id,
  source: q.source,
  round: q.round,
  ord: q.ord,
  text: q.text,
  why: q.why,
  kind: q.kind,
  options: JSON.parse(q.options_json) as TaskQuestionDto["options"],
  recommended: q.recommended,
  answer: q.answer_json === null ? null : (JSON.parse(q.answer_json) as Answer),
  state: q.state,
  step: q.step,
  point: q.point === null ? null : pushbackOf(db, q.point),
  advice: q.advice_json === null ? null : (JSON.parse(q.advice_json) as TaskQuestionDto["advice"]),
  askedAt: q.asked_at,
  answeredAt: q.answered_at,
});

function testPassOf(db: Database, s: StepRow): Pick<TaskStepDto, "testPass"> {
  if (s.kind !== "review" || s.item !== "review" || s.run === null) return {};
  const r = db.query(Q.testPass).get({ run: s.run }) as { result: string | null; running: number } | null;
  if (r?.running) return { testPass: "running" };
  return r?.result ? { testPass: JSON.parse(r.result) } : {};
}

// The newest steps of a task, newest first.
const stepDtos = (db: Database, task: number) =>
  (db.query(Q.steps).all({ id: task }) as StepRow[]).map((s) => ({
    id: s.id,
    part: s.part,
    ord: s.ord,
    kind: s.kind,
    run: s.run,
    state: s.state,
    attempt: s.attempt,
    item: s.item,
    detail: (({ made: _, madeNew: __, newFiles: ___, ...d }) => d)(stepDetail.parse(JSON.parse(s.detail_json))),
    ...testPassOf(db, s),
    startedAt: s.started_at,
    endedAt: s.ended_at,
  }));

export function taskDto(db: Database, t: TaskRow): TaskDto {
  const partRows = db.query(Q.parts).all({ id: t.id }) as PartRow[];
  const rows = db.query(Q.questions).all({ id: t.id }) as FullQuestionRow[];
  // A plan change that is not in force is no answer.
  const kept = new Set(rows.some((q) => q.cause === "plan") ? planChanges(db, t.id).map((c) => c.id) : []);
  const asks = rows.filter((q) => q.cause !== "plan" || kept.has(q.id));
  const schedule = scheduleOf(db, t, partRows);
  const names = partNames(t.key, partRows);
  const approvals = approvalsOf(db, t);
  // After a red build, checks.ts runs no test and no lint.
  const notRunOf = (command: string) => {
    const list = taskCommands(db, t.id);
    return list.find((c) => c.id === command)?.kind === "build"
      ? list.filter((c) => c.kind === "test" || c.kind === "lint").map((c) => c.name)
      : [];
  };
  const parts = partRows.map((p): TaskPartDto => {
    const lower = lowerOf(db, t, p, partRows);
    const how = lower && lowerHowOf(db, p.id);
    const synced =
      p.pr === null ? null : (db.query(Q.partPr).get({ id: p.pr }) as (DescriptionRow & { reviewers_json: string | null }) | null);
    // no-main-pr.md rule 5: without a main PR, the reviewers of the other PRs count.
    const lists = p.pr === null ? partPrs(db, p.id).map((r) => db.query(Q.partPr).get({ id: r.pr }) as typeof synced) : [synced];
    const reviewers = lists.flatMap((r) => (r?.reviewers_json ? (JSON.parse(r.reviewers_json) as { name: string; status: string }[]) : []));
    const away = awayOf(db, p.id);
    const skips = partSkips(db, t.id, p.id);
    const unsent = p.state === "merged" ? (db.query(Q.unsent).get({ part: p.id, head: p.head }) as { text: string | null } | null) : null;
    return {
      id: p.id,
      ord: p.ord,
      kind: p.kind,
      title: p.title,
      branch: p.branch,
      baseBranch: p.base_branch,
      pr: p.pr,
      remotePr: p.remote_pr,
      state: p.state,
      head: p.head,
      pushed: p.pushed,
      lines: p.lines,
      usage: p.usage_json === null ? null : (JSON.parse(p.usage_json) as RunUsage),
      prState: synced?.state ?? null,
      waiting: [...new Set(reviewers.filter((r) => r.status !== "APPROVED").map((r) => r.name))],
      build: buildOf(db, p.pr),
      keys: p.keys_json === null ? [] : (JSON.parse(p.keys_json) as string[]),
      start: p.start_mode,
      after: p.after_part,
      adopted: p.adopted === 1,
      specDir: p.spec_dir,
      bases: partBases(db, t, p),
      lower: lower && how ? { key: lower.name, how } : null,
      gate: gateOf(db, t, p, approvals),
      wait: schedule?.waits.get(p.id) ?? null,
      ...(schedule?.kinds.has(p.id) && { waitKind: schedule.kinds.get(p.id) }),
      points: openPoints(db, p.id).map(({ payload: _, ...x }) => x),
      blocked: parseBlocked(p.blocked_json),
      // The routes set three: instructRun from the loop, comments with the user slug, and grantHold from the PR grant.
      instructRun: null,
      comments: null,
      ci: partCi(db, p.id),
      descriptionStale: synced && descriptionStale(synced),
      ...(db.query(Q.lostPush).get({ part: p.id }) !== null && { lostPush: true as const }),
      ...(away && {
        away: {
          ...away,
          lower: names.get(away.lower)?.text ?? t.key,
          ...(p.adopted === 0 && awayLoop(db, p.id) && { loop: true as const }),
        },
      }),
      ...(canSettle(t, p) && { canSettle: true as const }),
      ...(unsent?.text && { unsent: unsent.text }),
      ...(partHoldOf(db, p.id) && { hold: partHoldOf(db, p.id) as PartHold }),
      ...(skips.size > 0 && { skips: [...skips.values()].map((s) => ({ command: s.command, name: s.name, notRun: notRunOf(s.command) })) }),
    };
  });
  const docs = docsOf(t);
  const steps = stepDtos(db, t.id);
  const current = currentPart(db, t);
  const repo = repoSettings(db, t.project, t.repo);
  const commands = taskCommands(db, t.id);
  const b = blockedOf(t);
  const ask = b?.kind === "allow" && b.step ? db.query(Q.stepDetail).get({ id: b.step }) : null;
  const allowAsk = ask ? stepDetail.parse(JSON.parse((ask as { detail_json: string }).detail_json)).allowAsk : null;
  const repoStep = b?.kind === "repo" && b.step ? db.query(Q.stepDetail).get({ id: b.step }) : null;
  const repoAsk = repoStep ? stepDetail.parse(JSON.parse((repoStep as { detail_json: string }).detail_json)).repoAsk : null;
  // fix-setup-checks.md section 7: the command changes of the repair row of the reason command, each with its stale check now.
  const proposals = b?.kind === "command" && b.step ? (steps.find((s) => s.id === b.step)?.detail.proposals ?? []) : [];
  return {
    // The routes set progress again with the user slug and the loop, as they set the comments of the parts.
    ...rowDto(db, t, null),
    originPr: t.origin_pr,
    profile: t.profile,
    workflow: pinOf(t.workflow_json)?.name ?? null,
    note: t.note,
    titleFormat: titleFormatOf(db, t),
    stoppedFrom: t.stopped_from,
    sizeBy: t.size_by,
    targetBranch: t.target_branch,
    baseCommit: t.base_commit,
    specDir: t.spec_dir,
    specBranch: t.spec_branch,
    estimate: t.estimate_json === null ? null : (JSON.parse(t.estimate_json) as TaskDto["estimate"]),
    settings: grantOn(db) ? settingsOf(t) : { ...settingsOf(t), autoOpen: undefined },
    docs: docs
      ? { ...Object.fromEntries(TASK_DOCS.flatMap((d) => (docs[d] === undefined ? [] : [[d, docs[d]]]))), version: docs.version }
      : null,
    parts,
    repos: repoDtos(db, t),
    prs: partRows
      .filter((p) => p.head !== null)
      .flatMap((p) =>
        prRows(db, t, p).map(({ parent: _, depth: __, access: ___, mark: ____, ...r }) => ({
          ...r,
          reviewers: defaultReviewers(db, t, r.project, r.repo),
          build: buildOf(db, r.pr),
          ...(r.head &&
            reviewGivenUp(db, p.id, ownReviewKey(t.id, p.id, r.role === "main" ? null : r.taskRepo, r.head)) !== null && {
              noReview: true as const,
            }),
          ...(r.state === "pr_open" && appOpened(db, r) && { appOpened: true as const }),
        })),
      ),
    questions: asks.filter((q) => q.blocking === 1).map((q) => questionDto(db, q)),
    assumptions: asks.filter((q) => q.blocking === 0).map((q) => questionDto(db, q)),
    advice: adviceRuns(db, t.id),
    sorts: taskSorts(db, t.id),
    steps,
    createdAt: t.created_at,
    interview: interviewOf(db, t.id),
    plan: docs ? planDto(db, t, docs) : null,
    strip: stepStrip({
      size: t.size,
      state: t.state,
      stoppedFrom: t.stopped_from,
      parts,
      subtasks: subtaskCount(db, t, partRows),
      planReview: settingsOf(t).planReview,
    }),
    reviewers: defaultReviewers(db, t),
    // The routes set it from the loop.
    working: false,
    attachments: taskIssue(db, t)?.issue.attachments ?? [],
    files: taskFileDtos(db, t.id),
    bases: basesOf(db, t),
    needsBase: needsBaseOf(steps),
    // The routes also clear it while the loop works.
    canInstruct: !("error" in instructTarget(db, t)),
    canUndoUpdate: current !== null && !("error" in undoTarget(db, t, current.id)),
    // The routes also clear it while the loop works.
    canSetup: (t.state === "implementing" || t.state === "ready") && commands.some((c) => c.kind === "setup"),
    canChecks: (t.state === "implementing" || t.state === "ready") && commands.some((c) => c.kind !== "setup"),
    subtasks: t.subtasks === 1 ? subtaskDtos(db, t.id, partRows) : null,
    issueStatus: taskIssue(db, t)?.issue.status ?? null,
    // The header has no config at hand, so the lines name no host (as checks below).
    capabilities: capabilityLines(capabilities(db, t, "implement")),
    shell: {
      mode: repo.shellMode,
      allow: repo.allow,
      bashTimeoutSec: repo.bashTimeoutSec,
      warned: repo.shellWarnedAt !== null,
      // The header count leaves out the host names: the config is not at hand here. A step checks them (loop.ts shellOf).
      checks: repo.runChecks
        ? checkRules(commands, { mode: repo.shellMode, rules: repo.allow.map((e) => e.pattern), hosts: [] }).checks.length
        : 0,
    },
    allowAsk: allowAsk && b?.step ? { step: b.step, requests: allowAsk.requests, warning: repo.shellWarnedAt === null } : null,
    repoAsk: repoAsk?.state === "open" && b?.step ? { step: b.step, repo: repoAsk.repo, why: repoAsk.why } : null,
    commandAsk:
      proposals.length && b?.step && proposals.every((p) => p.decision === "open")
        ? { step: b.step, proposals: proposals.map((p) => ({ ...p, stale: staleProposal(p, commands) })) }
        : null,
    commandFind: commandFindOf(db, t.id, commands).dto,
    external: externalDtos(db, t.id),
    commands,
  };
}

export type TaskResult =
  // defaultsNote: task-commands.md R8, the commands that "Also save it for new tasks" kept in the task only.
  | { status: 200 | 201 | 202; task: TaskDto; defaultsNote?: string }
  | { status: 400 | 404 | 413 | 502; error: string }
  | { status: 422; error: string; line: number }
  | ({ status: 409; error: string; task?: TaskDto; running?: RunConflict["running"] } & Pick<TaskConflict, "field" | "leave" | "paste">);

// task.md of a task and its included files (spec.md section 6.17): the issue of its origin PR or of its create, with the task files.
// A task with sub-tasks adds subtasks.md (spec.md section 6.20.3). o.keys: the sub-task keys of a part run.
export const taskFilesOf = (db: Database, dataDir: string, t: TaskRow, o: TaskFileOptions = {}) => taskFileContext(db, dataDir, t, o);

// context/answers.md of a build step: the plan changes, the interview answers, the answered questions of the loop, and the answers of the
// other tasks of the key (docs/plans/task-builder-v2.md section 7.5). The repository requests that the user decided come too.
export function stepAnswers(db: Database, id: number, branch?: string): ContextFile | null {
  const t = taskRow(db, id);
  return answersFile(
    answered(db, id),
    interviewOf(db, id),
    t && earlierOf(db, t),
    planChanges(db, id),
    t ? repoAskLines(db, t, branch) : [],
  );
}
const answered = (db: Database, id: number) =>
  (db.query(Q.questions).all({ id }) as FullQuestionRow[]).filter(
    (q) => q.cause !== "plan" && (q.source === "interview" || q.answer_json !== null),
  );
// The answers that stepAnswers shows.
export function shownAnswers(db: Database, id: number): AskDbRow[] {
  const t = taskRow(db, id);
  return [...answered(db, id).filter((q) => q.state !== "assumed"), ...(t ? earlierAnswers(db, t) : [])];
}

// Section 7.5: the answers of the other tasks of the same Jira key in the same repository.
function earlierOf(db: Database, t: TaskRow) {
  const rows = earlierAnswers(db, t);
  return { key: t.key, rows, changes: [...new Set(rows.map((r) => r.task))].flatMap((id) => planChanges(db, id)) };
}

// The last base branch that the user picked for a repository (spec.md section 6.16.3).
export const lastBaseOf = (db: Database, project: string, repo: string) =>
  (db.query(Q.lastBase).get({ project, repo }) as { last_base: string | null } | null)?.last_base ?? null;
export const saveLastBase = (db: Database, project: string, repo: string, base: string, now: number) => {
  db.query(Q.lastBasePick).run({ project, repo, base, now });
};

// spec.md section 6.16.3, base preselection: the last pick when the branch search still finds exactly that name, else the default
// branch of Bitbucket (Gate G13), else the remote HEAD of `git ls-remote --symref`. A failed read goes on to the next source.
export async function preselectBase(d: {
  last: string | null;
  provider: Pick<ForgeProvider, "listBranches" | "defaultBranch"> | null;
  project: string;
  repo: string;
  remoteHead: () => Promise<string>;
}): Promise<string> {
  const { provider, project, repo, last } = d;
  if (provider && last)
    try {
      if ((await provider.listBranches(project, repo, last)).branches.some((b) => b.name === last)) return last;
    } catch (e) {
      log(`Cannot search the branches of ${project}/${repo}: ${noUrl((e as Error).message)}`);
    }
  if (provider)
    try {
      return await provider.defaultBranch(project, repo);
    } catch (e) {
      log(`Cannot read the default branch of ${project}/${repo} from Bitbucket: ${noUrl((e as Error).message)}`);
    }
  return d.remoteHead();
}

// spec.md sections 6.20.5 and 6.20.7: the part rows of an approved sub-task plan, in the transaction of the approval. A tracked PR gets
// ADOPT_OPEN or ADOPT_MERGED, and the task follows it, so the sync reads it. A plan with tracked PRs only goes to ready. t.version: the
// version after APPROVE. Nothing goes to Bitbucket or Jira.
// fixed: the part rows of an approved plan when "Add to plan" adds parts (spec.md section 6.20.14). A new part builds on one of them
// by its key, and the new ords come after theirs.
function approveParts(db: Database, t: TaskRow, parts: PlannedPart[], at: number, fixed: PartRow[] = []) {
  const state = String(initialTransition(partMachine)[0].value);
  const top = Math.max(0, ...parts.map((p) => p.n ?? 0), ...fixed.map((p) => p.ord));
  const rows: { p: PlannedPart; id: number }[] = [];
  for (const p of parts) {
    const followed = p.pr ? followKey(db, { project: t.project, repo: t.repo, pr_id: p.pr.pr }) : null;
    const row = db.query(Q.insertPart).get({
      task: t.id,
      ord: p.n ?? top + rows.filter((x) => x.p.n === null).length + 1,
      kind: p.kind,
      title: p.title,
      branch: p.branch,
      base: p.base,
      pr: followed?.id ?? null,
      remote: p.pr?.pr ?? null,
      state,
      keys: JSON.stringify(p.keys),
      start: p.start,
      spec_dir: p.specDir,
      adopted: p.pr ? 1 : 0,
      now: at,
    }) as { id: number };
    rows.push({ p, id: row.id });
  }
  for (const { p, id } of rows) {
    const after = p.after;
    if (after === null) continue;
    const lower = /^\d+$/.test(after) ? rows.find((x) => x.p.n === Number(after)) : rows.find((x) => x.p.pr && x.p.keys[0] === after);
    const old = lower ? null : fixed.find((x) => x.state !== "abandoned" && keysOf(x).includes(after));
    const lowerId = lower?.id ?? old?.id;
    if (lowerId !== undefined) db.query(Q.afterPart).run({ id, after: lowerId });
  }
  let version = t.version;
  for (const { p, id } of rows) {
    if (!p.pr) continue;
    const r = advancePart(db, { task: t.id, version, part: id }, { type: p.pr.state === "MERGED" ? "ADOPT_MERGED" : "ADOPT_OPEN" }, {}, at);
    if (r.status !== 200) throw new Refused(r.error);
    version = r.version;
  }
  if (!fixed.length && rows.every((x) => x.p.pr)) {
    const r = advance(db, { task: t.id, version }, { type: "LAST_PR_OPEN" }, {}, at);
    if (r.status !== 200) throw new Refused(r.error);
  }
}

export type TaskServiceOptions = {
  review: ReviewJobs;
  settings: Settings;
  live: Live;
  now?: () => number;
  // true: the base check of the loop ends the task (TaskLoop.endsLater).
  endsLater?: (db: Database, id: number) => boolean;
};

export function createTaskService(opts: TaskServiceOptions) {
  const { review, settings, live } = opts;
  const now = opts.now ?? Date.now;
  const changed = (id: number, pr?: number) => live.broadcast("changed", { ...(pr !== undefined && { prs: [pr] }), tasks: [id] });
  const conflict = (db: Database, t: TaskRow, error: string): TaskResult => ({
    status: 409,
    error,
    task: taskDto(db, (taskRow(db, t.id) ?? t) as TaskRow),
  });
  const busyResult = (c: RunConflict): TaskResult => ({ status: 409, error: c.error, running: c.running });
  const profile = (t: TaskRow) => taskProfile(settings.profiles(), t);
  const taskFiles = (db: Database, t: TaskRow, o: TaskFileOptions = {}) => taskFilesOf(db, review.dataDir, t, o);
  const repoDeps: RepoDeps = {
    dataDir: review.dataDir,
    provider: () => settings.provider(),
    remote: (project, repo) => review.taskRemote(project, repo),
    now,
  };
  // spec.md section 6.16.5: the interview and the spec run read every repository with access edit or read.
  const repos = (t: TaskRow) => (d: Database, head: string) => resolveTaskRepos(d, repoDeps, taskRow(d, t.id) ?? t, head);

  // item: "check" or "repair" for the runs of spec.md section 6.22.10.
  function insertStep(db: Database, task: number, kind: "interview" | "spec", run: number, item: "check" | "repair" | null = null) {
    db.query(Q.stepInsert).get({ task, kind, run, item, now: now() });
  }

  function endStep(db: Database, run: number, e: Ending): number | null {
    const state = e.status === "cancelled" ? "cancelled" : e.status === "failed" ? "failed" : "ok";
    return (db.query(Q.stepEnd).get({ run, state, now: now() }) as { id: number } | null)?.id ?? null;
  }

  const stopTask = (db: Database, t: TaskRow, step: number | null, e: Ending) =>
    stopForRun(db, { task: t.id, version: t.version }, step, e, now());

  // The effect after a run end: the next run of the task. A refused start stops the task with the reason. state: the task state that
  // the next run belongs to. A Stop between the run end and this effect leaves another state, and no run starts.
  function startNext(db: Database, id: number, state: TaskRow["state"], next: (t: TaskRow) => TaskRunStart) {
    return () => {
      const t = taskRow(db, id);
      if (t?.state !== state || t.blocked_json !== null) return;
      const r = review.taskRun(db, next(t));
      if (r.status !== 202)
        db.transaction(() => {
          const cur = taskRow(db, id);
          if (cur) stopTask(db, cur, null, { status: "failed", kind: null, text: `${r.conflict.error} Resume when it ends.`, raw: "" });
        })();
      changed(id);
    };
  }

  function interviewRun(db: Database, t: TaskRow, round: number): TaskRunStart {
    const p = profile(t);
    const { files, attachments } = taskFiles(db, t);
    const answers =
      round > 1 ? answersFile(interviewRows(db, t.id), interviewOf(db, t.id), earlierOf(db, t)) : answersFile([], null, earlierOf(db, t));
    const max = INTERVIEW_QUESTIONS[Math.min(round, INTERVIEW_QUESTIONS.length) - 1] ?? 0;
    const rounds = runLimitsOf(settings.config()?.runLimits).interviewRounds;
    return {
      task: t.id,
      kind: "interview",
      key: `task:${t.id}:interview:${round}`,
      repos: repos(t),
      project: t.project,
      repo: t.repo,
      branch: t.target_branch,
      profile: p,
      files,
      attachments,
      own: answers ? [answers] : [],
      maxTurns: INTERVIEW_TURNS,
      schema: interviewJsonSchema(),
      agent: interviewAgent(
        p,
        round,
        t.subtasks === 1,
        buildToolLines(capabilities(db, t, "interview", originsOf(settings.config()))),
        answers !== null,
      ),
      explorer: true,
      prompt: (head, instructions) =>
        buildInterviewPrompt({
          key: t.key,
          project: t.project,
          repo: t.repo,
          branch: t.target_branch,
          head,
          taskFile: files.length > 0,
          attachments: attachments.length > 0,
          answers: answers !== null,
          instructions,
          round,
          max,
        }),
      judge: (o, _ws, servers, gaps) =>
        judgeTask(o, interviewResult, "interview", servers, gaps, async (r) => {
          const c = checkQuestions(r.questions, round, rounds);
          const answer: TaskInterviewDto = { round, summary: r.summary, unknowns: r.unknowns, done: r.done };
          return { result: { ...r, questions: c.questions }, skipped: c.skipped, answer: JSON.stringify(answer) };
        }),
      started: (d, run) => insertStep(d, t.id, "interview", run),
      finish: (d, run, e) => {
        const step = endStep(d, run.id, e);
        const cur = taskRow(d, t.id);
        if (cur?.state !== "interview") return undefined;
        const r = e.result?.task as InterviewResult | undefined;
        if (!r) {
          stopTask(d, cur, step, e);
          return undefined;
        }
        const q = d.query(Q.question);
        for (const [ord, x] of r.questions.entries())
          q.run({
            task: t.id,
            round,
            ord,
            text: x.text,
            why: x.why,
            kind: x.kind,
            options: JSON.stringify(x.options),
            recommended: x.recommended,
            step,
            now: now(),
          });
        const at = { task: t.id, source: "interview" as const, round, ord: r.questions.length, step, part: null };
        insertAssumed(d, at, assumptionRows(r.assumptions), now());
        if (afterInterview(round, r.questions.length, rounds) === "ask") {
          const a = advance(d, { task: t.id, version: cur.version }, { type: "ASKED" }, {}, now());
          if (a.status !== 200) return undefined;
          const n = r.questions.length;
          const text = `Claude has ${n} ${n === 1 ? "question" : "questions"} before it writes the plan.`;
          patch(d, t.id, a.version, { blocked_json: blocked({ kind: "question", step, text }) }, now());
          return undefined;
        }
        const a = advance(d, { task: t.id, version: cur.version }, { type: "ANSWERED" }, {}, now());
        if (a.status !== 200) return undefined;
        patch(d, t.id, a.version, { blocked_json: null }, now());
        return startNext(d, t.id, "spec_draft", (x) => specRun(d, x));
      },
    };
  }

  // spec.md section 6.16.5, Proposals: the repositories with REPO_WRITE (Gate G16), at most REPO_LIST_MAX. access "read": the
  // repositories with REPO_READ for the linked repositories (docs/plans/review-v2/linked-repos.md section 7.1). q: a search past the cap.
  // The text before the first slash is the project key, the rest is the name. The result keeps only the keys "PROJECT/slug" that hold
  // q, as the search field of the browser does, because the vendor docs do not say how name matches.
  async function writableList(
    access: "write" | "read" = "write",
    q?: string,
  ): Promise<{ repos: ListedRepo[]; complete: boolean } | { error: string }> {
    try {
      const p = await settings.provider();
      if (!p) return { error: "Configure the Bitbucket URL and token first." };
      const at = q?.indexOf("/") ?? -1;
      const filter = q === undefined ? undefined : at < 0 ? { name: q } : { project: q.slice(0, at).trim(), name: q.slice(at + 1).trim() };
      const r = access === "read" ? await p.readableRepos(filter) : await p.writableRepos(filter);
      const text = q?.toLowerCase();
      const repos = text === undefined ? r.repos : r.repos.filter((x) => `${x.project}/${x.slug}`.toLowerCase().includes(text));
      return { repos: repos.map((x) => ({ project: x.project, slug: x.slug, name: x.name })), complete: r.complete };
    } catch (e) {
      return { error: noUrl((e as Error).message) };
    }
  }

  // The fields of a new plan of a spec run, and its proposals (spec.md section 6.16.5). check: the plan check of the new plan, if any.
  function storePlan(d: Database, cur: TaskRow, done: NewPlan, check?: PlanCheck) {
    const { plan, sub } = done;
    const subtasks = cur.subtasks === 1;
    // spec.md section 6.20.4: each part of a sub-task task is one small PR. The size rules of section 6.1 do not apply.
    const size = subtasks ? "small" : atLeast(plan.proposed, sizeFloor(plan.estimate, budgetOf(d, cur)).minimum);
    const docs: SubDocs = {
      ...renderDocs(cur.key, cur.title, size, plan),
      version: (docsOf(cur)?.version ?? 0) + 1,
      parsed: plan,
      approved: false,
      ...(sub && { subtasks: sub }),
      ...(check && { check }),
    };
    patch(
      d,
      cur.id,
      cur.version,
      {
        docs_json: JSON.stringify(docs),
        estimate_json: JSON.stringify(plan.estimate),
        size,
        size_by: size === plan.proposed && !subtasks ? "claude" : "rule",
        base_commit: done.head,
        blocked_json: null,
      },
      now(),
    );
    // spec.md section 6.16.5: the proposals of this run replace the ones that wait for Add or Skip.
    d.query(Q.dropProposals).run({ task: cur.id });
    for (const x of done.proposals)
      d.query(Q.propose).run({ task: cur.id, project: x.project, repo: x.repo, reason: x.reason, now: now() });
  }

  // spec.md section 6.22.5: the effect after a spec run that wrote a plan with a pending check. A task that left spec_draft gets the
  // state stopped. A refused start gets failed with the refusal sentence.
  function startCheck(db: Database, id: number, version: number) {
    return () => {
      const t = taskRow(db, id);
      const docs = t && docsOf(t);
      if (!t || !docs || docs.check?.state !== "pending" || docs.check.version !== version) return;
      if (t.state !== "spec_draft") moveCheck(db, id, version, "STOPPED", {}, now());
      else {
        const r = review.taskRun(db, planCheckRun(db, t, docs));
        if (r.status !== 202) moveCheck(db, id, version, "FAILED", { text: r.conflict.error }, now());
      }
      changed(id);
    };
  }

  // spec.md section 6.22.5: the read-only check of the plan of docs at plan.base, with no fetch and no subagent.
  function planCheckRun(db: Database, t: TaskRow, docs: Docs): TaskRunStart {
    const p = profile(t);
    const budget = budgetOf(db, t);
    const { files, attachments } = taskFiles(db, t);
    const answers = answersFile(interviewRows(db, t.id), interviewOf(db, t.id), earlierOf(db, t), planChanges(db, t.id));
    const { version, parsed } = docs;
    let nested: SnapshotRepo[] = [];
    let kept: { summary: string; problems: PlanProblem[] } | null = null;
    return {
      task: t.id,
      kind: "spec",
      key: `task:${t.id}:check`,
      repos: async (d, head) => {
        nested = await repos(t)(d, head);
        return nested;
      },
      project: t.project,
      repo: t.repo,
      branch: t.target_branch,
      profile: p,
      files: [...files, planCheckFile(t.key, docs)],
      attachments,
      own: answers ? [answers] : [],
      maxTurns: PLAN_CHECK_TURNS,
      schema: planCheckJsonSchema(),
      agent: planCheckAgent(p, budget, t.subtasks === 1),
      commit: parsed.base,
      prompt: (head, instructions) =>
        buildPlanCheckPrompt({
          key: t.key,
          project: t.project,
          repo: t.repo,
          branch: t.target_branch,
          head,
          taskFile: files.length > 0,
          attachments: attachments.length > 0,
          answers: answers !== null,
          instructions,
          budget,
        }),
      judge: (o, ws, servers, gaps) =>
        judgeTask(o, planCheckResult, "plan check", servers, gaps, async (r) => {
          const k = await keepProblems(r, parsed, ws.cache, gitEnv("/dev/null"), nested);
          kept = { summary: r.summary, problems: k.problems };
          return { result: r, skipped: k.skipped };
        }),
      started: (d, run) => insertStep(d, t.id, "spec", run, "check"),
      finish: (d, run, e) => {
        endStep(d, run.id, e);
        const cur = taskRow(d, t.id);
        // A Stop moves the task to stopped before the run ends.
        if (e.status === "cancelled" || cur?.state !== "spec_draft") {
          moveCheck(d, t.id, version, "STOPPED", {}, now());
          return undefined;
        }
        const k = kept as { summary: string; problems: PlanProblem[] } | null;
        if (!k || !e.result) {
          moveCheck(d, t.id, version, "FAILED", { text: e.text ?? "The run failed." }, now());
          return undefined;
        }
        const checks = parsed.checks ?? [];
        if (!repairNeeded(k.problems, checks)) {
          moveCheck(d, t.id, version, k.problems.length ? "SHOWN" : "CLEAN", k, now());
          return undefined;
        }
        if (!moveCheck(d, t.id, version, "REPAIR", { ...k, sent: sentProblems(k.problems, checks) }, now())) return undefined;
        return startRepair(d, t.id, version);
      },
    };
  }

  // spec.md section 6.22.6: the effect after a check that found a blocker or major problem. It starts the one repair run of the plan.
  function startRepair(db: Database, id: number, version: number) {
    return () => {
      const t = taskRow(db, id);
      const docs = t && docsOf(t);
      const c = docs?.check;
      if (!t || !docs || c?.state !== "repairing" || c.version !== version) return;
      if (t.state !== "spec_draft") moveCheck(db, id, version, "STOPPED", {}, now());
      else {
        const repair: Repair = { file: planCheckFile(t.key, docs, c.sent), commit: docs.parsed.base, version };
        const r = review.taskRun(db, specRun(db, t, undefined, repair));
        if (r.status !== 202) moveCheck(db, id, version, "FAILED", { text: couldNotRepair(r.conflict.error) }, now());
      }
      changed(id);
    };
  }

  // The finish of a repair run. done: the checked plan of a run with a result, else null. A failure keeps the first plan and does not
  // stop the task. A repair run starts no check.
  function repairFinish(d: Database, id: number, repair: Repair, done: (NewPlan & { repairs: SpecResult["repairs"] }) | null, e: Ending) {
    const cur = taskRow(d, id);
    if (e.status === "cancelled" || cur?.state !== "spec_draft") {
      moveCheck(d, id, repair.version, "STOPPED", {}, now());
      return undefined;
    }
    if (!done) {
      moveCheck(d, id, repair.version, "FAILED", { text: couldNotRepair(e.text ?? "The run failed.") }, now());
      return undefined;
    }
    const docs = docsOf(cur);
    const c = docs?.check;
    // The version guard of moveCheck: the repair replaces only the plan that it repairs.
    if (!c || c.version !== repair.version || docs?.version !== repair.version) return undefined;
    const state = nextCheck(c.state, "REPAIRED");
    if (state === null) return undefined;
    storePlan(d, cur, done, { ...c, state, version: repair.version + 1, repairs: done.repairs, text: "" });
    return undefined;
  }

  // add: the keys of "Add to plan" (spec.md section 6.20.14). The run then plans parts for these keys only, and its checked plan waits
  // in docs_json.adding. The approved plan and the task fields stay as they are. repair: the repair round of spec.md section 6.22.6.
  function specRun(db: Database, t: TaskRow, add?: string[], repair?: Repair): TaskRunStart {
    const p = profile(t);
    const budget = budgetOf(db, t);
    const { files, attachments } = taskFiles(db, t);
    const answers = answersFile(interviewRows(db, t.id), interviewOf(db, t.id), earlierOf(db, t), planChanges(db, t.id));
    let plan: Plan | null = null;
    let sub: SubtaskPlan | null = null;
    let listed: ListedRepo[] = [];
    let proposals: SpecResult["repos"] = [];
    let nested: SnapshotRepo[] = [];
    const subtasks = t.subtasks === 1;
    // The untrusted files of the snapshot: the task files, context/repo-list.md, context/related-work.md, and context/pr-history.md of a
    // sub-task task. A repair run adds context/plan-check.md.
    const untrusted = [...files, ...(repair ? [repair.file] : [])];
    let repairs: SpecResult["repairs"] = [];
    return {
      task: t.id,
      kind: "spec",
      key: `task:${t.id}:spec`,
      repos: async (d, head) => {
        const out = await repos(t)(d, head);
        nested = out;
        const l = await writableList();
        listed = "error" in l ? [] : l.repos;
        const skipped = repoDtos(d, t).filter((r) => r.proposal === "skipped");
        // prepareTaskWorkspace writes the files after this hook resolves, so the list joins them here.
        untrusted.push(
          repoListFile(
            "error" in l ? null : l,
            skipped.map((r) => `${r.project}/${r.repo}`),
            "error" in l ? l.error : "",
          ),
        );
        const p = await settings.provider().catch(() => null);
        // spec.md section 6.22.4: a task with sub-tasks reads its own key only, because subtasks.md covers the sub-task keys.
        const parent = subtasks ? null : taskIssue(d, t)?.issue.parent;
        const keys = parent && parent !== t.key ? [t.key, parent] : [t.key];
        untrusted.push(
          await relatedWorkFile(
            d,
            { provider: p, dataDir: review.dataDir },
            { id: t.id, project: t.project, repo: t.repo, branch: t.target_branch },
            head,
            keys,
          ),
        );
        if (subtasks) {
          // spec.md section 6.20.2: the found work, then subtasks.md again with its result.
          const notes = await findWork(
            d,
            { provider: p, dataDir: review.dataDir, remote: () => review.taskRemote(t.project, t.repo) },
            t,
            head,
            add && new Set(add),
          );
          for (const f of taskFiles(d, t, { searched: true, notes }).files) {
            const i = untrusted.findIndex((x) => x.name === f.name);
            if (i >= 0) untrusted[i] = f;
          }
          untrusted.push(await prHistoryFile(d, p, settings.config()?.userSlug ?? null, t.project, t.repo));
        }
        return out;
      },
      project: t.project,
      repo: t.repo,
      branch: t.target_branch,
      profile: p,
      files: untrusted,
      attachments,
      own: [...(answers ? [answers] : []), commandsFile(repoSettings(db, t.project, t.repo).commands)],
      maxTurns: runLimitsOf(settings.config()?.runLimits).planTurns,
      schema: specJsonSchema(),
      agent: specAgent(
        p,
        budget,
        process.platform,
        subtasks,
        buildToolLines(capabilities(db, t, "spec", originsOf(settings.config()))),
        repair !== undefined,
      ),
      explorer: true,
      ...(repair && { commit: repair.commit }),
      prompt: (head, instructions) => {
        const text = buildSpecPrompt({
          key: t.key,
          project: t.project,
          repo: t.repo,
          branch: t.target_branch,
          head,
          taskFile: files.length > 0,
          attachments: attachments.length > 0,
          answers: answers !== null,
          instructions,
          budget,
          ...(repair && { repair: true }),
        });
        return add ? `${text}\n\n${addLines(add)}` : text;
      },
      judge: (o, ws, servers, gaps) =>
        judgeTask(o, specResult, "spec", servers, gaps, async (r) => {
          const base = ws.sourceHead;
          // task-builder-v2.md section 5.3: the proofs name a saved command or a planned one, and the hosts come from the manifest.
          const known = {
            saved: repoSettings(db, t.project, t.repo).commands.map((c) => c.name),
            hosts: capabilities(db, t, "spec", originsOf(settings.config())).buildHosts.map((h) => h.name),
          };
          const app = await checkPlan(r, t.spec_dir, base, ws.cache, gitEnv("/dev/null"), nested, known);
          // spec.md section 6.22.2: in add mode the lines join sub.notes, which go to skipped too.
          const lines = checkLines(app);
          const skipped = add ? [] : lines;
          const rows = repoDtos(db, t);
          const inTask = rows.filter((x) => x.proposal === null || x.proposal === "added");
          proposals = checkProposals(
            r.repos,
            listed,
            inTask,
            rows.filter((x) => x.proposal === "skipped"),
            skipped,
          );
          if (subtasks) {
            const all = subtaskRows(db, t.id);
            // spec.md section 6.20.14: only the new keys can get parts. A part can build on a part of the approved plan by its key.
            const outside = add
              ? (db.query(Q.parts).all({ id: t.id }) as PartRow[]).filter((x) => x.state !== "abandoned").flatMap(keysOf)
              : [];
            sub = checkSubtaskPlan(r, add ? all.filter((x) => add.includes(x.key)) : all, t.target_branch, outside);
            if (add) sub.notes.push(...lines);
            skipped.push(...sub.notes);
          }
          plan = toPlan(r, base, app, skipped, hostsOf(originsOf(settings.config())));
          repairs = r.repairs;
          return { result: { ...r, repos: proposals }, skipped };
        }),
      started: (d, run) => insertStep(d, t.id, "spec", run, repair ? "repair" : null),
      finish: (d, run, e) => {
        const step = endStep(d, run.id, e);
        const cur = taskRow(d, t.id);
        if (repair) return repairFinish(d, t.id, repair, plan && e.result ? { plan, sub, repairs, proposals, head: run.head } : null, e);
        if (add) {
          // A failed run keeps the approved plan and the build. The Log tab shows the step, and "Add to plan" can run again.
          const docs = cur && (cur.state === "implementing" || cur.state === "ready") ? docsOf(cur) : null;
          if (!cur || !docs || !plan || !sub || !e.result) return undefined;
          const ords = (d.query(Q.parts).all({ id: t.id }) as PartRow[]).map((x) => x.ord);
          const adding = shiftAdded(plan, sub, Math.max(0, ...ords, ...docs.parsed.parts.map((x) => x.n)));
          patch(d, t.id, cur.version, { docs_json: JSON.stringify({ ...docs, adding }) }, now());
          return undefined;
        }
        if (cur?.state !== "spec_draft") return undefined;
        if (!plan || !e.result) {
          stopTask(d, cur, step, e);
          return undefined;
        }
        // spec.md section 6.22.5: a new plan gets one check run unless the setting is off.
        const version = (docsOf(cur)?.version ?? 0) + 1;
        const check = settings.config()?.taskPlanCheck !== false;
        storePlan(d, cur, { plan, sub, proposals, head: run.head }, check ? pendingCheck(version) : undefined);
        const round = (d.query(Q.lastRound).get({ task: t.id }) as { round: number }).round + 1;
        const assumed = assumptionRows((e.result.task as SpecResult).assumptions);
        insertAssumed(d, { task: t.id, source: "interview", round, ord: 0, step, part: null }, assumed, now());
        return check ? startCheck(d, t.id, version) : undefined;
      },
      // The parts of "Add to plan" start from the newest base head, so the run keeps no base ref.
      ...(!add && { keep: "base" }),
    };
  }

  // POST /api/tasks (spec.md section 6.11): the open task of the key, or a new task with its interview run.
  async function create(input: TaskCreateInput): Promise<TaskResult> {
    const db = review.open();
    if (!db) return { status: 409, error: "Configure the Bitbucket URL and token first." };
    const open = () => db.query(Q.open).get({ project: input.project, repo: input.repo, key: input.key }) as TaskRow | null;
    const found = open();
    if (found) return { status: 200, task: taskDto(db, found) };
    type Pr = { id: number; project: string; repo: string; target_branch: string | null };
    let pr: Pr | null = null;
    if (input.originPr !== undefined) {
      pr = db.query(Q.pr).get({ id: input.originPr }) as Pr | null;
      if (!pr) return { status: 404, error: "Pull request not found." };
      if (pr.project !== input.project || pr.repo !== input.repo)
        return { status: 400, error: "The pull request is in another repository." };
      if (!db.query(Q.prTask).get({ pr: pr.id, key: input.key }))
        return { status: 404, error: "This pull request does not name that task." };
    }
    const list = settings.profiles();
    if (input.profile !== undefined && taskProfileId(list, input.profile) !== input.profile)
      return { status: 400, error: "Pick a review profile from the list. An Explain profile cannot build a task." };
    // Only rl-explorer reads the profile, and the pin holds no rl-explorer.
    const pin =
      input.workflow === undefined
        ? null
        : pinWorkflow(input.workflow, presetAgents(taskProfile(list, { profile: input.profile ?? null })));
    if (input.workflow !== undefined && !pin) return { status: 400, error: "Pick a workflow from the list." };
    const busy = review.busy();
    if (busy) return busyResult(busy);
    // The task text: the fetched text of the origin PR, else one Jira fetch on this click (BRIEF 3.6, decision Q4).
    const stored = pr ? (db.query(Q.context).get({ pr: pr.id, key: input.key }) as { json: string } | null) : null;
    let issue: IssueContext;
    if (stored) issue = JSON.parse(stored.json) as IssueContext;
    else {
      const got = await fetchIssue(input.key);
      if ("status" in got) return got;
      issue = got.issue;
    }
    // spec.md section 6.17: the files that Claude gets. Without a pick, the setting askAttachments decides: off gives every file that
    // can go to runs, on gives none until the user ticks one.
    const askOff = settings.config()?.askAttachments === false;
    // renewed: this click read the stored text again, so its attachment list is new.
    let renewed = false;
    // A text from another Jira origin, or from before the origin field, lists IDs that this Jira may give to other files. Only a
    // download uses the IDs, so only a pick reads the issue again.
    if (pr && stored && (input.files?.length || (askOff && (issue.attachments ?? []).some((a) => !listedOnly(a))))) {
      const source = await settings.jira().catch(() => null);
      if (source && issue.origin !== source.origin) {
        const got = await fetchIssue(input.key);
        if ("status" in got) return got;
        issue = got.issue;
        storeContext(db, pr.id, input.key, issue, now(), true);
        live.broadcast("changed", { prs: [pr.id] });
        renewed = true;
      }
    }
    const listing = issue.attachments ?? [];
    const ids = input.files ?? (askOff ? listing.filter((a) => !listedOnly(a)).map((a) => a.id) : []);
    const picked = [...new Set(ids)].map((x) => listing.find((a) => a.id === x));
    if (picked.some((a) => !a))
      return renewed
        ? { status: 409, error: LIST_CHANGED }
        : { status: 400, error: "The task lists no such attachment. Read the task again." };
    const files: (AttachmentMeta & { issue?: string })[] = picked as AttachmentMeta[];
    // spec.md section 6.20.1: sub-task mode when the parent has sub-tasks and the user picked it, else when one is not done.
    const listed = issue.subtasks ?? [];
    const withSubtasks = listed.length > 0 && (input.subtasks ?? subtasksFirst(listed));
    if (input.subtaskFiles && !withSubtasks) return { status: 400, error: `${input.key} has no sub-tasks to build.` };
    let subs: { sub: IssueSubtask; issue: IssueContext | null }[] = [];
    if (withSubtasks) {
      const got = await readSubtasks(input.key, listed);
      if ("status" in got) return got;
      subs = got.subs;
      for (const f of input.subtaskFiles ?? [])
        if (!subs.some((s) => s.issue && s.sub.key === f.key))
          return { status: 400, error: `${f.key} is no open sub-task of ${input.key}.` };
      // spec.md section 6.20.3: the ticked files of each open sub-task, with the rule of files when the form sent no pick.
      for (const { sub, issue: i } of subs) {
        const list = i?.attachments ?? [];
        const want =
          input.subtaskFiles?.find((f) => f.key === sub.key)?.files ?? (askOff ? list.filter((a) => !listedOnly(a)).map((a) => a.id) : []);
        for (const id of new Set(want)) {
          const a = list.find((x) => x.id === id);
          if (!a) return { status: 400, error: "The task lists no such attachment. Read the task again." };
          // A Jira attachment ID is unique on its server. The first issue that lists it keeps it.
          if (!files.some((x) => x.id === id)) files.push({ ...a, issue: sub.key });
        }
      }
    }
    // The caps of section 6.17 count the files of the parent and of its sub-tasks together.
    const problem = pickProblem(files, 0);
    if (problem) return problem;
    // spec.md section 6.16.3: the origin PR target no longer sets the base.
    let branch: string;
    try {
      branch = await preselectBase({
        last: lastBaseOf(db, input.project, input.repo),
        provider: await settings.provider().catch(() => null),
        project: input.project,
        repo: input.repo,
        remoteHead: async () => remoteHead(review.dataDir, await review.taskRemote(input.project, input.repo)),
      });
    } catch (e) {
      if (e instanceof NoCloneLink) return { status: 409, error: e.message };
      return { status: 502, error: `Cannot read the default branch of ${input.project}/${input.repo}. ${noUrl((e as Error).message)}` };
    }
    // The downloads come before the task row, so the interview of the same transaction reads the files.
    let fetched: Fetched[] = [];
    if (files.length) {
      // A 404 on a file of a stored text that this click did not read again: read the task issue once.
      const got = await download(db, files, async (e) => {
        if (!pr || !stored || renewed || e.issue !== undefined) return null;
        const r = await fetchIssue(input.key);
        if ("status" in r) return r;
        storeContext(db, pr.id, input.key, r.issue, now(), true);
        live.broadcast("changed", { prs: [pr.id] });
        return (r.issue.attachments ?? []).some((a) => a.id === e.att);
      });
      if ("status" in got) return got;
      fetched = got.fetched;
    }
    const fetchedAt = now();
    let id: number;
    let status: 200 | 201 = 201;
    try {
      id = db.transaction(() => {
        const again = open();
        if (again) {
          status = 200;
          dropFetched(review.dataDir, fetched);
          return again.id;
        }
        if (pr && !stored) storeContext(db, pr.id, input.key, issue, fetchedAt, true);
        const repo = repoSettings(db, input.project, input.repo);
        const row = db.query(Q.insert).get({
          project: input.project,
          repo: input.repo,
          key: input.key,
          title: oneLine(issue.summary).slice(0, 200) || input.key,
          origin: pr?.id ?? null,
          state: String(initialTransition(taskMachine)[0].value),
          target: branch,
          spec_dir: repo.specDir.replaceAll("{key}", input.key),
          issue: pr ? null : JSON.stringify(issue),
          profile: input.profile ?? preselectProfile(db, list, input.project, input.repo),
          subtasks: withSubtasks ? 1 : 0,
          workflow: pin && JSON.stringify(pin),
          note: input.note || null,
          now: fetchedAt,
        }) as { id: number };
        saveMainRepo(db, { id: row.id, project: input.project, repo: input.repo }, branch, null, fetchedAt);
        saveSubtasks(db, row.id, subs, fetchedAt);
        saveFetched(db, row.id, fetched);
        const r = review.taskRun(db, interviewRun(db, taskRow(db, row.id) as TaskRow, 1));
        if (r.status !== 202) throw new Refused(r.conflict.error, r.conflict);
        return row.id;
      })();
    } catch (e) {
      dropFetched(review.dataDir, fetched);
      if (e instanceof Refused && e.running) return busyResult(e.running);
      throw e;
    }
    changed(id, pr && !stored ? pr.id : undefined);
    return { status, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // One Jira read of a key, then the reads of its Duplicate and Cloners issues (jira-context.md section 3.7). A failure of the key read
  // gives the fixed sentence of its kind. linked: false skips the reads of section 3.7.
  async function fetchIssue(key: string, linked = true): Promise<{ issue: IssueContext } | TaskResult> {
    const source = await jira();
    if ("status" in source) return source;
    try {
      const issue = await source.fetchIssue(key);
      return { issue: linked ? { ...issue, ...(await readLinked(source, issue)) } : issue };
    } catch (e) {
      if (!(e instanceof ContextError)) throw e;
      log(`Jira fetch for a task failed: ${e.message}`);
      return { status: 502, error: JIRA_FAILED[e.kind] };
    }
  }

  // spec.md section 6.20.1: one read of each sub-task that is not done, one after the other, in the order of subtasksKept. A done
  // sub-task keeps the key, summary, and status of the parent read. A sub-task of another parent is dropped.
  async function readSubtasks(
    parent: string,
    listed: IssueSubtask[],
  ): Promise<{ subs: { sub: IssueSubtask; issue: IssueContext | null }[] } | TaskResult> {
    const source = await jira();
    if ("status" in source) return source;
    const siblings = listed.map((s) => s.key);
    const subs: { sub: IssueSubtask; issue: IssueContext | null }[] = [];
    try {
      for (const sub of subtasksKept(listed)) {
        if (sub.category === "done") subs.push({ sub, issue: null });
        else {
          const issue = await source.fetchSubtask(parent, siblings, sub.key);
          if (issue) subs.push({ sub, issue });
        }
      }
    } catch (e) {
      if (!(e instanceof ContextError)) throw e;
      log(`Jira fetch for a sub-task failed: ${e.message}`);
      return { status: 502, error: JIRA_FAILED[e.kind] };
    }
    return { subs };
  }

  async function jira(): Promise<ContextSource | TaskResult> {
    let source: ContextSource | null;
    try {
      source = await settings.jira();
    } catch {
      return { status: 502, error: "Cannot read the Jira CA file." };
    }
    return source ?? { status: 409, error: "Set up Jira in Settings first." };
  }

  // relist: on a 404, reads the list of the failed file again and tells if it still lists the ID. null: no new read.
  async function download(
    db: Database,
    files: (AttachmentMeta & { issue?: string })[],
    relist?: (e: TaskFileError) => Promise<boolean | TaskResult | null>,
  ): Promise<{ fetched: Fetched[] } | TaskResult> {
    const source = await jira();
    if ("status" in source) return source;
    try {
      return { fetched: await fetchFiles(db, review.dataDir, source, files) };
    } catch (e) {
      if (!(e instanceof TaskFileError)) throw e;
      const listed = e.kind === "not_found" && relist ? await relist(e) : null;
      if (listed !== null && typeof listed === "object") return listed;
      if (listed === false) return { status: 409, error: LIST_CHANGED };
      return { status: 502, error: e.message };
    }
  }

  // The listing of att in the stored texts of a task: the task issue, then its sub-tasks. origin: of the text that lists it.
  function listedFile(db: Database, t: TaskRow, att: string): { meta: AttachmentMeta & { issue?: string }; origin?: string } | null {
    const i = taskIssue(db, t)?.issue;
    const a = i?.attachments?.find((x) => x.id === att);
    if (a) return { meta: a, origin: i?.origin };
    for (const r of t.subtasks === 1 ? subtaskRows(db, t.id) : []) {
      const s = r.issue_json === null ? null : (JSON.parse(r.issue_json) as IssueContext);
      const b = s?.attachments?.find((x) => x.id === att);
      if (b) return { meta: { ...b, issue: r.key }, origin: s?.origin };
    }
    return null;
  }

  // POST /api/tasks/issue (spec.md section 6.17): the summary and the attachments of a key before its task exists.
  async function issue(key: string): Promise<TaskIssueDto | TaskResult> {
    if (!review.open()) return { status: 409, error: "Configure the Bitbucket URL and token first." };
    const got = await fetchIssue(key, false);
    if ("status" in got) return got;
    const i = got.issue;
    return { key, summary: i.summary, status: i.status, attachments: i.attachments ?? [], subtasks: i.subtasks ?? [] };
  }

  // PUT /api/tasks/:id/files/:att (spec.md section 6.17): a tick downloads a listed file once and includes it. An untick keeps the
  // file and leaves it out. The next Claude step of the task reads the change. No task version: the task state does not change.
  async function file(db: Database, id: number, att: string, include: boolean): Promise<TaskResult> {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    const have = taskFileDto(db, id, att);
    if (have || !include) {
      if (have && include) {
        const why = fileOnly(have);
        if (why) return { status: 400, error: `${have.filename}: ${why}` };
      }
      if (have && have.include !== include) {
        setInclude(db, id, att, include);
        changed(id);
      }
      return { status: 200, task: taskDto(db, t) };
    }
    // spec.md section 6.20.3: a file of a sub-task goes to the folder of its key. The task cap counts the files of every issue.
    let hit = listedFile(db, t, att);
    if (!hit) return { status: 404, error: "The task lists no such attachment." };
    const source = await jira();
    if ("status" in source) return source;
    // A text from another Jira origin, or from before the origin field, lists IDs that this Jira may give to other files.
    const renewed = hit.origin !== source.origin;
    if (renewed) {
      const r = await rereadTask(db, t);
      if (r) return r;
      const cur = taskRow(db, id);
      hit = cur && listedFile(db, cur, att);
      if (!hit) return { status: 409, error: LIST_CHANGED };
    }
    const meta = hit.meta;
    const problem = pickProblem([meta], usedBytes(db, id));
    if (problem) return problem;
    // A 404 on a text that this tick did not read again: read the texts of the task once.
    const got = await download(db, [meta], async () => {
      if (renewed) return null;
      const r = await rereadTask(db, t);
      if (r) return r;
      const cur = taskRow(db, id);
      return cur !== null && listedFile(db, cur, att) !== null;
    });
    if ("status" in got) return got;
    // The task can go away during the download.
    const saved = db.transaction(() => {
      if (!taskRow(db, id)) return false;
      saveFetched(db, id, got.fetched);
      return true;
    })();
    if (!saved) {
      dropFetched(review.dataDir, got.fetched);
      return { status: 404, error: "Task not found." };
    }
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // The checks of every mutation: the task, its version, its state, and no running step.
  function load(db: Database, id: number, version: number, state: TaskState): TaskRow | TaskResult {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.version !== version) return conflict(db, t, TASK_CHANGED);
    if (t.state !== state) return conflict(db, t, TASK_STATE_TEXT[t.state]);
    if (db.query(Q.busy).get({ id })) return conflict(db, t, "Claude is still working on this task. Wait for the step to end.");
    return t;
  }

  // POST /api/tasks/:id/answers: stores the answers, then starts round 2 or the spec run (spec.md section 6.2).
  function answers(db: Database, id: number, input: TaskAnswersInput): TaskResult {
    const t = load(db, id, input.version, "interview");
    if ("status" in t) return t;
    const open = openQuestions(db, id);
    if (!open.length) return conflict(db, t, "No question waits for an answer.");
    const given = new Map(input.answers.map((a) => [a.question, a]));
    if (given.size !== input.answers.length) return { status: 400, error: "Each question takes one answer." };
    for (const q of given.keys())
      if (!open.some((x) => x.id === q)) return { status: 400, error: `Question ${q} does not wait for an answer.` };
    for (const q of open) {
      const a = given.get(q.id);
      if (!a && !input.recommended) return { status: 400, error: "Answer each question, or use the recommended answers." };
      const problem = a && answerProblem(q, a);
      if (problem) return { status: 400, error: problem };
    }
    const busy = review.busy();
    if (busy) return busyResult(busy);
    const round = (open[0] as QuestionRow).round;
    const last = interviewOf(db, id);
    const next = afterAnswers(round, last?.round === round ? last.done : true, runLimitsOf(settings.config()?.runLimits).interviewRounds);
    try {
      db.transaction(() => {
        const at = now();
        for (const q of open) {
          const a = given.get(q.id);
          const answer: Answer = a ? { choice: a.choice ?? null, text: a.text?.trim() ?? "" } : recommendedAnswer(q);
          moveAsk(db, id, q.id, "ANSWER", answer, at);
        }
        const v = patch(db, id, t.version, { blocked_json: null }, at);
        if (next === "spec") {
          const r = advance(db, { task: id, version: v }, { type: "ANSWERED" }, {}, at);
          if (r.status !== 200) throw new Refused(r.error);
        }
        const cur = taskRow(db, id) as TaskRow;
        const r = review.taskRun(db, next === "spec" ? specRun(db, cur) : interviewRun(db, cur, round + 1));
        if (r.status !== 202) throw new Refused(r.conflict.error, r.conflict);
      })();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return e.running ? busyResult(e.running) : conflict(db, t, e.message);
    }
    changed(id);
    return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // spec.md section 6.22.5, Plan approval: the plan actions wait while the plan check or its repair waits or runs.
  function checkConflict(db: Database, id: number, version: number): TaskResult | null {
    const t = taskRow(db, id);
    return t?.version === version && t.state === "spec_draft" && checkWaits(docsOf(t)?.check) ? conflict(db, t, CHECK_WAITS_TEXT) : null;
  }

  // The plan screen actions need the plan of the spec run.
  function loadPlan(db: Database, id: number, version: number): { t: TaskRow; docs: Docs } | TaskResult {
    const waits = checkConflict(db, id, version);
    if (waits) return waits;
    const t = load(db, id, version, "spec_draft");
    if ("status" in t) return t;
    const docs = docsOf(t);
    return docs ? { t, docs } : conflict(db, t, "The plan is not ready yet.");
  }

  // A size under the minimum of the app rules is refused with the rule lines (spec.md section 6.1, AC-B4).
  function sizeProblem(db: Database, t: TaskRow, docs: Docs, size: TaskSize): string | null {
    const floor = sizeFloor(docs.parsed.estimate, budgetOf(db, t));
    return atLeast(size, floor.minimum) === size ? null : floor.rules.join(" ");
  }

  // The fields of a size change: the files of the plan move to the files of the new size.
  function resized(t: TaskRow, docs: Docs, size: TaskSize, approved: boolean): Patch {
    const from = t.size ?? docs.parsed.proposed;
    if (from === size) return { docs_json: JSON.stringify({ ...docs, approved }), size, size_by: t.size_by };
    const next: Docs = {
      ...convertDocs(t.key, t.title, from, size, docs),
      version: docs.version + 1,
      parsed: docs.parsed,
      approved,
      ...(docs.check && { check: docs.check }),
    };
    return { docs_json: JSON.stringify(next), size, size_by: "user" };
  }

  // POST /api/tasks/:id/size.
  function size(db: Database, id: number, input: TaskSizeInput): TaskResult {
    const l = loadPlan(db, id, input.version);
    if ("status" in l) return l;
    const problem = sizeProblem(db, l.t, l.docs, input.size);
    if (problem) return conflict(db, l.t, problem);
    if (l.t.size === input.size) return { status: 200, task: taskDto(db, l.t) };
    patch(db, id, l.t.version, resized(l.t, l.docs, input.size, false), now());
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // PUT /api/tasks/:id/docs: stores an edit of one plan file. The tasks grammar parses back into the stored parts. A parse error keeps
  // the old text (spec.md section 6.14).
  function docs(db: Database, id: number, input: z.infer<typeof taskDocInput>): TaskResult {
    const l = loadPlan(db, id, input.version);
    if ("status" in l) return l;
    const size = l.t.size ?? l.docs.parsed.proposed;
    if (!levelDocs(docsLevel(l.docs)).includes(input.doc)) return conflict(db, l.t, `A ${size} plan has no ${input.doc}.md.`);
    const next = editDocs(l.docs, { [input.doc]: input.text });
    if ("error" in next) return { status: 422, error: next.error, line: next.line };
    patch(db, id, l.t.version, { docs_json: JSON.stringify(next) }, now());
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // POST /api/tasks/:id/plan: the plan approval. The first pass only checks and names the new branches. The second pass checks all of it
  // again and writes, with no await between, so a change during the remote read gives the normal refusal. No answer of the server blocks
  // no approval.
  async function plan(db: Database, id: number, input: TaskPlanInput): Promise<TaskResult> {
    const first = approve(db, id, input, null);
    if (!("names" in first)) return first;
    if (!first.names.length) return approve(db, id, input, []) as TaskResult;
    const limit = Bun.sleep(APPROVE_CHECK_MS).then(() => null);
    const reads = await Promise.all(
      editRows(taskRepos(db, first.t)).map(async (r) => {
        const rules = ruledOf(r, first.names);
        const read = branchesOf(r, first.names).catch((e: Error) => {
          log(`The branch check of ${r.project}/${r.repo} at the approval of task ${id} failed: ${noUrl(e.message)}`);
          return null;
        });
        return { r, got: await Promise.race([read, limit]), ruled: await rules };
      }),
    );
    // spec.md AC-PRG318: a name that is in one repository continues in all of them, so the cache of each one can hold it back.
    const on = first.again.filter((name) => reads.some((x) => x.got?.has(name)));
    const heads = await Promise.all(
      reads.map(async ({ r, got, ruled }): Promise<RepoHeads> => {
        let held: string | null = null;
        for (const name of got ? on : []) {
          const head = got?.get(name) ?? r.pinned ?? r.base_commit;
          if (head && !held)
            held = await whyHeld(
              { dataDir: review.dataDir, db, task: id },
              { project: r.project as string, repo: r.repo as string },
              name,
              head,
            );
        }
        return { repo: otherRepo(r), heads: [...(got?.keys() ?? [])], ruled, held };
      }),
    );
    return approve(db, id, input, heads) as TaskResult;
  }

  // The server branches of one repository that names can meet, for the branch check of the plan form and of the plan approval.
  const branchesOf = async (r: TaskRepoRow, names: string | readonly string[]) =>
    remoteBranches(review.dataDir, await review.taskRemote(r.project as string, r.repo as string), names, true);
  // The rules read has its own time limit. A read that fails or ends late refuses nothing: the pre-flight reads the rules again.
  const ruledOf = async (r: TaskRepoRow, names: readonly string[]): Promise<[name: string, repo: string] | null> => {
    const [project, repo] = [r.project as string, r.repo as string];
    const read = settings
      .provider()
      .then((p) => p && ruledName(p, project, repo, names))
      .catch((e: Error) => {
        log(`Cannot read the branch rules of ${project}/${repo}: ${noUrl(e.message)}`);
        return null;
      });
    const name = await Promise.race([read, Bun.sleep(APPROVE_CHECK_MS).then(() => null)]);
    return name ? [name, `${project}/${repo}`] : null;
  };
  const otherRepo = (r: TaskRepoRow) => (r.role === "main" ? null : `${r.project}/${r.repo}`);

  // The new branches of an approval, for the remote read. again: the ones that continue a branch of the server. t: the task of that pass.
  type Planned = { t: TaskRow; names: string[]; again: string[] };
  // The part start continues only on a branch that the plan found for its sub-task (startPart in loop.ts).
  const foundNames = (db: Database, id: number, names: readonly string[]) => {
    const found = new Set(
      subtaskRows(db, id).flatMap((r) => foundOf(r.found_json).flatMap((f) => (f.kind === "branch" && f.error === null ? [f.name] : []))),
    );
    return names.filter((n) => found.has(n));
  };

  // The size and the picked commands of the plan approval. The first plan of a repository needs the warning. heads: the server branches
  // of the branch check per repository. null: write nothing and return the names to check.
  function approve(db: Database, id: number, input: TaskPlanInput, heads: RepoHeads[] | null): TaskResult | Planned {
    if (input.autoOpen && !grantOn(db)) return { status: 400, error: NO_GRANT };
    const t0 = taskRow(db, id);
    // spec-pr-path.md section 2: only a medium or large plan of a task without sub-tasks takes a plan review choice.
    if (input.review && t0?.subtasks === 1)
      return { status: 400, error: "A task with sub-tasks builds one PR per sub-task. It takes no plan review." };
    if (t0?.subtasks === 1 && (t0.state === "implementing" || t0.state === "ready")) return approveAdded(db, t0, input, heads);
    const l = loadPlan(db, id, input.version);
    if ("status" in l) return l;
    const { t, docs } = l;
    // spec.md section 6.20.4: a sub-task task is small. The size rules of section 6.1 do not apply to it.
    const subtasks = t.subtasks === 1;
    if (input.subtasks && !subtasks) return { status: 400, error: `${t.key} builds no sub-tasks.` };
    if (input.review && input.size === "small") return { status: 400, error: "Only a medium or large plan takes a plan review choice." };
    const size = subtasks ? "small" : input.size;
    const problem = subtasks ? null : sizeProblem(db, t, docs, size);
    if (problem) return conflict(db, t, problem);
    // spec.md section 6.16.3: each pick names a repository of the task with access edit and the base that the plan was written on. A
    // different base goes through PUT /api/tasks/:id/base, which writes the plan again.
    const rows = taskRepos(db, t);
    const picks = input.bases ?? [];
    if (new Set(picks.map((b) => b.taskRepo)).size !== picks.length)
      return { status: 400, error: "Each repository takes one base branch." };
    for (const b of picks) {
      const r = rows.find((x) => x.id === b.taskRepo);
      if (r?.access !== "edit" || !r.project || !r.repo)
        return { status: 400, error: `Repository ${b.taskRepo} is not a repository that the task changes.` };
      const stored = r.role === "main" ? t.target_branch : r.base_branch;
      if (b.branch !== stored)
        return conflict(db, t, `The plan was written on ${stored}. Change the base branch of ${r.project}/${r.repo} first.`);
    }
    const repo = repoSettings(db, t.project, t.repo);
    const offered = commandsOf(docs.parsed, repo.commands);
    const ids = input.commands.map((c) => (typeof c === "string" ? c : c.id));
    if (new Set(ids).size !== ids.length) return { status: 400, error: "Each command is picked once." };
    const picked: TaskCommand[] = [];
    for (const x of input.commands) {
      // spec.md section 6.3: an edited or added command is the user's own argv list.
      if (typeof x !== "string") {
        if (!x.id.startsWith(NEW_COMMAND) && !offered.some((o) => o.id === x.id))
          return { status: 400, error: `Command ${x.id} is not in the plan.` };
        picked.push(x);
        continue;
      }
      const c = offered.find((o) => o.id === x);
      if (!c) return { status: 400, error: `Command ${x} is not in the plan.` };
      const { saved: _, timeoutReason: _r, unused: _u, local: _l, ...cmd } = c;
      picked.push(cmd);
    }
    // task-builder-v2.md section 6.1 and check-order.md fix 3.
    const clash = nameClash(picked);
    if (clash !== null) return { status: 400, error: nameClashText(clash) };
    for (const c of picked) {
      const problem = localProblem(c);
      if (problem) return { status: 400, error: problem };
    }
    // spec.md section 6.21 (D2): the picked command patterns join the list of the repository. The first ones need the shell warning.
    const allowIds = (input.allow ?? []).map((a) => (typeof a === "string" ? a : a.id));
    if (new Set(allowIds).size !== allowIds.length) return { status: 400, error: "Each command pattern is picked once." };
    const offeredAllow = allowOf(docs.parsed, repo.allow);
    const allowPicks: { pattern: string; reason: string }[] = [];
    for (const a of input.allow ?? []) {
      const o = offeredAllow.find((x) => x.id === (typeof a === "string" ? a : a.id));
      if (typeof a === "string" ? !o : !a.id.startsWith(NEW_COMMAND) && !o)
        return { status: 400, error: `Command pattern ${typeof a === "string" ? a : a.id} is not in the plan.` };
      if (typeof a !== "string") allowPicks.push({ pattern: a.pattern, reason: a.reason });
      else if (o && !o.saved) allowPicks.push({ pattern: o.pattern, reason: o.reason });
    }
    const allowAt = now();
    const merged = allowPicks.length ? mergeAllow(repo.allow, allowPicks, "plan", hostsOf(originsOf(settings.config())), allowAt) : null;
    if (merged && "error" in merged) return { status: 400, error: merged.error };
    const adds = merged !== null && merged.length > repo.allow.length;
    if (adds && repo.shellWarnedAt === null && !input.shellWarning) return { status: 400, error: SHELL_WARNING_FIRST };
    if (repo.warnedAt === null && !input.warning) return { status: 409, error: "Accept the warning first", task: taskDto(db, t) };
    const prefix = input.prefix ?? (branchPrefixesOf(settings.config())[0] as string);
    let sub: { parts: PlannedPart[]; maxOpen: number } | null = null;
    if (subtasks) {
      const a = approveSubtasks({
        t,
        plan: docs.parsed.parts,
        sub: subPlanOf(docs),
        rows: subtaskRows(db, id),
        input: input.subtasks,
        prefix,
        specDir: repo.specDir,
      });
      if (typeof a === "string") return conflict(db, t, a);
      if ("bad" in a) return { status: 400, error: a.bad };
      sub = a;
    }
    // spec-pr-path.md section 2: an API call without review never builds a large plan without colleagues, and a medium plan goes with the
    // self review. Small drops planReview. A stack or a spec PR builds with the repository max_open.
    const review = size === "large" ? (input.review ?? "spec-pr") : size === "medium" ? (input.review ?? "self") : undefined;
    if (review === "spec-pr" && size !== "small") sub = { parts: specParts(t, docs.parsed.parts, prefix, size), maxOpen: repo.maxOpen };
    else if (review === "self" && size === "large") sub = { parts: stackParts(t, docs.parsed.parts, prefix), maxOpen: repo.maxOpen };
    // The app creates no branch for a tracked PR.
    const names = sub
      ? sub.parts.filter((p) => !p.pr).map((p) => p.branch)
      : [branchName(prefix, t.key, { kind: "small", title: t.title })];
    if (heads === null) return { t, names, again: subtasks ? foundNames(db, id, names) : sub || input.existing === "new" ? [] : names };
    // The rows of the sub-tasks have their own pick, and approveSubtasks took the suffix.
    const taken = firstBlock(names, heads, !subtasks && input.existing === "new");
    const found = !subtasks && !!taken && heads.some((h) => h.heads.includes(taken[0]));
    if (taken) return { ...conflict(db, t, blockedBranch(...taken, found)), field: "branch" } as TaskResult;
    const ruled = heads.find((h) => h.ruled)?.ruled;
    if (ruled) return { ...conflict(db, t, ruledBranch(...ruled)), field: "branch" } as TaskResult;
    const held = heads.find((h) => h.held)?.held;
    if (held) return { ...conflict(db, t, held), field: "branch" } as TaskResult;
    // task-commands.md R2: a picked proposal gets the first free ID cmd<n> of the task and of the defaults.
    const used = new Set([...repo.commands, ...picked.filter((c) => !c.id.startsWith(NEW_COMMAND))].map((c) => c.id));
    let n = 1;
    const stored = picked.map((c) => {
      if (!c.id.startsWith(NEW_COMMAND)) return c;
      while (used.has(`cmd${n}`)) n++;
      used.add(`cmd${n}`);
      return { ...c, id: `cmd${n}` };
    });
    // task-commands.md R1: the task keeps the ticked rows. The defaults gain each one whose ID, name, and argv no default has, up to the
    // cap, and lose or change none. An edited saved row keeps the ID of its default, so it stays in the task only.
    const defaults = [...repo.commands];
    for (const c of stored)
      if (
        defaults.length < MAX_TASK_COMMANDS &&
        !defaults.some((d) => d.id === c.id || d.name.trim() === c.name.trim() || JSON.stringify(d.argv) === JSON.stringify(c.argv))
      )
        defaults.push(c);
    try {
      db.transaction(() => {
        const at = now();
        db.query(Q.approve).run({
          project: t.project,
          repo: t.repo,
          commands: JSON.stringify(byKind(defaults)),
          warned: at,
          base: t.target_branch,
          now: at,
        });
        if (merged && adds) saveAllow(db, t.project, t.repo, merged, input.shellWarning ? at : null);
        for (const b of picks) {
          const r = rows.find((x) => x.id === b.taskRepo) as (typeof rows)[number];
          if (r.role !== "main") saveLastBase(db, r.project as string, r.repo as string, b.branch, at);
        }
        // spec.md section 6.16: the branch prefix and the existing-branch pick go with the approval. Section 6.20.8: maxOpen and
        // buildsAtOnce too.
        const builds = input.subtasks?.buildsAtOnce;
        const { planReview: _, autoOpen: __, ...kept } = settingsOf(t);
        const s: TaskSettings = {
          ...kept,
          branchPrefix: prefix,
          existing: input.existing ?? "continue",
          ...(grantOn(db) && { autoOpen: input.autoOpen === true }),
          ...(review && { planReview: review }),
          ...(sub && { maxOpen: sub.maxOpen }),
          ...(sub && builds !== undefined && { buildsAtOnce: builds }),
        };
        const v = patch(
          db,
          id,
          t.version,
          { ...resized(t, docs, size, true), settings_json: JSON.stringify(s), commands_json: JSON.stringify(stored) },
          at,
        );
        const r = advance(db, { task: id, version: v }, { type: "APPROVE" }, {}, at);
        if (r.status !== 200) throw new Refused(r.error);
        // task-builder-v2.md section 5.2: one checklist row per step outside Claude, in the transaction of the part rows.
        approveExternal(db, id, docs.parsed.external ?? [], at);
        if (sub) approveParts(db, { ...t, version: r.version }, sub.parts, at);
      })();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return conflict(db, t, e.message);
    }
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // POST /api/tasks/:id/plan while the task builds (spec.md section 6.20.14): the approval of the changed plan of "Add to plan". It adds
  // parts for the new keys only. Every part of the approved plan stays as it is, so a start for one of them is refused with 409. An
  // approval with no part ends the changed plan. The size, the commands, and the branch prefix stay those of the first approval.
  function approveAdded(db: Database, t: TaskRow, input: TaskPlanInput, heads: RepoHeads[] | null): TaskResult | Planned {
    const id = t.id;
    if (t.version !== input.version) return conflict(db, t, TASK_CHANGED);
    const docs = docsOf(t) as SubDocs | null;
    const adding = addingOf(docs);
    if (!docs || !adding) return conflict(db, t, "No changed plan waits for the approval.");
    const fixed = db.query(Q.parts).all({ id }) as PartRow[];
    const names = partNames(t.key, fixed);
    for (const p of input.subtasks?.parts ?? []) {
      const old = fixed.find((x) => x.ord === p.n);
      if (old) return conflict(db, t, `${names.get(old.id)?.text ?? t.key} stays as it is. The changed plan only adds new sub-tasks.`);
    }
    const s = settingsOf(t);
    const live = fixed.filter((x) => x.state !== "abandoned");
    const a = approveSubtasks({
      t,
      plan: adding.parts,
      sub: adding,
      rows: newSubtasks(db, id),
      input: input.subtasks ?? { parts: [], track: [], maxOpen: s.maxOpen ?? adding.maxOpen.value },
      prefix: s.branchPrefix ?? (branchPrefixesOf(settings.config())[0] as string),
      specDir: repoSettings(db, t.project, t.repo).specDir,
      outside: new Map(live.flatMap((x) => keysOf(x).map((k) => [k, x.branch] as const))),
    });
    if (typeof a === "string") return conflict(db, t, a);
    if ("bad" in a) return { status: 400, error: a.bad };
    const planned = a.parts.filter((p) => !p.pr).map((p) => p.branch);
    if (heads === null) return { t, names: planned, again: foundNames(db, t.id, planned) };
    const taken = firstBlock(planned, heads);
    // The changed plan keeps the branch type of the first approval, so the way out is on the server.
    if (taken) return conflict(db, t, blockedPush(...taken));
    const ruled = heads.find((h) => h.ruled)?.ruled;
    if (ruled) return conflict(db, t, ruledBranch(...ruled, "Change the rule on the server, then try again."));
    const held = heads.find((h) => h.held)?.held;
    if (held) return conflict(db, t, held);
    try {
      db.transaction(() => {
        const at = now();
        const { adding: _, ...rest } = docs;
        // The plan file of a part lists the steps of the whole task, so the IDs of the added steps go on after the earlier ones.
        const had = docs.parsed.external ?? [];
        const top = Math.max(0, ...had.map((e) => Number(e.id.slice(1)) || 0));
        const added = (adding.external ?? []).map((e, i) => ({ ...e, id: `E${top + i + 1}` }));
        const next: SubDocs = {
          ...rest,
          version: docs.version + 1,
          parsed: {
            ...docs.parsed,
            parts: [...docs.parsed.parts, ...adding.parts],
            map: [...docs.parsed.map, ...adding.map],
            contracts: [...(docs.parsed.contracts ?? []), ...(adding.contracts ?? [])],
            risks: [...(docs.parsed.risks ?? []), ...(adding.risks ?? [])],
            external: [...had, ...added],
          },
          ...(rest.subtasks && { subtasks: { ...rest.subtasks, starts: [...rest.subtasks.starts, ...adding.starts] } }),
        };
        const builds = input.subtasks?.buildsAtOnce;
        const settingsJson = JSON.stringify({
          ...s,
          maxOpen: a.maxOpen,
          ...(builds !== undefined && { buildsAtOnce: builds }),
          ...(input.autoOpen === false && { autoOpen: false }),
        });
        const v = patch(db, id, t.version, { docs_json: JSON.stringify(next), settings_json: settingsJson }, at);
        // task-builder-v2.md section 5.2: the new steps join the checklist. The rows of the first approval stay.
        addExternal(
          db,
          id,
          added.map((e) => ({ part: e.after, kind: e.kind, title: e.title, why: e.why, host: e.host, planTask: null })),
          at,
        );
        approveParts(db, { ...t, version: v }, a.parts, at, fixed);
        // spec.md section 6.20.7: implementing holds while a part waits for its build.
        const cur = taskRow(db, id) as TaskRow;
        if (cur.state === "ready" && a.parts.some((p) => !p.pr)) {
          const r = advance(db, { task: id, version: cur.version }, { type: "START_BUILDING" }, {}, at);
          if (r.status !== 200) throw new Refused(r.error);
        }
      })();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return conflict(db, t, e.message);
    }
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // POST /api/tasks/:id/plan-again (spec.md sections 6.12 and 6.20.4): the spec run writes the plan again. The text goes to
  // context/answers.md as one more answered question. The earlier answers stay.
  async function planAgain(db: Database, id: number, input: TaskPlanAgainInput): Promise<TaskResult> {
    if (input.add) return addToPlan(db, id, input);
    const l = loadPlan(db, id, input.version);
    if ("status" in l) return l;
    const busy = review.busy();
    if (busy) return busyResult(busy);
    try {
      db.transaction(() => {
        const at = now();
        const round = (db.query(Q.lastRound).get({ task: id }) as { round: number }).round + 1;
        db.query(Q.againQuestion).run({ task: id, round, answer: JSON.stringify({ choice: null, text: input.text }), now: at });
        const fields: Patch = { docs_json: null, estimate_json: null, size: null, size_by: null, base_commit: null, blocked_json: null };
        patch(db, id, l.t.version, fields, at);
        const r = review.taskRun(db, specRun(db, taskRow(db, id) as TaskRow));
        if (r.status !== 202) throw new Refused(r.conflict.error, r.conflict);
      })();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return e.running ? busyResult(e.running) : conflict(db, l.t, e.message);
    }
    changed(id);
    return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // spec.md section 6.20.14: the sub-tasks that are new in Jira after the approval, still listed, and in no part.
  function newSubtasks(db: Database, id: number): SubtaskRow[] {
    const taken = new Set((db.query(Q.parts).all({ id }) as PartRow[]).flatMap(keysOf));
    return subtaskRows(db, id).filter((r) => r.added_at !== null && r.removed_at === null && !taken.has(r.key));
  }

  // POST /api/tasks/:id/plan-again with add (spec.md section 6.20.14), "Add to plan": one read of each new sub-task, the download of its
  // ticked files (section 6.20.3), and a short plan run for the new keys only. The changed plan waits for the approval. Only reads go to
  // Jira. The run gets a fixed line, not the text of the click.
  async function addToPlan(db: Database, id: number, input: TaskPlanAgainInput): Promise<TaskResult> {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    const fresh = newSubtasks(db, id).filter((r) => r.category !== "done");
    if (!fresh.length) return conflict(db, t, "No sub-task is new in Jira.");
    if (t.version !== input.version) return conflict(db, t, TASK_CHANGED);
    if (t.state !== "implementing" && t.state !== "ready") return conflict(db, t, TASK_STATE_TEXT[t.state]);
    if (db.query(Q.busy).get({ id })) return conflict(db, t, "Claude is still working on this task. Wait for the step to end.");
    const busy = review.busy();
    if (busy) return busyResult(busy);
    const source = await jira();
    if ("status" in source) return source;
    const siblings = subtaskRows(db, id).map((r) => r.key);
    const read: { r: SubtaskRow; issue: IssueContext }[] = [];
    try {
      for (const r of fresh) {
        const issue = await source.fetchSubtask(t.key, siblings, r.key);
        if (!issue) return conflict(db, t, `${r.key} is no sub-task of ${t.key} now. Read Jira again.`);
        read.push({ r, issue });
      }
    } catch (e) {
      if (!(e instanceof ContextError)) throw e;
      log(`Jira fetch for a sub-task failed: ${e.message}`);
      return { status: 502, error: JIRA_FAILED[e.kind] };
    }
    // spec.md section 6.17: no form gave a pick for a new sub-task, so the setting askAttachments decides, as at the create click.
    const askOff = settings.config()?.askAttachments === false;
    const files: (AttachmentMeta & { issue?: string })[] = [];
    for (const { r, issue } of askOff ? read : [])
      for (const a of issue.attachments ?? [])
        if (!listedOnly(a) && !taskFileDto(db, id, a.id) && !files.some((x) => x.id === a.id)) files.push({ ...a, issue: r.key });
    const problem = pickProblem(files, usedBytes(db, id));
    if (problem) return problem;
    let fetched: Fetched[] = [];
    if (files.length) {
      const got = await download(db, files);
      if ("status" in got) return got;
      fetched = got.fetched;
    }
    try {
      db.transaction(() => {
        const at = now();
        const cur = taskRow(db, id);
        if (cur?.version !== t.version) throw new Refused(TASK_CHANGED);
        for (const { r, issue } of read)
          db.query(Q.subtaskRead).run({
            task: id,
            key: r.key,
            summary: issue.summary,
            status: issue.status ?? r.status,
            category: r.category,
            issue: JSON.stringify(issue),
            links: JSON.stringify(issue.links ?? []),
            at,
          });
        saveFetched(db, id, fetched);
        patch(db, id, cur.version, {}, at);
        const keys = read.map((x) => x.r.key);
        const s = review.taskRun(db, specRun(db, taskRow(db, id) as TaskRow, keys));
        if (s.status !== 202) throw new Refused(s.conflict.error, s.conflict);
      })();
    } catch (e) {
      dropFetched(review.dataDir, fetched);
      if (!(e instanceof Refused)) throw e;
      return e.running ? busyResult(e.running) : conflict(db, t, e.message);
    }
    changed(id);
    return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // GET /api/tasks/:id/branch (spec.md section 6.16.4): the planned name, where it exists on the server, the open PR from it to the
  // base, and the first free suffix, over every repository that gets the task branch. A small or medium task names its one branch. A
  // large one names its spec branch.
  async function branch(db: Database, id: number, input: { prefix?: string; base?: string }): Promise<BranchCheckDto | TaskResult> {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    const prefix = input.prefix ?? settingsOf(t).branchPrefix ?? (branchPrefixesOf(settings.config())[0] as string);
    const one = (t.size ?? docsOf(t)?.parsed.proposed ?? "small") !== "large";
    const name = branchName(prefix, t.key, one ? { kind: "small", title: t.title } : { kind: "spec" });
    // The query comes before the remote read: a shutdown can close db while the read runs.
    const pr = db.query(Q.openPr).get({ project: t.project, repo: t.repo, branch: name, base: input.base ?? t.target_branch }) as {
      id: number;
    } | null;
    const rows = editRows(taskRepos(db, t));
    const [read, rules] = await Promise.all([
      Promise.all(rows.map((r) => branchesOf(r, name).catch((e: Error) => e))),
      Promise.all(rows.map((r) => ruledOf(r, [name]))),
    ]);
    const ruled = rules.find((x) => x)?.[1];
    const exists: BranchCheckDto["exists"] = [];
    const heads: RepoHeads[] = [];
    let failed: { r: TaskRepoRow; e: Error } | null = null;
    for (const [k, r] of rows.entries()) {
      const got = read[k] as Map<string, string> | Error;
      if (got instanceof Error) {
        failed ??= { r, e: got };
        continue;
      }
      const head = got.get(name);
      if (head) exists.push({ taskRepo: r.role === "main" ? null : r.id, project: r.project as string, repo: r.repo as string, head });
      heads.push({ repo: otherRepo(r), heads: [...got.keys()] });
    }
    const block = firstBlock([name], heads);
    // The answer of another repository shows also when one repository does not answer. The main row comes first.
    if (failed && (failed.r.role === "main" || (!block && !exists.length && !ruled))) {
      const { r, e } = failed;
      if (e instanceof NoCloneLink) return { status: 409, error: e.message };
      return { status: 502, error: `Cannot read the branches of ${r.project}/${r.repo}. ${noUrl(e.message)}` };
    }
    return {
      name,
      exists,
      openPr: pr?.id ?? null,
      nextFree: firstFree(name, new Set(heads.flatMap((h) => h.heads)), 2),
      blockedBy: block?.[1] ?? null,
      blockedRepo: block?.[2] ?? null,
      ...(ruled && { ruled }),
    };
  }

  // PUT /api/tasks/:id/base (spec.md section 6.16.3). Before the plan: the base changes. With a plan: the plan goes, and the spec run
  // writes it again on the new base head. The answers stay. taskRepo: a repository of the task with access edit other than the main
  // one; its pick goes to task_repo.base_branch.
  async function base(db: Database, id: number, input: { version: number; taskRepo?: number; branch: string }): Promise<TaskResult> {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.version !== input.version) return conflict(db, t, TASK_CHANGED);
    if (t.state !== "interview" && t.state !== "spec_draft") return conflict(db, t, "The base branch changes only before the build.");
    const waits = checkConflict(db, id, input.version);
    if (waits) return waits;
    if (db.query(Q.busy).get({ id })) return conflict(db, t, "Claude is still working on this task. Wait for the step to end.");
    const rows = taskRepos(db, t);
    const own = input.taskRepo === undefined || rows.find((r) => r.id === input.taskRepo)?.role === "main";
    const row = own ? null : rows.find((r) => r.id === input.taskRepo);
    if (row === undefined) return { status: 404, error: "Repository not found." };
    if (row && (row.access !== "edit" || !row.project || !row.repo))
      return conflict(db, t, `The task cannot change ${row.project && row.repo ? `${row.project}/${row.repo}` : row.path}.`);
    const project = row?.project ?? t.project;
    const repo = row?.repo ?? t.repo;
    if (input.branch === (row ? row.base_branch : t.target_branch)) return { status: 200, task: taskDto(db, t) };
    let found: boolean;
    try {
      found = (await remoteBranches(review.dataDir, await review.taskRemote(project, repo), input.branch)).has(input.branch);
    } catch (e) {
      if (e instanceof NoCloneLink) return { status: 409, error: e.message };
      return { status: 502, error: `Cannot read the branches of ${project}/${repo}. ${noUrl((e as Error).message)}` };
    }
    if (!found) return conflict(db, t, `${input.branch} does not exist in ${project}/${repo}.`);
    const rerun = t.state === "spec_draft";
    const busy = rerun ? review.busy() : null;
    if (busy) return busyResult(busy);
    try {
      db.transaction(() => {
        const cur = taskRow(db, id);
        if (!cur || cur.version !== input.version) throw new Refused(TASK_CHANGED);
        if (row) db.query(Q.repoBase).run({ id: row.id, base: input.branch });
        else saveMainRepo(db, cur, input.branch, null, now());
        if (!rerun) return patch(db, id, cur.version, row ? {} : { target_branch: input.branch }, now());
        const fields: Patch = {
          ...(!row && { target_branch: input.branch }),
          docs_json: null,
          estimate_json: null,
          size: null,
          size_by: null,
        };
        patch(db, id, cur.version, { ...fields, base_commit: null, blocked_json: null }, now());
        const r = review.taskRun(db, specRun(db, taskRow(db, id) as TaskRow));
        if (r.status !== 202) throw new Refused(r.conflict.error, r.conflict);
      })();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return e.running ? busyResult(e.running) : conflict(db, t, e.message);
    }
    changed(id);
    return { status: rerun ? 202 : 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // POST /api/tasks/:id/repos/:taskRepo (spec.md section 6.16.5, Proposals). Add takes the proposed repository into the task with its
  // preselected base branch, and the spec run writes the plan again with it. Skip keeps it out, and the next spec run lists it as
  // skipped.
  async function repoChoice(db: Database, id: number, taskRepo: number, input: { version: number; add: boolean }): Promise<TaskResult> {
    const l = loadPlan(db, id, input.version);
    if ("status" in l) return l;
    const row = db.query(Q.proposal).get({ id: taskRepo, task: id }) as {
      role: string;
      project: string | null;
      repo: string | null;
      proposal: string | null;
    } | null;
    if (!row) return { status: 404, error: "Repository not found." };
    if (row.role !== "added" || row.proposal !== "proposed" || !row.project || !row.repo)
      return conflict(db, l.t, "No proposal waits for this repository.");
    const { project, repo } = row;
    if (!input.add) {
      db.transaction(() => {
        db.query(Q.choose).run({ id: taskRepo, proposal: "skipped", access: "none", base: null });
        patch(db, id, l.t.version, {}, now());
      })();
      changed(id);
      return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
    }
    let base: string;
    try {
      base = await preselectBase({
        last: lastBaseOf(db, project, repo),
        provider: await settings.provider(),
        project,
        repo,
        remoteHead: async () => remoteHead(review.dataDir, await review.taskRemote(project, repo)),
      });
    } catch (e) {
      if (e instanceof NoCloneLink) return { status: 409, error: e.message };
      return { status: 502, error: `Cannot read the branches of ${project}/${repo}. ${noUrl((e as Error).message)}` };
    }
    const busy = review.busy();
    if (busy) return busyResult(busy);
    try {
      db.transaction(() => {
        const cur = taskRow(db, id);
        if (!cur || cur.version !== input.version || cur.state !== "spec_draft") throw new Refused(TASK_CHANGED);
        db.query(Q.choose).run({ id: taskRepo, proposal: "added", access: "edit", base });
        const fields: Patch = { docs_json: null, estimate_json: null, size: null, size_by: null, base_commit: null, blocked_json: null };
        patch(db, id, cur.version, fields, now());
        const r = review.taskRun(db, specRun(db, taskRow(db, id) as TaskRow));
        if (r.status !== 202) throw new Refused(r.conflict.error, r.conflict);
      })();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return e.running ? busyResult(e.running) : conflict(db, l.t, e.message);
    }
    changed(id);
    return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // POST /api/tasks/:id/resume of a task that stopped before its build (spec.md section 6.2): the state before the stop, then the run
  // that the stop ended. An interview with open questions waits for the answers again. loop.ts resumes a build.
  function resume(db: Database, id: number, input: { version: number }): TaskResult {
    const t = load(db, id, input.version, "stopped");
    if ("status" in t) return t;
    const from = t.stopped_from;
    const open = from === "interview" ? openQuestions(db, id) : [];
    const rerun = (from === "interview" && !open.length) || (from === "spec_draft" && docsOf(t) === null);
    const busy = rerun ? review.busy() : null;
    if (busy) return busyResult(busy);
    try {
      db.transaction(() => {
        const at = now();
        const r = advance(db, { task: id, version: t.version }, { type: "RESUME" }, {}, at);
        if (r.status !== 200) throw new Refused(r.error);
        const n = open.length;
        const step = (open[0] as (QuestionRow & { step: number | null }) | undefined)?.step ?? null;
        const text = `Claude has ${n} ${n === 1 ? "question" : "questions"} before it writes the plan.`;
        patch(db, id, r.version, { blocked_json: n ? blocked({ kind: "question", step, text }) : null }, at);
        if (!rerun) return;
        const cur = taskRow(db, id) as TaskRow;
        const s = review.taskRun(
          db,
          r.state === "interview" ? interviewRun(db, cur, (interviewOf(db, id)?.round ?? 0) + 1) : specRun(db, cur),
        );
        if (s.status !== 202) throw new Refused(s.conflict.error, s.conflict);
      })();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return e.running ? busyResult(e.running) : conflict(db, t, e.message);
    }
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // POST /api/tasks/:id/close (spec.md sections 6.12 and 6.41): a stopped, ready, or done task ends. Its branches and PRs stay as they
  // are. Only loop.ts endWork calls it, after the work of the task ended. spec.md section 6.35: a Close that Reopen can undo keeps the
  // reason of the task.
  function close(db: Database, id: number, input: TaskCloseInput): TaskResult {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.version !== input.version) return conflict(db, t, TASK_CHANGED);
    const error = db.transaction((): string | null => {
      const at = now();
      const r = advance(db, { task: id, version: t.version }, { type: "CLOSE" }, {}, at);
      if (r.status !== 200) return r.error;
      if (t.state === "done" && t.closed_from === null) patch(db, id, r.version, { blocked_json: null }, at);
      if (t.state !== "done") {
        grantOff(db, id, at);
        db.query("UPDATE task SET closed_as = $as WHERE id = $id").run({ id, as: input.as });
      }
      db.query("UPDATE task SET closed_at = COALESCE(closed_at, $now) WHERE id = $id").run({ id, now: at });
      return null;
    })();
    if (error) return conflict(db, t, error);
    // The runs beside the steps: a PR text, a second opinion, "Find the commands".
    review.cancelTask(db, id);
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // PUT /api/tasks/:id/note: the note of the next Claude steps. A running step keeps the note of its start, so no busy check applies.
  function note(db: Database, id: number, input: { version: number; note: string }): TaskResult {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.version !== input.version) return conflict(db, t, TASK_CHANGED);
    if (t.state === "done" || t.state === "failed") return conflict(db, t, "The task is closed. Reopen it to change the note.");
    const next = input.note || null;
    if (t.note === next) return { status: 200, task: taskDto(db, t) };
    patch(db, id, t.version, { note: next }, now());
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // spec.md section 6.38: no route turns the grant on again. The version moves only when the grant was on.
  function grantOff(db: Database, id: number, at: number) {
    const t = taskRow(db, id) as TaskRow;
    const s = settingsOf(t);
    if (s.autoOpen) setSettings(db, { task: id, version: t.version }, { ...s, autoOpen: false }, at, false);
  }

  // DELETE /api/tasks/:id/auto-open (spec.md section 6.38, AC-PRG20): "Stop opening PRs by itself". It works while Claude or a push works,
  // and the new version stops an opening that did not push yet.
  function endGrant(db: Database, id: number, input: { version: number }): TaskResult {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.version !== input.version) return conflict(db, t, TASK_CHANGED);
    if (!settingsOf(t).autoOpen) return { status: 200, task: taskDto(db, t) };
    grantOff(db, id, now());
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // spec.md AC-PRG320: a newer task that started on a branch of this one in a repository that both change. Its commits and its PR are on
  // that branch, so this task cannot take the branch back.
  function takenBranch(db: Database, t: TaskRow): { key: string; branch: string } | null {
    const mine = editRows(taskRepos(db, t));
    const newer = db.query(Q.sameBranch).all({ task: t.id }) as { id: number; branch: string }[];
    for (const n of newer) {
      const o = taskRow(db, n.id) as TaskRow;
      if (editRows(taskRepos(db, o)).some((a) => mine.some((b) => a.project === b.project && a.repo === b.repo)))
        return { key: o.key, branch: n.branch };
    }
    return null;
  }

  // POST /api/tasks/:id/reopen (spec.md section 6.35): Undo of Close, and "Reopen the task". The task goes back to the state before
  // Close with its reason, its held parts, and stopped_from. The route then syncs the part PRs, because the sync skips a done task.
  function reopen(db: Database, id: number, input: { version: number }): TaskResult {
    const t = load(db, id, input.version, "done");
    if ("status" in t) return t;
    if (t.closed_from === null) return conflict(db, t, REOPEN_MERGED);
    if (db.query(Q.open).get({ project: t.project, repo: t.repo, key: t.key })) return conflict(db, t, REOPEN_OTHER(t.key));
    const again = takenBranch(db, t);
    if (again) return conflict(db, t, REOPEN_AGAIN(again.key, again.branch));
    const error = db.transaction((): string | null => {
      const r = advance(db, { task: id, version: t.version }, { type: "REOPEN" }, {}, now());
      if (r.status !== 200) return r.error;
      db.query("UPDATE task SET closed_at = NULL, closed_as = NULL WHERE id = $id").run({ id });
      // A task that closed before migration 082 kept its grant.
      grantOff(db, id, now());
      return null;
    })();
    if (error) return conflict(db, t, error);
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // spec.md section 6.20.9: the time of the last status read of each task, a failed one too. The sync and the Task view share it.
  const statusReads = new WeakMap<Database, Map<number, number>>();

  // One GET of the parent gives the status of every sub-task. A failed read keeps the stored statuses. maxAge: the minimum time since the
  // last read. Returns true when a row changed. spec.md section 6.20.14: a key that Jira no longer lists gets removed_at. After the plan
  // approval, a key that is new in Jira gets a row with added_at while fewer than SUBTASKS_READ rows are listed. No part follows until
  // "Add to plan" and the approval of the changed plan.
  async function readStatuses(db: Database, id: number, maxAge: number): Promise<boolean> {
    const t = taskRow(db, id);
    if (t?.subtasks !== 1 || t.state === "done" || t.state === "failed") return false;
    const reads = statusReads.get(db) ?? new Map<number, number>();
    statusReads.set(db, reads);
    const last = reads.get(id);
    if (last !== undefined && now() - last < maxAge) return false;
    reads.set(id, now());
    const source = await jira();
    if ("status" in source) return false;
    let list: IssueSubtask[];
    try {
      list = await source.subtaskStatuses(t.key);
    } catch (e) {
      if (!(e instanceof ContextError)) throw e;
      log(`Jira status read for task ${id} failed: ${e.message}`);
      return false;
    }
    const at = now();
    return db.transaction(() => {
      const rows = new Map(subtaskRows(db, id).map((r) => [r.key, r]));
      let moved = false;
      for (const s of list) {
        const r = rows.get(s.key);
        if (!r) continue;
        moved ||= r.status !== s.status || r.category !== s.category;
        db.query(Q.subtaskStatus).run({ task: id, key: s.key, status: s.status, category: s.category, at });
      }
      return markKeys(db, id, list, at) || moved;
    })();
  }

  // spec.md section 6.20.14: the key changes of one parent read. The caller runs it in its transaction. Returns true when a row changed.
  function markKeys(db: Database, id: number, list: IssueSubtask[], at: number): boolean {
    const rows = new Map(subtaskRows(db, id).map((r) => [r.key, r]));
    const listed = new Set(list.map((s) => s.key));
    let moved = false;
    for (const r of rows.values()) {
      const gone = !listed.has(r.key);
      if (gone === (r.removed_at !== null)) continue;
      if (gone) db.query(Q.subtaskGone).run({ task: id, key: r.key, at });
      else db.query(Q.subtaskBack).run({ task: id, key: r.key });
      moved = true;
    }
    const t = taskRow(db, id);
    if (t && docsOf(t)?.approved) {
      let count = [...rows.values()].filter((r) => listed.has(r.key)).length;
      let ord = Math.max(0, ...[...rows.values()].map((r) => r.ord));
      for (const s of list) {
        if (rows.has(s.key) || count >= SUBTASKS_READ) continue;
        ord++;
        count++;
        db.query(Q.subtaskNew).run({ task: id, key: s.key, ord, summary: s.summary, status: s.status, category: s.category, at });
        moved = true;
      }
    }
    return moved;
  }

  // spec.md section 6.20.11: the status read of the sync, at most every JIRA_STATUS_AGE_MS per open task with sub-tasks. It never
  // writes to Jira. Returns the IDs of the tasks with a changed status.
  async function syncStatuses(db: Database): Promise<number[]> {
    const moved: number[] = [];
    for (const { id } of db.query(Q.subtaskTasks).all() as { id: number }[])
      if (await readStatuses(db, id, JIRA_STATUS_AGE_MS)) {
        moved.push(id);
        changed(id);
      }
    return moved;
  }

  // spec.md section 6.20.9: after the app opens a PR, the next sync cycle reads the statuses whatever the time of the last read.
  const statusDue = (db: Database, id: number) => void statusReads.get(db)?.delete(id);

  // POST /api/tasks/:id/jira-check (spec.md section 6.20.12): the status read of the Task view, at most once per JIRA_VIEW_AGE_MS.
  async function jiraCheck(db: Database, id: number): Promise<TaskResult> {
    if (!taskRow(db, id)) return { status: 404, error: "Task not found." };
    if (await readStatuses(db, id, JIRA_VIEW_AGE_MS)) changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // The stored issue of the task: the task_context row of its origin PR, else task.issue_json (taskIssue reads the same place). read: as in
  // storeContext.
  function saveIssue(db: Database, t: TaskRow, issue: IssueContext, at: number, read: boolean) {
    if (t.origin_pr !== null) storeContext(db, t.origin_pr, t.key, issue, at, read);
    else db.query(Q.setIssue).run({ id: t.id, issue: JSON.stringify(issue) });
  }

  // POST /api/tasks/:id/jira-read (spec.md section 6.20.12), "Read Jira again": the texts, links, and statuses of the parent and of its
  // sub-tasks. Only reads go to Jira.
  async function jiraRead(db: Database, id: number, input: { version: number }): Promise<TaskResult> {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.version !== input.version) return conflict(db, t, TASK_CHANGED);
    const r = await rereadTask(db, t);
    if (r) return r;
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // The reads and saves of "Read Jira again". Returns a failure, or null.
  async function rereadTask(db: Database, t: TaskRow): Promise<TaskResult | null> {
    const id = t.id;
    const got = await fetchIssue(t.key);
    if ("status" in got) return got;
    let subs: { sub: IssueSubtask; issue: IssueContext | null }[] = [];
    if (t.subtasks === 1) {
      // Only the keys with a row. A sub-task that moved to Done must not move the cut of subtasksKept to other keys.
      const kept = new Set(subtaskRows(db, id).map((r) => r.key));
      const r = await readSubtasks(
        t.key,
        (got.issue.subtasks ?? []).filter((s) => kept.has(s.key)),
      );
      if ("status" in r) return r;
      subs = r.subs;
    }
    const at = now();
    db.transaction(() => {
      const cur = taskRow(db, id);
      if (!cur) return;
      saveIssue(db, cur, got.issue, at, true);
      for (const { sub, issue } of subs)
        db.query(Q.subtaskRead).run({
          task: id,
          key: sub.key,
          summary: issue?.summary ?? sub.summary,
          status: issue?.status ?? sub.status,
          category: sub.category,
          issue: issue ? JSON.stringify(issue) : null,
          links: issue ? JSON.stringify(issue.links ?? []) : null,
          at,
        });
      if (cur.subtasks === 1) markKeys(db, id, got.issue.subtasks ?? [], at);
    })();
    if (t.subtasks === 1) statusReads.get(db)?.set(id, at);
    changed(id);
    return null;
  }

  // The key of a Jira route must be the parent or a sub-task of the task.
  function jiraKeyOf(db: Database, id: number, key: string): TaskRow | TaskResult {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (key !== t.key && !subtaskRows(db, id).some((r) => r.key === key))
      return { status: 404, error: `${key} is not ${t.key} or a sub-task of it.` };
    return t;
  }

  async function listTransitions(source: ContextSource, key: string): Promise<{ transitions: JiraTransition[] } | TaskResult> {
    try {
      return { transitions: await source.transitions(key) };
    } catch (e) {
      if (!(e instanceof ContextError)) throw e;
      log(`Jira transitions read failed: ${e.message}`);
      return { status: 502, error: JIRA_FAILED[e.kind] };
    }
  }

  // GET /api/tasks/:id/jira/:key/transitions (spec.md section 6.20.12): the "Move in Jira" click. A read only.
  async function jiraTransitions(db: Database, id: number, key: string): Promise<{ transitions: JiraTransition[] } | TaskResult> {
    const t = jiraKeyOf(db, id, key);
    if ("status" in t) return t;
    const source = await jira();
    return "status" in source ? source : listTransitions(source, key);
  }

  // POST /api/tasks/:id/jira/:key/transitions (spec.md section 6.20.9): the only Jira write, one POST after the user confirmed the dialog.
  // The list read before it gives the new status and refuses a move that Jira no longer offers. No retry: a second POST can move twice.
  async function jiraMove(
    db: Database,
    id: number,
    key: string,
    transition: string,
  ): Promise<{ to: string | null; task: TaskDto } | TaskResult> {
    const t = jiraKeyOf(db, id, key);
    if ("status" in t) return t;
    const source = await jira();
    if ("status" in source) return source;
    const list = await listTransitions(source, key);
    if ("status" in list) return list;
    const move = list.transitions.find((x) => x.id === transition);
    if (!move) return { status: 409, error: `Jira does not offer this move for ${key} now. Open the list again.` };
    try {
      await source.transition(key, transition);
    } catch (e) {
      if (e instanceof JiraRefusedError) return { status: 502, error: e.message };
      if (!(e instanceof ContextError)) throw e;
      log(`Jira move failed: ${e.message}`);
      return { status: 502, error: `${JIRA_FAILED[e.kind]} Check ${key} in Jira.` };
    }
    if (key === t.key) {
      const stored = taskIssue(db, t)?.issue;
      if (stored) saveIssue(db, t, { ...stored, status: move.to ?? stored.status }, now(), false);
    } else await readStatuses(db, id, 0);
    changed(id);
    return { to: move.to, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  // POST /api/tasks/:id/external/:item (task-builder-v2.md section 11.4): the user's done, waive, or reopen of a checklist row. The user
  // also ticks a row of the app: no column links a row to the click of its app action (TB-7W). A done or waived row runs the FINISHED
  // check: a ready task whose parts all merged or were dropped ends with ALL_MERGED, whose guard reads the open rows.
  function external(db: Database, id: number, item: number, input: TaskExternalInput): TaskResult {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.state === "done" || t.state === "failed") return conflict(db, t, TASK_STATE_TEXT[t.state]);
    const event = ({ done: "DONE", waive: "WAIVE", reopen: "REOPEN" } as const)[input.action];
    const r = db.transaction(() => {
      const a = advanceExternal(db, { task: id, version: input.version, item }, { type: event }, "user", now());
      if (a.status !== 200 || event === "REOPEN" || t.state !== "ready") return a;
      const states = (db.query(Q.parts).all({ id }) as PartRow[]).map((p) => p.state);
      if (states.length && states.every((s) => s === "merged" || s === "abandoned") && !opts.endsLater?.(db, id))
        advance(db, { task: id, version: a.version }, { type: "ALL_MERGED" }, {}, now());
      return a;
    })();
    if (r.status === 404) return { status: 404, error: r.error };
    if (r.status === 409) return conflict(db, taskRow(db, id) as TaskRow, r.error);
    changed(id);
    return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow) };
  }

  return {
    syncStatuses,
    statusDue,
    jiraCheck,
    jiraRead,
    jiraTransitions,
    jiraMove,
    create,
    issue,
    file,
    answers,
    size,
    docs,
    plan,
    planAgain,
    branch,
    base,
    repoChoice,
    resume,
    close,
    reopen,
    note,
    endGrant,
    external,
    writableList,
    get(db: Database, id: number): TaskDto | null {
      const t = taskRow(db, id);
      return t && taskDto(db, t);
    },
    list(db: Database, state: "open" | "all", me: string | null, on: (task: number) => boolean): TaskRowDto[] {
      return rowDtos(db, db.query(Q.list).all({ all: state === "all" ? 1 : 0 }) as TaskRow[], me, on);
    },
  };
}
