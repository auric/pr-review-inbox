// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Task view model (docs/plans/review-v2/spec.md sections 6.12 and 7): one status sentence that names who acts or what the app
// waits for, at most one primary action, and the More actions, per state. Pure: tests/web/tasks-model.test.ts has one test per row.
// runner: the short name of the CLI from meta, because UI code names no product (tests/ui/names.test.ts).
import { indentBlock, oneLine } from "../../shared/consult";
import {
  type AttachmentDto,
  type AttachmentMeta,
  type BranchCheckDto,
  type BranchSearchDto,
  type BuildDto,
  branchPrefix,
  fileOnly,
  listedKind,
  listedOnly,
  type PartCiDto,
  type PartCommentsDto,
  type PartHold,
  type PlanKept,
  type PointerLeave,
  RUN_TEXT_BYTES,
  type SubtaskDto,
  type TaskDto,
  type TaskPartDto,
  type TaskPointDto,
  type TaskPrDto,
  type TaskQuestionDto,
  type TaskRepoDto,
  type TaskRowDto,
  type TaskStepDto,
  type TheirCommitsDto,
} from "../../shared/dto";
import { marked } from "../../shared/mark";
import { plural } from "../../shared/outcome";
import { formatPrTitle } from "../../shared/pr-title";
import type { ReplyPayload } from "../../shared/review";
import {
  BUILT_PARTS,
  blockedBranch,
  branchName,
  CHECK_STOPS,
  type CiCause,
  type CiCaused,
  clickReason,
  type FoundItem,
  GRANT_BASE,
  GRANT_BASE_HERE,
  isVersionNote,
  LEFT_CHANGES,
  limitText,
  PART_STATE_TEXT,
  PATCH_LOST,
  type PlanProblem,
  type PlanSeverity,
  REASON_EXITS,
  REPAIR_MAX,
  REPAIR_REASONS,
  type RepoAccess,
  ruledBranch,
  SKIP_STOPS,
  START_MODES,
  type StartMode,
  type StepDetail,
  setupMissing,
  subtaskTally,
  TASK_DOCS,
  type TaskBlocked,
  type TaskDoc,
  type TaskEnd,
  type TaskSize,
} from "../../shared/task";
import {
  ahead,
  atWork,
  childPushes,
  commentSums,
  declinedOthers,
  endWord,
  failedPrs,
  hasPost,
  latePrs,
  mainPush,
  noChange,
  openGroups,
  openSubPrs,
  otherOpen,
  otherState,
  type PartFacts,
  partWait,
  partWaits,
  phaseRow,
  pointerRow,
  type RowPhase,
  rowPhase,
  sortRuns,
  takesChoice,
  theirBases,
  toPost,
  unsorted,
} from "../../shared/task-status";
import { namedBuilds } from "../pr/build";
import { attachmentRows, sizeText } from "../review/tasks";
import type { TaskAction } from "./data";

// The Spec tab (SpecDocs.tsx): the file name of each plan file, and the files that the task has.
export const DOC_FILE: Record<TaskDoc, string> = {
  plan: "plan.md",
  design: "design.md",
  spec: "spec.md",
  tasks: "tasks.md",
  brief: "brief.md",
  card: "card.md",
};

export const docList = (t: Pick<TaskDto, "docs">) => TASK_DOCS.filter((d) => typeof t.docs?.[d] === "string");

// part-session.md section 2.19: the card lives in the part folder, outside the repository. The other files live in the spec folder.
export const docPath = (specDir: string, d: TaskDoc) => (d === "card" ? DOC_FILE.card : `${specDir.replace(/\/+$/, "")}/${DOC_FILE[d]}`);
export const CARD_NOTE = "The task card. The app keeps it out of the repository and uses it as the PR description.";

// The Spec tab shows the tasks grammar (spec.md section 6.4) as lists. Markdown joins its plain lines into one paragraph, and a heading
// shows no task box. Only for the view: Copy and Edit use the file text, and the server parses that text.
export function docView(d: TaskDoc, text: string): string {
  const lines = text.split(/\r?\n/);
  const from = d === "design" || d === "spec" ? -1 : d === "tasks" ? 0 : lines.indexOf("## Tasks");
  if (from < 0) return text;
  const out = lines.slice(0, from + 1);
  let inTasks = false;
  for (const l of lines.slice(from + 1)) {
    const task = /^### \[( |x|-)\] (.+)$/.exec(l);
    if (task) {
      if (inTasks) while (out.at(-1) === "") out.pop();
      // The paragraph also keeps the tasks out of the list of tests above them.
      else out.push("", "Tasks:", "");
      inTasks = true;
      out.push(task[1] === "-" ? `- ${task[2]} (moved to the outside steps)` : `- [${task[1]}] ${task[2]}`);
      continue;
    }
    if (l.startsWith("## ")) inTasks = false;
    if (/^(Size|Estimate|Flags|Unknowns): /.test(l)) out.push(`- ${l}`);
    else if (inTasks && /^(Files|Run|Done when):/.test(l)) out.push(`  - ${l}`);
    // The two spaces at the line end are a line break inside the list item of the step.
    else if (l.startsWith("Why: ")) out.push(`${out.pop()}  `, `  ${l}`);
    else out.push(l);
  }
  return out.join("\n");
}

// "Copy all": each listed file under its name as a heading line, a blank line between the files.
export const allDocsText = (t: Pick<TaskDto, "docs">) =>
  docList(t)
    .map((d) => `# ${DOC_FILE[d]}\n\n${String(t.docs?.[d]).trimEnd()}\n`)
    .join("\n");

export type ActionKind =
  // The main button of the open questions. It submits the Questions form (Questions.tsx).
  | "send-answers"
  | "recommended"
  | "approve"
  | "edit-plan"
  | "change-size"
  | "stop"
  | "resume"
  | "see-why"
  | "change-limit"
  // task-stops.md section 2: the answer to a change of the plan. Each one sends at once.
  | "accept-change"
  | "reject-change"
  | "open-pr"
  | "show-diff"
  | "fix-points"
  | "go-pr"
  // task-stops.md section 2: "Go to <part>" shows the part of the action, which the user must act on first.
  | "go-part"
  // "Check again" after the user worked in the folder or on the branch: POST /tasks/:id/base-check.
  | "check-again"
  | "update"
  | "undo-update"
  // get-commits.md section 5: "Get their commits".
  | "get-commits"
  | "retry-prs"
  | "pointer"
  | "pick-base"
  // task-stops.md section 3.2: "Finish the task" and "Abandon the task".
  | "finish"
  | "abandon"
  // spec.md section 6.35: "Reopen the task" of an ended task.
  | "reopen"
  // spec.md section 6.7: "Run setup again" on the part that the view shows. ps5-plan.md D2: the resume option setup with the part.
  | "setup"
  // CHECK_STOPS: "Run the checks again", the resume option checks. No fix run starts.
  | "rerun"
  // spec.md section 6.7: "Change the time limit" of a setup command that reached its time limit.
  | "time-limit"
  // task-commands.md section 3.4: "Commands of this task" opens the command list of the task.
  | "task-commands"
  // spec.md section 6.21.4: "Continue" sends the choice for each command that the step asks to allow.
  | "allow"
  // fix-setup-checks.md section 7: "Continue" sends Approve or Discard for each command change.
  | "commands"
  // add-repo.md section 5.4: "Add the repository" submits the form REPO_ASK_FORM. "Go on without it" refuses the request.
  | "add-repo"
  | "refuse-repo"
  // spec.md section 6.20: the actions of a task with sub-tasks. Each one acts on the focused part.
  | "ask-again"
  | "start-now"
  | "drop"
  | "push"
  | "move"
  | "push-move"
  | "tell"
  | "tracker-move"
  | "tracker-read"
  // spec.md section 6.20.14: plan a sub-task that is new in the tracker.
  | "add-plan"
  // ps5-plan.md section 4.2: Hold, Continue with part, Skip, and Start again act on the part of the action.
  | "hold"
  | "continue-part"
  | "skip"
  | "restart"
  // ps5-plan.md section 4.3: resume option disarm.
  | "cancel-resume"
  // ps5-plan.md sections 3 and 4.5: the resume options without ("Go on without these fixes") and leave ("Leave it", ready only).
  | "without"
  | "leave"
  // fix-setup-checks.md section 5.3: the resume option repair (the repair button "Let <runner> find a fix") with the part of the reason.
  | "repair"
  // ps6-ps7-plan.md section 4, PS6-C: the PR comments of a task PR. sort-comments starts the reply run of the PR, send-comments sends the
  // Fix groups to the part session, push-post pushes and then posts the accepted replies, and post-replies posts them.
  | "sort-comments"
  | "send-comments"
  | "push-post"
  | "post-replies"
  // jenkins-logs.md section 5, JL-1: find-cause opens the paste dialog of a failed build. fix-build sends the fix of its finding at once.
  // go-build opens the build page in the browser.
  | "find-cause"
  | "fix-build"
  | "go-build";
// The ID of the form of a repository request.
export const REPO_ASK_FORM = "task-repo-ask";
// part: the task_part ID of an action that acts on one part. Absent: the part that the view shows. pr: the pull request that "Go to
// PR" opens, of a part with several PRs (PartCommentsDto.pr).
// red: the failed build that find-cause, fix-build, and go-build act on. find-cause without it lets the user pick one.
export type Action = { kind: ActionKind; label: string; part?: number; pr?: number; red?: RedBuild };

// The request of an action that sends at once. part: the part of the action. null: the action opens a form, a dialog, or a tab first,
// or it needs a part (TaskView.tsx run).
export function sendOf(kind: ActionKind, part: number | null): TaskAction | null {
  switch (kind) {
    case "stop":
    case "reopen":
    case "resume":
      return { kind };
    case "finish":
      return { kind: "close", as: "finished" };
    case "abandon":
      return { kind: "close", as: "abandoned" };
    case "without":
    case "leave":
      return { kind: "resume", option: kind };
    case "cancel-resume":
      return { kind: "resume", option: "disarm" };
    case "check-again":
      return { kind: "base-check" };
    // task-commands.md section 3.5: with a part, "Run the checks again" of a built part. The caller gives no part for a red check reason.
    case "rerun":
      return part === null ? { kind: "resume", option: "checks" } : { kind: "resume", option: "checks", part };
    case "continue-part":
      return part === null ? null : { kind: "resume", part };
    case "setup":
    case "repair":
      return part === null ? null : { kind: "resume", option: kind, part };
    case "hold":
    case "push":
      return part === null ? null : { kind, part };
    default:
      return null;
  }
}

// screen: the content under the header. questions: the Questions form. plan: the plan approval. change: the spec change review.
// build: the progress of the build. ready: the part that waits for its PR. pr: the open PR. end: done, failed, or closed.
export type Screen = "questions" | "plan" | "change" | "build" | "ready" | "pr" | "end";

export type TaskView = {
  status: string;
  // A second line: the elapsed time of a running step, or the reason of a stop.
  detail: string | null;
  // One line per repository whose base moved or whose PR has conflicts, when the update changes several (spec.md section 6.18.5).
  lines: string[];
  primary: Action | null;
  // A visible button beside the primary, such as "ask-again" of a plan that waits for the approval, "reject-change", or "drop".
  // "sort-comments": new comments beside sorted groups or accepted replies.
  second?: Action;
  more: Action[];
  screen: Screen;
  // The commits on the server that the task does not have.
  theirs?: PartCommits;
  // jenkins-logs.md section 2. shown: the failed build that the status, the primary, and More name. others: the rest, each with its row.
  red?: { shown: RedRow | null; others: RedRow[] };
  // The user must act. The Tasks row and the page title say so.
  needsYou: boolean;
  // A step runs now.
  running: boolean;
};

// spec.md section 6.1: the one-line meaning of each size. part-session.md section 3 item 9: the card and the brief.
export const SIZE_LINE: Record<TaskSize, string> = {
  small: "Small: one PR whose description is the task card.",
  medium: "Medium: one PR with a short brief and the code.",
  large: "Large: the code comes in small PRs, one after another.",
};

const STOP: Action = { kind: "stop", label: "Stop" };
const OPEN_PR = "Push and open the PR…";
const CLOSE: Action = { kind: "finish", label: "Finish the task" };
const ABANDON: Action = { kind: "abandon", label: "Abandon the task" };
const GO_PR: Action = { kind: "go-pr", label: "Go to the PR" };
const REOPEN: Action = { kind: "reopen", label: "Reopen the task" };
const CHECK_AGAIN: Action = { kind: "check-again", label: "Check again" };
// The main button of a hold with PartHold.record. withRecord compares this object, because "Check again" has other uses.
const RECORD: Action = { ...CHECK_AGAIN };
const RECOMMENDED: Action = { kind: "recommended", label: "Use the recommended answers" };
// task-stops.md section 2: these buttons send the form or the choice that stands in the card, so the form shows only beside them.
const CARD_FORMS: ReadonlySet<ActionKind> = new Set(["send-answers", "accept-change", "allow", "commands", "add-repo", "refuse-repo"]);
export const formInCard = (v: Pick<TaskView, "primary">) => v.primary !== null && CARD_FORMS.has(v.primary.kind);
// A merged task that waits for its checklist: the checklist stands in the card and has the only buttons of the stop.
export const checklistInCard = (v: Pick<TaskView, "screen" | "needsYou">) => v.screen === "end" && v.needsYou;
// The part states with a worktree (server tasks.ts HAS_WORKTREE).
const HAS_WORKTREE = new Set<TaskPartDto["state"]>(["implementing", "self_reviewed", "pr_open", "changes_requested", "approved"]);

// The part states with a finished build (server loop.ts BUILT_PARTS).
const BUILT = new Set<TaskPartDto["state"]>(["self_reviewed", "pr_open", "changes_requested", "approved"]);

// The More items of the task and of the shown part. Each one stands before Stop and Finish the task.
// task-commands.md section 3.4: "Commands of this task" while the task builds or is ready and nothing runs. loop.ts saveCommands
// refuses the other cases with 409.
// task-commands.md section 3.5: "Run the checks again" for a built part that is not the spec part, while no reason waits and the list
// of the task has a check command (canChecks). It stands before "Run setup again".
// spec.md section 6.7: "Run setup again" for a part with a worktree while nothing runs.
// spec.md section 6.25.5: a part with a waiting reason gets no "Run setup again". loop.ts setupAgainOf refuses a reason of the task,
// except a red setup of this part, and a check stop of this part whose check row has a command that setup can make and that was not
// found (setupMissing). That stop gets a detail line too.
// spec-pr-path.md section 3.4: the spec part runs no setup.
export function withSetup(
  t: Pick<TaskDto, "state" | "working" | "canSetup" | "canChecks" | "blocked" | "steps">,
  part: TaskPartDto | null,
  v: TaskView,
): TaskView {
  if (v.running || t.working || (t.state !== "implementing" && t.state !== "ready")) return v;
  const add: Action[] = [];
  const own = part && !part.adopted && !part.blocked && part.kind !== "spec" && !inLower(part) ? part : null;
  const reason = clickReason(t.blocked) ? null : t.blocked;
  if (t.canChecks && !reason && own && BUILT.has(own.state)) add.push({ kind: "rerun", label: "Run the checks again", part: own.id });
  let detail = v.detail;
  if (t.canSetup && own && HAS_WORKTREE.has(own.state)) {
    const b = BUILT.has(own.state) ? reason : t.blocked;
    const row = b ? t.steps.find((s) => s.id === b.step) : undefined;
    const mine = blockedPart(t) === own.id;
    const missing = b && mine && row?.kind === "check" && CHECK_STOP_KEYS.has(reasonKey(b)) ? setupMissing(row.detail.commands) : null;
    if (!b || (b.kind === "red" && mine && row?.item === "setup") || missing) add.push({ kind: "setup", label: "Run setup again" });
    if (missing) detail = [setupLine(missing), v.detail].filter(Boolean).join(" ");
  }
  add.push({ kind: "task-commands", label: "Commands of this task" });
  const at = v.more.findIndex((a) => a.kind === "stop" || a.kind === "finish");
  const more = [...v.more];
  more.splice(at < 0 ? more.length : at, 0, ...add);
  return { ...v, more, detail };
}
// The click that ends the hold comes out of More. Without that click on offer, "Check again" stays.
function withRecord(v: TaskView): TaskView {
  const go = v.primary === RECORD && (v.more.find((a) => a.kind === "rerun") ?? v.more.find((a) => a.kind === "setup"));
  return go ? { ...v, primary: go, more: v.more.filter((a) => a !== go) } : v;
}
// The detail line of a check stop whose command setup can make.
export const setupLine = (path: string) => `The check did not find ${path}. If setup makes this file, click “Run setup again”.`;

// The elapsed time of a step in plain words. The app has no estimate of the time left, so it says the time so far.
export function elapsed(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return "Started less than a minute ago.";
  return `Running for ${plural(min, "minute")}.`;
}

export const codeParts = (t: Pick<TaskDto, "parts">) => t.parts.filter((p) => p.kind !== "spec");
// The build of the newest code part with an open PR. The task view status and its build line use it.
export const prBuild = (t: Pick<TaskDto, "parts">): BuildDto | null => {
  const p = codeParts(t).at(-1);
  return p?.remotePr != null ? p.build : null;
};
// jenkins-logs.md sections 2 and 4: one failed build of an open PR of a part. build: as TaskCiInput. name: with several open PRs, the
// repository comes first; "" when the app holds no list of the builds. askable: the server takes a look or a fix now.
export type RedBuild = {
  pr: number;
  build: string | null;
  name: string;
  url: string | null;
  askable: boolean;
  ci: PartCiDto | undefined;
};
// text: the sentence of its state. acts: the main button first.
export type RedRow = RedBuild & { text: string; acts: Action[] };

type RedTask = Pick<TaskDto, "prs" | "project" | "repo" | "blocked">;
// count: also the failed builds that the stored list leaves out. prs: the open PRs of the part.
export function redBuilds(t: RedTask, part: TaskPartDto): { list: RedBuild[]; count: number; prs: number } {
  const main = part.remotePr !== null && !closed(part) ? [{ ...part, project: t.project, repo: t.repo }] : [];
  const prs = part.kind === "spec" ? [] : [...main, ...openSubPrs(partRows(t, part))];
  let count = 0;
  const list = prs.flatMap((r): RedBuild[] => {
    const { pr, build: b } = r;
    if (pr === null || b?.state !== "failed") return [];
    const ci = part.ci.filter((c) => c.pr === pr);
    const named = namedBuilds(b);
    count += Math.max(b.counts.failed, named.length);
    // Until the sync reads the new PR head, the build is of an older commit than the pushed one.
    const askable = !part.adopted && !inLower(part) && (!t.blocked || clickReason(t.blocked)) && r.head === r.pushed && r.pushed === b.head;
    const repo = prs.length > 1 ? `${prName(r)} ` : "";
    if (!named.length) {
      const last = ci[0]?.build;
      return [{ pr, build: null, name: `${repo}${last?.name ?? ""}`.trim(), url: last?.url ?? null, askable, ci: ci[0] }];
    }
    return named.map((s) => ({
      pr,
      build: s.key ?? s.name,
      name: repo + s.name,
      url: s.url,
      askable,
      ci: ci.find((c) => (c.build.key ? c.build.key === s.key : c.build.name === s.name)),
    }));
  });
  return { list, count, prs: prs.length };
}

// n: the failed builds that a list of failed builds leaves out.
export const unlistedText = (n: number) => `${plural(n, "more failed build")} ${n === 1 ? "is" : "are"} not listed.`;

export function redRow(b: RedBuild, part: number, R: string): RedRow {
  const { ci, name } = b;
  const said = (text: string) =>
    oneLine(text)
      .trim()
      .replace(/[^.?!]$/, "$&.");
  const find = (label: string): Action[] => (b.askable ? [{ kind: "find-cause", label, part, red: b }] : []);
  const fix = (label: string): Action[] => (b.askable ? [{ kind: "fix-build", label, part, red: b }] : []);
  // BuildStatus.url is http(s) only, else null.
  const go: Action[] = b.url ? [{ kind: "go-build", label: "Go to the build", red: b }] : [];
  const again = find("Look for the cause again");
  const row = (text: string, ...acts: Action[]): RedRow => ({ ...b, text, acts });
  switch (ci?.state) {
    case "change":
      return row(`${CAUSED_TEXT(ci.state, name, R)}: ${said(ci.why ?? "")}`, ...fix(`Let ${R} fix it`), ...go, ...again);
    case "other":
    case "unclear":
      return row(`${CAUSED_TEXT(ci.state, name, R)}: ${said(ci.why ?? "")}`, ...go, ...fix("Fix it anyway"), ...again);
    case "failed":
      return row(`${R} could not look for the cause of ${name}: ${said(ci.error ?? "The run failed.")}`, ...find("Try again"), ...go);
    case "no_change":
      return row(`${R} changed no file for ${name}${ci.summary ? `: ${said(ci.summary)}` : "."}`, ...go, ...again);
    case "looking":
      return row(`${R} looks for the cause of the red build ${name}.`, ...go);
    // No step of the part runs while this row shows, so the fix ended with no result.
    case "fixing":
      return row(`${R} did not finish the fix of ${name}. The cause: ${said(ci.why ?? "")}`, ...fix("Try the fix again"), ...go, ...again);
    case "fixed":
      return row(`${R} changed the code for ${name}. The build runs again after the push.`, ...go);
    default:
      return row(name ? `${name} failed.` : "A build failed.", ...find(`Let ${R} find the cause`), ...go);
  }
}
// Each loop question has its own round, and one answer submit takes every open loop question (spec.md section 6.25.4).
export const openQuestions = (t: Pick<TaskDto, "questions">, source: TaskQuestionDto["source"]): TaskQuestionDto[] => {
  const open = t.questions.filter((q) => q.source === source && q.answer === null);
  if (source === "loop") return open;
  const round = Math.max(0, ...open.map((q) => q.round));
  return open.filter((q) => q.round === round);
};
// The step that runs or waits for the run slot. A message that waits beside a run row is not it (shared/task-status.ts phaseRow).
export const runningStep = (t: Pick<TaskDto, "steps">): TaskStepDto | null => phaseRow(t.steps);
// The open step row of one part. Parts of a task with sub-tasks can build at the same time.
const partStep = (t: Pick<TaskDto, "steps">, part: number): TaskStepDto | null => phaseRow(t.steps, part);
// ps5-plan.md section 4.4: a push-back question can wait in ready too, so both states read the loop questions.
export const questionSource = (t: Pick<TaskDto, "state">): TaskQuestionDto["source"] =>
  t.state === "implementing" || t.state === "ready" ? "loop" : "interview";

// ps5-plan.md section 4.4: a push-back question (point set) has no recommended option, and its answer needs an option.
export const recommendedOf = (q: TaskQuestionDto) => (q.kind === "choice" && q.point === null ? q.recommended : null);

// The open questions as Markdown for another AI session (Copy as Markdown, Save .md). The AI wrote the question text, so each
// field stays on one line; the summary is an indented block. It marks the recommended option as the form does.
export function questionsMarkdown(
  t: Pick<TaskDto, "key" | "title">,
  questions: TaskQuestionDto[],
  o: { summary?: string | null; label?: (q: TaskQuestionDto) => string | null } = {},
): string {
  const out = [
    `# Open questions: ${oneLine(t.key)} ${oneLine(t.title)}`,
    "",
    "Answer each question below. For a question with options, pick one option by its number, or write your own answer. Give the reason for each answer. Name the files, lines, or facts that support it. If you cannot answer a question, say so and say what is missing.",
    "",
  ];
  if (o.summary?.trim()) out.push("## Summary of the task", "", indentBlock(o.summary.trim()), "");
  questions.forEach((q, i) => {
    const part = o.label?.(q);
    out.push(`## Question ${i + 1}: ${oneLine(q.text)}`, "");
    if (part) out.push(`Part: ${oneLine(part)}`, "");
    if (q.point) {
      if (q.point.check) out.push(`- Check: ${oneLine(q.point.check)}`);
      out.push(
        `- Reason: ${oneLine(q.point.reason)}`,
        `- Proof: ${q.point.cite ? `\`${oneLine(q.point.cite).replaceAll("`", "'")}\`` : "none"}`,
      );
      if (!q.point.citeFound) out.push("- The app did not find this place in the code or the plan.");
    } else out.push(`Why it matters: ${oneLine(q.why)}`);
    out.push("");
    if (q.kind === "choice") {
      const rec = recommendedOf(q);
      q.options.forEach((x, k) => {
        const detail = x.detail.trim() ? ` — ${oneLine(x.detail)}` : "";
        out.push(`${k + 1}. ${oneLine(x.label)}${detail}${rec === k ? " (recommended)" : ""}`);
      });
    } else out.push("This question needs a written answer.");
    out.push("");
  });
  return out.join("\n");
}

// The part that the build works on or that waits for its PR: the first code part that did not merge or drop out. Then the merged part with
// another repository that goes on (add-repo.md section 12.2).
export function currentPart(t: Pick<TaskDto, "parts" | "prs">): TaskPartDto | null {
  const parts = codeParts(t);
  return (
    parts.find((p) => p.state !== "merged" && p.state !== "abandoned" && p.state !== "declined") ??
    parts.findLast((p) => goesOn(t, p)) ??
    null
  );
}
const goesOn = (t: Pick<TaskDto, "prs">, p: TaskPartDto | null) => p?.state === "merged" && otherOpen(partRows(t, p));

// The words for the part of a step: "ABC-10 (plan)" for the spec part, "part 2" when the task has more than one code part, else null.
// part: a task_part ID.
function partText(t: Pick<TaskDto, "key" | "parts">, part: number | null): string | null {
  const p = t.parts.find((x) => x.id === part);
  if (p?.kind === "spec") return `${t.key} (plan)`;
  return p && codeParts(t).length > 1 ? `part ${p.ord}` : null;
}

// ---------- Hold, Start again, and the usage limit (ps5-plan.md sections 3, 4.2, and 4.3) ----------

// self-approved-plans.md section 5.1: the task builds its plan as several PRs on the part engine (server tasks.ts partsPlan).
// spec-pr-path.md section 4.1: a large plan with either plan review, and a medium plan for a spec PR.
export const partsPlan = (t: Pick<TaskDto, "subtasks" | "size" | "settings">) =>
  t.subtasks !== null ||
  (t.size === "large" && t.settings.planReview !== undefined) ||
  (t.size === "medium" && t.settings.planReview === "spec-pr");

// spec-pr-path.md section 2: the "Plan review" choice shows for a medium or large plan of a task without sub-tasks.
export const reviewChoice = (t: Pick<TaskDto, "subtasks">, size: TaskSize) => size !== "small" && t.subtasks === null;

// The header count of a parts plan (self-approved-plans.md section 5.1). null: one PR, so the header shows the size. A task with
// sub-tasks counts its code parts, one PR each, as the step strip and the part labels do (subtaskTally). Before the approval it has no
// parts, so it counts the sub-tasks, as the plan sentence does.
export function partsHeader(t: Pick<TaskDto, "subtasks" | "size" | "settings" | "parts">, tracker: string): string | null {
  if (t.subtasks !== null) {
    const n = subtaskTally(t.subtasks, t.parts);
    if (!n.build) return `Sub-tasks: ${t.subtasks.length}`;
    return `Sub-tasks: ${plural(n.build, "PR")}${n.tracker ? `, ${n.tracker} done in ${tracker}` : ""}`;
  }
  // A plan for a spec PR that waits in spec_draft (spec-pr-path.md section 4.8) has no parts yet, so it shows the size.
  const n = partsPlan(t) ? codeParts(t).length : 0;
  return n ? `Parts: ${n}${n > 1 ? ", one PR each" : ""}` : null;
}

// spec.md section 6.20.6: a part of a parts plan targets its own base, the branch of its lower part or the task base.
export const prTarget = (t: Pick<TaskDto, "subtasks" | "size" | "settings" | "targetBranch">, p: Pick<TaskPartDto, "baseBranch">) =>
  partsPlan(t) ? p.baseBranch : t.targetBranch;

// <ref> of a part: the part label in a parts plan, "part k" with several parts, else "your change".
export function partRef(
  t: Pick<TaskDto, "key" | "parts" | "subtasks" | "size" | "settings">,
  p: Pick<TaskPartDto, "id" | "ord" | "keys">,
): string {
  if (partsPlan(t)) return partLabel(t, p);
  return codeParts(t).length > 1 ? `part ${p.ord}` : "your change";
}
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

// The server restarts only an unpushed part in these part states, in a task that implements or stopped (loop.ts restart).
const RESTARTS = new Set<TaskPartDto["state"]>(["implementing", "self_reviewed"]);
export const unpushed = (t: Pick<TaskDto, "prs">, p: Pick<TaskPartDto, "id" | "pushed">) =>
  p.pushed === null && !t.prs.some((r) => r.part === p.id && r.pushed !== null);
const restartable = (t: TaskDto, p: TaskPartDto) =>
  (t.state === "implementing" || t.state === "stopped") && RESTARTS.has(p.state) && unpushed(t, p) && !p.lostPush;
// The REASON_EXITS keys whose More holds "Start this part again". A reason with no cause has no key there.
const AGAIN_ROUTE = "POST /tasks/:id/parts/:part/restart";
const AGAIN_KEYS = new Set(
  Object.entries(REASON_EXITS)
    .filter(([, e]) => e.other.some((x) => "route" in x && x.route === AGAIN_ROUTE))
    .map(([key]) => key),
);
const reasonKey = (b: Pick<TaskBlocked, "kind" | "cause">) => (b.cause ? `${b.kind}/${b.cause}` : b.kind);
// fix-setup-checks.md section 5.3: the repair rows of a part after its restart mark that count against REPAIR_MAX, as loop.ts counts
// them. A row that the loop wrote again for the same click, and a row that a stop cancelled before its run, do not count.
export function repairsOf(t: Pick<TaskDto, "steps">, part: number): number {
  const mark = Math.max(0, ...t.steps.filter((s) => s.part === part && s.kind === "commit" && s.item === "restart").map((s) => s.id));
  return t.steps.filter(
    (s) =>
      s.part === part &&
      s.id > mark &&
      s.kind === "fix" &&
      s.item === "repair" &&
      s.detail.repair?.again !== true &&
      !(s.state === "cancelled" && s.run === null),
  ).length;
}
const REPAIR_KEYS = new Set<string>(REPAIR_REASONS);
const CHECK_STOP_KEYS = new Set<string>(CHECK_STOPS);
const SKIP_STOP_KEYS = new Set<string>(SKIP_STOPS);
// The detail line of a reason at REPAIR_MAX.
export const REPAIR_CAP_LINE = "Change the commands in More, Commands of this task.";

// fix-setup-checks.md section 7: the old and the new argument list item by item, by their longest common list. change: an item that
// the new list drops (on the old line) or adds (on the new line).
export type ArgvItem = { text: string; change: boolean };
export function argvDiff(old: readonly string[], next: readonly string[]): { old: ArgvItem[]; next: ArgvItem[] } {
  const at = (i: number, j: number) => (lcs[i] as number[])[j] as number;
  const lcs = Array.from({ length: old.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--)
    for (let j = next.length - 1; j >= 0; j--)
      (lcs[i] as number[])[j] = old[i] === next[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const a: ArgvItem[] = [];
  const b: ArgvItem[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < next.length) {
    if (i < old.length && j < next.length && old[i] === next[j]) {
      a.push({ text: old[i++] as string, change: false });
      b.push({ text: next[j++] as string, change: false });
    } else if (j >= next.length || (i < old.length && at(i + 1, j) >= at(i, j + 1))) a.push({ text: old[i++] as string, change: true });
    else b.push({ text: next[j++] as string, change: true });
  }
  return { old: a, next: b };
}
const holdOf = (part: number | null): Action[] => (part === null ? [] : [{ kind: "hold", label: "Hold", part }]);
const againOf = (t: TaskDto, p: TaskPartDto): Action[] =>
  restartable(t, p) ? [{ kind: "restart", label: "Start this part again", part: p.id }] : [];

// The On hold row. A stopped task offers Finish the task, because the server refuses Stop there.
function heldView(t: TaskDto, p: TaskPartDto): TaskView {
  return {
    status: `${upper(partRef(t, p))} is on hold. Its work is kept.`,
    detail: null,
    lines: [],
    primary: { kind: "continue-part", label: "Continue", part: p.id },
    more: [
      ...(partsPlan(t) ? [{ kind: "skip" as const, label: "Skip this part", part: p.id }] : []),
      ...againOf(t, p),
      t.state === "stopped" ? CLOSE : STOP,
    ],
    screen: "build",
    needsYou: t.state === "stopped",
    running: false,
  };
}

// The reset time of a usage limit: the time only on the same day, else the date and the time.
export function resetText(ms: number, now: number): string {
  const d = new Date(ms);
  return d.toDateString() === new Date(now).toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

// The status of a usage reason, from resumeAt and armed only (ps5-plan.md D9).
export function usageStatus(b: Pick<TaskBlocked, "resumeAt" | "armed">, runner: string, now: number): string {
  const at = b.resumeAt;
  if (b.armed) return at !== undefined && now < at ? `${runner} resumes at ${resetText(at, now)}.` : `${runner} resumes now.`;
  return `Your ${runner} usage limit is reached.${at === undefined ? "" : ` It resets at ${resetText(at, now)}.`}`;
}

function usageView(b: TaskBlocked, runner: string, now: number): TaskView {
  const at = b.resumeAt;
  const primary: Action = { kind: "resume", label: at !== undefined && now < at ? `Resume at ${resetText(at, now)}` : "Resume" };
  return {
    status: usageStatus(b, runner, now),
    detail: null,
    lines: [],
    primary: b.armed ? null : primary,
    more: b.armed ? [{ kind: "cancel-resume", label: "Cancel the resume" }, STOP] : [STOP],
    screen: "build",
    needsYou: !b.armed,
    running: false,
  };
}

// The clock of the Task view runs while a step runs, and while a usage reason waits, so the label changes at the reset time.
export const ticks = (t: Pick<TaskDto, "steps" | "blocked" | "parts">) =>
  runningStep(t) !== null || [t.blocked, ...t.parts.map((p) => p.blocked)].some((b) => b?.kind === "usage");

// ---------- The Tell box and Update from the base branch (spec.md section 6.18) ----------

// spec.md section 6.18.3 (Q60): one base names itself; several give "2 base branches".
export function baseLabel(branches: string[]): string {
  const u = [...new Set(branches)];
  return u.length === 1 ? (u[0] as string) : `${u.length} base branches`;
}

// The repositories that the update would change: a base with new commits, a PR that the server reports with conflicts, or a base that
// "Pick a base branch" changed (spec.md section 6.16.7).
export const movedBases = (t: Pick<TaskDto, "bases">) => t.bases.filter((b) => b.newCommits > 0 || b.conflicted || b.changed);

const updateFrom = (t: Pick<TaskDto, "bases">): Action => ({
  kind: "update",
  label: `Update from ${baseLabel(movedBases(t).map((b) => b.branch))}`,
});
// spec.md section 6.16.7: the commits stand on the old base, so the PR waits for the update.
// library-again.md section 2: a squash or a rebase merge gives a new round the same mark, and no base branch changed.
function pickedText(t: Pick<TaskDto, "bases">, rows: readonly TaskPrDto[]): string | null {
  const picked = t.bases.filter((b) => b.changed);
  const next = rows.filter((r) => r.earlier && picked.some((b) => b.taskRepo === r.taskRepo));
  if (picked.length && next.length === picked.length)
    return `${mergedBefore(next)}Update from ${baseLabel(picked.map((b) => b.branch))} first. The new ${next.length === 1 ? "PR then has" : "PRs then have"} only the new commits.`;
  return picked.length ? `The base branch is now ${baseLabel(picked.map((b) => b.branch))}. Update the branch before the PR.` : null;
}

// "release/2.1 has 5 new commits": the news of the bases with new commits.
function baseNews(t: TaskDto): string {
  const moved = t.bases.filter((b) => b.newCommits > 0);
  const label = baseLabel(moved.map((b) => b.branch));
  if (moved.length === 1) return `${label} has ${plural(moved[0]?.newCommits ?? 0, "new commit")}`;
  return new Set(moved.map((b) => b.branch)).size === 1
    ? `${label} has new commits in ${moved.length} repositories`
    : "The base branches have new commits";
}

// spec.md section 6.18.5, Several repositories: "PROJ/lib from develop · 3 new commits", deepest first. One repository needs no line.
export function baseLines(t: Pick<TaskDto, "bases" | "repos">): string[] {
  const moved = movedBases(t);
  if (moved.length < 2) return [];
  const repo = (id: number) => t.repos.find((r) => r.id === id);
  return moved
    .toSorted((a, b) => (repo(b.taskRepo)?.depth ?? 0) - (repo(a.taskRepo)?.depth ?? 0))
    .map((b) => {
      const r = repo(b.taskRepo);
      const name = r?.project && r.repo ? `${r.project}/${r.repo}` : (r?.path ?? "the main repository");
      const news = [
        ...(b.changed ? ["new base"] : []),
        ...(b.newCommits > 0 ? [plural(b.newCommits, "new commit")] : []),
        ...(b.conflicted ? ["the PR has conflicts"] : []),
      ];
      return `${name} from ${b.branch} · ${news.join(", ")}`;
    });
}

// get-commits.md section 5: the commits per repository. name: null when the part changes one repository. text: null when the status says it.
export type PartCommits = {
  text: string | null;
  lists: { name: string | null; commits: TheirCommitsDto["newest"]; more: number }[];
};
const GET_COMMITS: Action = { kind: "get-commits", label: "Get their commits" };
// The server takes no commits for a merged part or a PR outside the app.
const allBases = (t: TaskDto, p: TaskPartDto) => (p.adopted || closed(p) || !BUILT.has(p.state) ? [] : partsPlan(t) ? p.bases : t.bases);
const partBases = (t: TaskDto, p: TaskPartDto) => theirBases(allBases(t, p));
// AC-PRG178: one rewritten branch refuses the button for every repository.
const rewroteText = (t: TaskDto, p: TaskPartDto) =>
  allBases(t, p)
    .flatMap((b) => b.rewrote ?? [])
    .join(" ");
function theirText(t: TaskDto, p: TaskPartDto): string {
  const rewrote = rewroteText(t, p);
  if (rewrote) return rewrote;
  const list = partBases(t, p);
  const branch = partRows(t, p).find((r) => r.taskRepo === list[0]?.taskRepo)?.branch ?? p.branch;
  const n = list.reduce((sum, b) => sum + b.theirs.count, 0);
  return `${branch} has ${plural(n, "commit")} on the server that this task does not have.`;
}
// The list of the commits, and the button in More when no wait gave it the main place. The server refuses the click while a reason waits.
function withTheirs(t: TaskDto, part: TaskPartDto | null, v: TaskView): TaskView {
  if (!part || inLower(part) || v.running || (t.blocked && !clickReason(t.blocked)) || part.blocked) return v;
  if (t.state !== "implementing" && t.state !== "ready") return v;
  const list = partBases(t, part);
  const text = theirText(t, part);
  const at = v.more.findIndex((a) => a.kind === "stop" || a.kind === "finish");
  const withGet = v.more.toSpliced(at < 0 ? v.more.length : at, 0, GET_COMMITS);
  if (rewroteText(t, part)) {
    // AC-PRG202: a spec part runs no checks that record the merge by hand, so its text names this button.
    const more = part.kind === "spec" ? withGet : v.more;
    return { ...v, more, ...(!v.status.includes(text) && { detail: [v.detail, text].filter(Boolean).join(" ") }) };
  }
  if (!list.length) return v;
  const named = list.length > 1 || partRows(t, part).length > 1;
  const lists = list.map((b) => {
    const r = t.repos.find((x) => x.id === b.taskRepo);
    return {
      name: named && r ? `${repoName(r)} · ${plural(b.theirs.count, "commit")}` : null,
      commits: b.theirs.newest,
      more: Math.max(0, b.theirs.count - b.theirs.newest.length),
    };
  });
  const more = v.primary?.kind === "get-commits" ? v.more : withGet;
  return { ...v, more, theirs: { text: v.status.includes(text) ? null : text, lists } };
}
// While the reason of a stopped "Get their commits" waits, the server takes the source of its row for each update of the task
// (loop.ts triedFrom). So no button "Update from <base>" may show then.
const getStopped = (t: Pick<TaskDto, "blocked"> & Partial<Pick<TaskDto, "steps">>) =>
  t.blocked?.kind === "update" && t.steps?.find((s) => s.id === t.blocked?.step)?.detail.updateFrom === "branch";

// A send of the Tell box (an instruct step) with the steps that it ran. The loop gives the checks, fixes, and commit of a send the item of
// its instruct step (I1, I2), and its own review the item "review" (loop.ts driveInstruct).
export type SendGroup = { send: TaskStepDto; steps: TaskStepDto[] };
export type LogRow = { step: TaskStepDto } | SendGroup;

// ps4-plan.md WP-7: a send that has not run yet. A message that waits beside a run row of its part, or a send that waits for the run slot.
export const unstarted = (s: Pick<TaskStepDto, "state" | "run">) => s.state === "waiting" && s.run === null;

// The rows of the Log tab, newest first: each send with its steps in one group (spec.md section 6.18.1, Step history). The steps of a send
// come from its run, so a send with no run owns no row: the rows after a waiting message belong to the run beside it.
export function logRows(steps: TaskStepDto[]): LogRow[] {
  const out: LogRow[] = [];
  let g: SendGroup | null = null;
  for (const s of steps.toReversed()) {
    if (s.kind === "instruct") {
      g = { send: s, steps: [] };
      out.push(g);
    } else if (g && g.send.run !== null && s.part === g.send.part && (s.item === g.send.item || s.item === "review")) g.steps.unshift(s);
    else {
      g = null;
      out.push({ step: s });
    }
  }
  return out.reverse();
}

// ps5-plan.md section 4.8: the runs of one session of a part, with the rows of that part between them. part: the task_part ID.
export type SessionGroup = { part: number; rows: LogRow[] };
export type SessionRow = LogRow | SessionGroup;
const rowSteps = (r: LogRow) => ("send" in r ? [r.send, ...r.steps] : [r.step]);

// A second pass over logRows for the Log tab only. activeSend and sendNote read the send groups of logRows. A run with a new session
// starts a group of its part. The session ID cannot group the runs, because each resume forks a new ID. A group sits at the place of
// its newest row.
export function sessionRows(rows: LogRow[]): SessionRow[] {
  const out: SessionRow[] = [];
  const open = new Map<number, SessionGroup>();
  for (const r of rows.toReversed()) {
    const part = rowSteps(r)[0]?.part ?? null;
    let g = part === null ? undefined : open.get(part);
    if (part !== null && rowSteps(r).some((s) => s.detail.session?.resumed === false)) {
      g = { part, rows: [] };
      open.set(part, g);
    }
    if (!g) {
      out.push(r);
      continue;
    }
    g.rows.unshift(r);
    const at = out.indexOf(g);
    if (at >= 0) out.splice(at, 1);
    out.push(g);
  }
  return out.reverse();
}

// "<runner> session of part 2", "<runner> session of ABC-10 (plan)", or "<runner> session" in a task with one code part.
export function sessionTitle(t: Pick<TaskDto, "key" | "parts">, g: SessionGroup, runner: string): string {
  const of = partText(t, g.part);
  return of ? `${runner} session of ${of}` : `${runner} session`;
}
export const sessionRuns = (g: SessionGroup) => g.rows.flatMap(rowSteps).filter((s) => s.detail.session !== null).length;
// The session line of a run in the Log tab, or null for a step without a session.
export function sessionNote(s: Pick<TaskStepDto, "detail">): string | null {
  const x = s.detail.session;
  if (!x) return null;
  if (x.resumed) return "Resumed";
  return x.why ? `New session: ${x.why}` : "New session";
}

// The send or the update that the loop works on now, else null.
export function activeSend(t: Pick<TaskDto, "steps" | "working">): TaskStepDto | null {
  const open = runningStep(t);
  if (!open && !t.working) return null;
  if (open?.kind === "update" || open?.kind === "resolve") return open;
  const update = t.steps.find((s) => s.kind === "update" && (s.state === "running" || s.state === "waiting"));
  if (update) return update;
  const first = logRows(t.steps)[0];
  if (!first || !("send" in first)) return null;
  return !open || first.send === open || first.steps.includes(open) ? first.send : null;
}

// spec.md section 6.18.1: a stopped or failed send gives its text back to the box. A later send of the part replaces it. part: the part of
// the box. A Stop ends the waiting message of each part (ps4-plan.md WP-7), so each box gets the text of its own part back.
// Only a message gives its text back: the text of a comment run is the app's own line (ps6-ps7-plan.md section 1 item 1).
export function stoppedSend(t: Pick<TaskDto, "steps">, part: number | null = null): { id: number; text: string } | null {
  const s = t.steps.find((x) => x.kind === "instruct" && (part === null || x.part === part));
  const i = s?.detail.instruct;
  return s && i && i.purpose === "message" && (i.result === "stopped" || i.result === "failed") ? { id: s.id, text: i.text } : null;
}

// The send is a comment run of a task PR (ps6-ps7-plan.md section 1 item 1).
export const isComments = (s: Pick<TaskStepDto, "detail">) => s.detail.instruct?.purpose === "comments";
// The send is a red-build run from a pasted log (ps6-ps7-plan.md section 5).
export const isCi = (s: Pick<TaskStepDto, "detail">) => s.detail.instruct?.purpose === "ci";
// The read-only run that looks for the cause of a red build (jenkins-logs.md section 4).
export const lookOf = (s: Pick<TaskStepDto, "kind" | "detail">) => (s.kind === "question" ? s.detail.look : null);
// The words of a finding, in front of its reason (jenkins-logs.md section 2).
export const CAUSED_TEXT = (caused: CiCaused, build: string, runner: string): string =>
  caused === "change"
    ? `This PR broke ${build}`
    : caused === "other"
      ? `Nothing to fix here. Something else broke ${build}`
      : `${runner} cannot tell what broke ${build}`;
// The words of the cause of a red build (shared/task.ts CI_CAUSES), in a run from before the finding came first.
export const CI_CAUSE_TEXT: Record<CiCause, string> = {
  code: "the code",
  test: "a test",
  infra: "outside the code",
  unknown: "unknown",
};

// "3 fixed, 1 not possible" of a comment run, or null before its verdicts. Only a run before 2026-12-22 has "pushed back".
export function verdictText(s: Pick<TaskStepDto, "detail">): string | null {
  const v = s.detail.instruct?.comments?.verdicts;
  if (!v?.length) return null;
  const words = { fixed: "fixed", cannot: "not possible", objection: "with a reason against the fix", pushback: "pushed back" };
  return (["fixed", "cannot", "objection", "pushback"] as const)
    .flatMap((k) => {
      const n = v.filter((x) => x.verdict === k).length;
      return n ? [`${n} ${words[k]}`] : [];
    })
    .join(", ");
}

// spec.md section 6.18.1: the sentence of a stop or a failure of the newest send of the part ("Stopped. Your instructions changed nothing.
// The text is back in the box."), while nothing newer ran.
function sendNote(t: TaskDto, part: number | null, runner: string): string | null {
  const first = logRows(t.steps.filter((s) => part === null || s.part === part))[0];
  if (!first || !("send" in first)) return null;
  const r = first.send.detail.instruct?.result;
  if (r !== "stopped" && r !== "failed") return null;
  // tasks.ts SEND_STOPPED says that the text is back in the box, which holds only for a message.
  if (r === "stopped" && isComments(first.send) && first.send.run === null) return `Stopped. The PR comments did not go to ${runner}.`;
  return first.send.detail.notes.at(-1) ?? null;
}

// spec.md section 6.18.2: the PR of a part merged or was declined while a follow-up waited for the user, and its folder holds changes.
const leftNote = (t: Pick<TaskDto, "state" | "steps" | "parts">) => {
  const ended = new Set(t.parts.filter((p) => p.state === "merged" || p.state === "declined").map((p) => p.id));
  const left = t.steps.some((s) => s.part !== null && ended.has(s.part) && s.detail.notes.includes(LEFT_CHANGES)) ? [LEFT_CHANGES] : [];
  return [...left, ...stuckNotes(t)].join(" ") || null;
};
// AC-PRG330: the app changes nothing in the folders of an ended task, so an update that it could not undo stays there.
const stuckNotes = (t: Pick<TaskDto, "state" | "steps" | "parts">) =>
  t.state !== "done" && t.state !== "failed"
    ? []
    : t.steps.flatMap((s) => {
        const u = s.kind === "update" ? s.detail.update : null;
        const folder = t.parts.find((p) => p.id === s.part)?.folders?.[0]?.path;
        if (u?.result !== "restart" || u.recovered || !folder) return [];
        return `The app did not undo ${s.item === "restart" ? "the new start of the part" : "the update"} that stopped before the task ended. The folder ${folder} is as it was then.`;
      });
// get-commits.md section 5: the name of the undo follows the newest update of the part.
const undoLabel = (t: Pick<TaskDto, "steps">, p: Pick<TaskPartDto, "id"> | null) =>
  t.steps.find((s) => s.kind === "update" && s.part === p?.id)?.detail.updateFrom ? "Leave their commits out" : "Undo the update";
const hasForm = (t: TaskDto) => {
  const kind = t.blocked?.kind;
  return kind === "repo" || kind === "allow" || kind === "spec_change" || (kind === "question" && openQuestions(t, "loop").length > 0);
};

// The Log tab result of a send (spec.md section 6.18.1, Step history).
export function sendResult(g: SendGroup, runner: string): string {
  const v = verdictText(g.send);
  const text = sendEnd(g, runner);
  return v ? `${text} Comments: ${v}.` : text;
}
function sendEnd(g: SendGroup, runner: string): string {
  const i = g.send.detail.instruct;
  switch (i?.result) {
    case "done": {
      const files = g.steps.find((s) => s.kind === "commit")?.detail.diffStat?.files ?? g.send.detail.diffStat?.files ?? 0;
      const checked = g.steps.some((s) => s.kind === "review" && s.state === "ok") ? ` Checked by ${runner}.` : "";
      const row = g.steps.find(isGate);
      const green = row && gateGreen(row) ? ` ${upper(greenText(rowSkips(row)))}.` : "";
      return `Done: ${plural(files, "file")} changed.${green}${checked}`;
    }
    case "no_change":
      return g.send.detail.summary ? `${runner} changed no file: ${g.send.detail.summary}` : `${runner} changed no file.`;
    case "stopped":
      return "Stopped";
    case "failed":
      return g.send.detail.notes.findLast((n) => n.startsWith("Failed: ")) ?? "Failed";
    default: {
      if (unstarted(g.send)) return STEP_TEXT.waiting;
      const open = [g.send, ...g.steps].some((s) => s.state === "running" || s.state === "waiting");
      return open ? STEP_TEXT.running : STEP_TEXT[stepLook(g.send)];
    }
  }
}

// spec.md section 6.18.1 and part-session.md section 2.9: the Tell box of a part with a worktree, also in its first build. none: no box.
// open: a send starts a run of the part. live: a send goes into the session run of the part now. queued: a send waits for the next run
// of the part. busy: the checks or another run work; the box keeps its text and waits. tasks.ts instructTarget and loop.ts instructRun
// have the same rules on the server. part: the focused part of a parts plan, which can be the spec part (spec-pr-path.md section 4.5).
export type TellBox = "none" | "open" | "live" | "queued" | "busy";
const BOX_REASONS = new Set<NonNullable<TaskDto["blocked"]>["kind"]>(["red", "size", "blocker", "denied_path", "update"]);
export function tellBox(t: TaskDto, part = currentPart(t)): TellBox {
  // spec.md section 6.25.5: no box while the reason of a part waits behind the first one.
  if ((t.state !== "implementing" && t.state !== "ready") || t.queued > 0) return "none";
  const b = t.blocked;
  if (b && !BOX_REASONS.has(b.kind) && !clickReason(b)) return "none";
  // A held part goes on by Continue only. The app never changes the branch of a tracked PR.
  if (!part || !HAS_WORKTREE.has(part.state) || part.blocked || part.adopted || inLower(part)) return "none";
  if (part.instructRun) return part.instructRun;
  return t.canInstruct ? "open" : "busy";
}

// A Tell box text that asks for a git update of the part branch: a verb, then at most 5 filler words, then the base branch or a branch
// word with a clause end after it. "merge sort", "the merge function", and "update main.ts" do not match.
const GIT_VERB = String.raw`\b(?:rebase|rebasing|merge|merging|pull|update|updating|sync|bring\s+in)`;
const GIT_FILL = String.raw`(?:\s+(?:the|a|this|that|it|my|our|your|branch|latest|newest|new|recent|current|last|changes|commits|code|up|in|into|on|onto|from|with|to|against|of|origin|remote|again|please|now|first))`;
const GIT_END = String.raw`(?=\s*(?:$|[,;:!?)]|\.(?!\w)|(?:branch|and|then|so|first|too|again|please|now|into|onto)\b|in\s*(?:$|[,;:!?]|\.(?!\w))))`;
const regexText = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function asksGitUpdate(text: string, base: string): boolean {
  const target = String.raw`\s+(?:origin\/|upstream\/)?(?:${regexText(base)}|base|target|main|master|develop|upstream)${GIT_END}`;
  return new RegExp(`(?:${GIT_VERB}${GIT_FILL}{0,5}|\\bconflicts?${GIT_FILL}{0,4})${target}`, "i").test(text);
}

// The note under the Tell box for a git update request. offer: the update can start (tasks.ts updateTarget and loop.ts update, in their
// order). current: the base has no new commits, so the box sends as usual. refused: the reason that the update cannot start now.
export type GitNote =
  | { kind: "offer"; base: string }
  | { kind: "current"; branch: string; base: string }
  | { kind: "refused"; text: string };
export function gitNote(
  t: Pick<TaskDto, "blocked"> & Partial<Pick<TaskDto, "steps">>,
  part: Pick<TaskPartDto, "branch" | "baseBranch" | "state" | "bases"> | null,
  box: TellBox,
  text: string,
  runner: string,
): GitNote | null {
  if (!part || box === "none" || !asksGitUpdate(text, part.baseBranch)) return null;
  const moved = movedBases(part);
  const base = moved.length ? baseLabel(moved.map((b) => b.branch)) : part.baseBranch;
  const no = (why: string): GitNote => ({
    kind: "refused",
    text: `${runner} does not run git. Update from ${base} cannot start now. ${why}`,
  });
  if (t.blocked && !clickReason(t.blocked) && (t.blocked.kind !== "update" || getStopped(t))) return no(t.blocked.text);
  if (box !== "open") return no(`${runner} or the checks are working.`);
  if (!BUILT_PARTS.has(part.state)) return no("This part is not built yet.");
  return moved.length ? { kind: "offer", base } : { kind: "current", branch: part.branch, base };
}

// The update, the resolve step, or the base of a running update step.
function updateSentence(t: TaskDto, s: TaskStepDto, runner: string): string {
  const getting = `Getting the new commits of ${t.parts.find((p) => p.id === s.part)?.branch ?? "the branch"}`;
  if (s.kind === "resolve") {
    const p = s.detail.resolve?.paths ?? [];
    const what = p.length > 1 ? `${p[0]} and ${plural(p.length - 1, "more file")}` : (p[0] ?? "the files");
    const text = `${runner} resolves the conflicts in ${what}.`;
    // The newest update of the part is the update of this run.
    return t.steps.find((x) => x.kind === "update" && x.part === s.part)?.detail.updateFrom ? `${getting}: ${text}` : text;
  }
  const repos = s.detail.update?.repos ?? [];
  if (s.detail.updateFrom) return `${getting}${repos.length ? ": merging" : ""}.`;
  const bases = repos.length ? repos.map((r) => r.base) : movedBases(t).map((b) => b.branch);
  const label = bases.length ? baseLabel(bases) : t.targetBranch;
  const what = partText(t, s.part) ?? "your change";
  const modes = new Set(repos.map((r) => r.mode));
  const how = modes.size === 2 ? ": rebasing and merging" : modes.has("merge") ? ": merging" : modes.has("rebase") ? ": rebasing" : "";
  return `Updating ${what} from ${label}${how}.`;
}

// ps5-plan.md section 3: what a working part does, by the stage of its open row. ref: "your change", "part 2", or the part label of a
// sub-task. Without ref, the short text of a sub-task row, with no try count. null: the stage has no text of its own. AC-B368: the done
// tasks of the part, and the try or round of a fix row (StepDetail.tries).
function workText(
  t: Pick<TaskDto, "docs" | "steps" | "parts" | "subtasks" | "size" | "settings">,
  s: TaskStepDto,
  runner: string,
  ref?: string,
): string | null {
  const of = ref ? ` of ${ref}` : "";
  const forRef = ref ? ` for ${ref}` : "";
  const tries = ref ? s.detail.tries : null;
  switch (rowPhase(s)) {
    case "building": {
      const tasks = plannedTasks(t, t.parts.find((p) => p.id === s.part) ?? null);
      const done = tasks.length ? `: ${tasks.filter((k) => k.done).length} of ${tasks.length} tasks done` : "";
      return `${runner} builds ${ref ?? "it"}${done}.`;
    }
    case "checking":
      // skip-check.md S7: the skip of the last red check marks its row with rerun until these checks end.
      if (t.steps.some((x) => x.part === s.part && x.kind === "check" && x.id < s.id && x.detail.rerun && x.detail.skips.length > 0))
        return "Running the checks once more.";
      return `The app runs the checks${of}.`;
    case "fixing":
      return `${runner} fixes the checks${of}${tries ? ` (try ${tries.n} of ${tries.of})` : ""}.`;
    case "critic":
    case "reviewing":
      if (s.testPass === "running") return `A second ${runner} run reads the changed tests${of}.`;
      return `A second ${runner} run reviews ${ref ?? "it"}.`;
    case "judging":
      return `${runner} works on the review points${of}${tries ? ` (round ${tries.n} of ${tries.of})` : ""}.`;
    case "following":
      if (s.kind === "question")
        return `${runner} looks for the cause of the red build${s.detail.look ? ` ${s.detail.look.build.name}` : ""}.`;
      if (s.kind === "instruct" && isCi(s)) return `${runner} fixes the build of part ${t.parts.find((p) => p.id === s.part)?.ord}.`;
      if (s.kind === "instruct")
        return isComments(s) ? `${runner} works on the PR comments${forRef}.` : `${runner} works on your instructions${forRef}.`;
      // fix-setup-checks.md section 5.2: the repair run changes no file.
      if (s.item === "repair") return `${runner} looks for why the commands${of} fail.`;
      return s.item === "points"
        ? `${runner} fixes the listed points${of}.`
        : `${runner} fixes the review points that you chose to fix${forRef}.`;
    case "setup":
      return `The app runs the setup commands${of}.`;
    case "baseline":
      return `The app runs the checks on the base${of}.`;
    default:
      return null;
  }
}
// ps5-plan.md section 3: the stages whose working row offers Hold. The server holds only an open implement or fix row.
const HOLD_AT = new Set<RowPhase | null>(["building", "fixing", "judging"]);
// The stages where the app works and the runner waits.
const APP_AT = new Set<RowPhase | null>(["checking", "setup", "baseline"]);

// ps5-plan.md section 4.1: the badge of a working part in the Plan tab.
export const STAGE_TEXT: Record<RowPhase, string> = {
  building: "Building",
  checking: "The checks run",
  fixing: "Fixing the checks",
  critic: "Quick review",
  reviewing: "Own review",
  judging: "Review points",
  following: "Your instructions",
  setup: "Setup",
  baseline: "Checks on the base",
  updating: "Update",
  resolving: "Conflicts",
};
// The stage badge of a part, or null when no row of the part is open or the badge would repeat the part state.
export function stageBadge(t: Pick<TaskDto, "steps">, p: Pick<TaskPartDto, "id" | "state">): string | null {
  const s = partStep(t, p.id);
  const stage = s && rowPhase(s);
  const text =
    s?.kind === "fix" && s.item === "repair"
      ? "Find a fix"
      : s?.kind === "question"
        ? "Cause of a red build"
        : stage
          ? STAGE_TEXT[stage]
          : null;
  return text === PART_STATE_TEXT[p.state] ? null : text;
}

// "### [ ] T1.1 Title" lines of the tasks grammar (spec.md section 6.4) in the plan files of the task.
const TASK_LINE = /^### \[( |x)\] (T\d+\.\d+) (.+)$/gm;

// The tasks of the Plan tab. part: the tasks of one part. A task is done when the plan file ticks it, when an ok row lists it in
// detail.ticked (ps5-plan.md D5), or when an ok commit row of an old task has it as its item. A restart mark (commit item "restart")
// resets its part, so the rows of that part before its newest mark do not count. With sub-tasks, task_part.ord is the plan part number
// (tasks.ts partDocsOf), so a part lists only the tasks T<ord>. of its plan part. Without sub-tasks, the part builds the whole plan. So
// do the spec part and the code part of a medium plan (tasks.ts sliced). An absent kind counts as a code part.
export function plannedTasks(
  t: Pick<TaskDto, "docs" | "steps" | "subtasks" | "size" | "settings"> & Partial<Pick<TaskDto, "external">>,
  part: (Pick<TaskPartDto, "id" | "ord"> & Partial<Pick<TaskPartDto, "kind">>) | null = null,
) {
  // docs/plans/task-builder-v2.md section 5.4: a task that the app moved to the checklist is no task of the runner.
  const moved = new Set((t.external ?? []).flatMap((x) => (x.planTask ? [x.planTask] : [])));
  // part-session.md section 2.19: the file with the task lines is the card, the brief, plan.md of before PS9, or tasks.md.
  const text = [t.docs?.card, t.docs?.brief, t.docs?.plan, t.docs?.tasks].filter(Boolean).join("\n");
  const mark = new Map<number | null, number>();
  for (const s of t.steps) if (s.kind === "commit" && s.item === "restart") mark.set(s.part, Math.max(mark.get(s.part) ?? 0, s.id));
  const done = new Set(
    t.steps
      .filter((s) => s.state === "ok" && s.item !== "restart" && s.id > (mark.get(s.part) ?? 0) && (!part || s.part === part.id))
      .flatMap((s) => [...s.detail.ticked, ...(s.kind === "commit" && s.item ? [s.item] : [])]),
  );
  const prefix = part && partsPlan(t) && part.kind !== "spec" && t.size !== "medium" ? `T${part.ord}.` : "";
  return [...text.matchAll(TASK_LINE)]
    .filter((m) => (m[2] as string).startsWith(prefix) && !moved.has(m[2] as string))
    .map((m) => ({ id: m[2] as string, title: (m[3] as string).trim(), done: m[1] === "x" || done.has(m[2] as string) }));
}

// part-session.md section 2.17: "Part 2 is ready: 5 tasks, 340 lines, checks green." A fact that the task does not know stays out. The
// checks gate leaves the newest check row of a ready part green; a repository without checks has no check row.
function readyText(t: TaskDto, p: TaskPartDto, who: string): string {
  const n = plannedTasks(t, p).length;
  const skips = partSkips(p);
  const row = gateRow(t, p.id);
  // skip-check.md C15: the skips of the part also count when their check row is older than the listed steps.
  const green = row ? gateGreen(row, p.skips ?? []) : skips.names.length > 0 && !t.steps.some((s) => s.part === p.id && isGate(s));
  const facts = [
    ...(n ? [plural(n, "task")] : []),
    ...(p.lines === null ? [] : [plural(p.lines, "line")]),
    ...(green ? [greenText(skips)] : []),
  ];
  return `${who} is ready${facts.length ? `: ${facts.join(", ")}` : ""}.`;
}

// ---------- "Skip for this part" of a red check (skip-check.md section 5) ----------

type StepCommand = StepDetail["commands"][number];
// names: the skipped checks. notRun: the tests and lints that a skipped build keeps from running.
type SkipNames = { names: string[]; notRun: string[] };
export const partSkips = (p: Pick<TaskPartDto, "skips">): SkipNames => ({
  names: (p.skips ?? []).map((s) => s.name),
  notRun: [...new Set((p.skips ?? []).flatMap((s) => s.notRun))],
});
const rowSkips = (s: Pick<TaskStepDto, "detail">): SkipNames => {
  const names = s.detail.commands.filter((c) => c.userSkip).map((c) => c.name);
  return { names, notRun: names.length ? s.detail.commands.filter((c) => c.skipped).map((c) => c.name) : [] };
};
const isGate = (s: Pick<TaskStepDto, "kind" | "item">) => s.kind === "check" && s.item !== "setup" && s.item !== "base";
// The newest checks of the part. The checks of an update have the item of its step, and "Undo the update" takes them back.
const gateRow = (t: Pick<TaskDto, "steps">, part: number) =>
  t.steps.find(
    (s) =>
      s.part === part &&
      isGate(s) &&
      !t.steps.some((u) => u.kind === "update" && u.part === part && u.item === s.item && u.detail.update?.undone),
  );
// skip-check.md C15: true when a text can call these checks green. Undo of a skip leaves its red command in an "ok" row. alive: the skips
// that count now. A changed command ends its skip and leaves the mark in the row.
const gateGreen = (s: Pick<TaskStepDto, "state" | "detail">, alive?: readonly { command: string }[]) =>
  s.state === "ok" &&
  s.detail.commands.every((c) => c.exit === 0 || c.skipped || (!!c.userSkip && (!alive || alive.some((x) => x.command === c.id))));
const greenText = (s: SkipNames) =>
  s.names.length
    ? `checks green except ${listText([...s.names.map((n) => `${n} (skipped)`), ...s.notRun.map((n) => `${n} (not run)`)])}`
    : "checks green";

// How a command ended, for its row in the Log tab and in the card.
export const commandEnd = (c: StepCommand): string =>
  c.notRun ??
  (c.timedOut && c.timeoutSec !== null ? `time limit ${limitText(c.timeoutSec)}` : c.exit === null ? "stopped" : `exit ${c.exit}`);

// act null: the server refuses the click now, so the row has no button.
export type CheckRow = { key: string; command: string; name: string; lines: string[]; act: "skip" | "undo" | null };
// red: the rows are the red checks of the stop that the card shows. Else they are the skips of the part. step: the step of the reason.
export type CheckList = { part: number; step: number | null; red: boolean; rows: CheckRow[] };

const sameArgv = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

// The server compares a red command with its run on the part base (StepCommand.base). An old row has no value, so it says nothing.
const BEFORE_PART: Record<NonNullable<StepCommand["base"]>, string> = {
  same: "It failed in the same way before this part.",
  other: "It also failed before this part, but with other errors.",
  red: "It also failed before this part.",
  passed: "It passed before this part, so the change can be the cause.",
  none: "The app has no result from before this part.",
};
const PASSED_BEFORE_UPDATE = "It passed before this part, so the change or the update of the branch can be the cause.";
const HOLDS = "so the skip holds only until the next change.";
const NO_COMPARE: Record<NonNullable<StepCommand["noCompare"]>, string> = {
  no_line: `The output has no error line, ${HOLDS}`,
  cut: `The app cannot compare its output, ${HOLDS}`,
};

// The check row of a reason. A reason of a fix run names the fix row, so the check row before it counts (server loop.ts checkOfReason).
function redCheckOf(t: Pick<TaskDto, "steps">, step: number | null): TaskStepDto | undefined {
  const s = t.steps.find((x) => x.id === step);
  if (s?.kind !== "fix" || s.item === null || s.item === "repair") return s?.kind === "check" ? s : undefined;
  return t.steps.find((x) => x.kind === "check" && x.part === s.part && x.item === s.item && x.id < s.id);
}

export function checkList(
  t: Pick<TaskDto, "state" | "working" | "blocked" | "steps" | "parts" | "commands">,
  part: TaskPartDto | null,
  v: Pick<TaskView, "running" | "needsYou" | "status">,
): CheckList | null {
  const b = t.blocked;
  const at = b && v.needsYou && v.status.endsWith(b.text) && SKIP_STOP_KEYS.has(reasonKey(b)) ? redCheckOf(t, b.step) : undefined;
  const p = at ? t.parts.find((x) => x.id === at.part) : part;
  if (!p || p.adopted || !HAS_WORKTREE.has(p.state)) return null;
  const free = !v.running && !t.working && !inLower(p) && (t.state === "implementing" || t.state === "ready");
  const skips = p.skips ?? [];
  const skipped = (s: NonNullable<TaskPartDto["skips"]>[number], c: StepCommand | undefined): CheckRow => ({
    key: s.command,
    command: s.command,
    name: s.name,
    lines: [
      "skipped for this part.",
      ...(s.notRun.length ? [`Did not run: ${listText(s.notRun)}.`] : []),
      ...(c?.noCompare || c?.unsure ? [NO_COMPARE[c.noCompare ?? "cut"]] : []),
    ],
    act: free ? "undo" : null,
  });
  if (!at) {
    const of = (id: string) => gateRow(t, p.id)?.detail.commands.find((c) => c.id === id && c.userSkip);
    return skips.length ? { part: p.id, step: null, red: false, rows: skips.map((s) => skipped(s, of(s.command))) } : null;
  }
  const list = at.detail.commands;
  // An update after the run on the part base also changed the files.
  const base = t.steps.find((s) => s.part === p.id && s.detail.baseline)?.id ?? 0;
  const updated = t.steps.some((s) => {
    const u = s.kind === "update" && s.part === p.id && s.id > base && s.id < at.id ? s.detail.update : null;
    return !u?.undone && (u?.result === "green" || u?.result === "red");
  });
  const rows = list
    .filter((c) => c.exit !== 0 && !c.skipped)
    .map((c, i): CheckRow => {
      const skip = c.userSkip && skips.find((s) => s.command === c.id);
      if (skip) return skipped(skip, c);
      const now = t.commands.find((x) => x.id === c.id);
      const same = !!now && sameArgv(now.argv, c.argv);
      const waits = now?.kind === "build" ? list.filter((x) => x.skipped).map((x) => x.name) : [];
      return {
        key: c.id ?? `${i}`,
        command: c.id ?? "",
        name: c.name,
        lines: [
          `${commandEnd(c)}.`,
          ...(c.before !== "other"
            ? []
            : [c.unsure ? "The app cannot compare it with the failure that you skipped." : "This is not the failure that you skipped."]),
          ...(c.base ? [c.base === "passed" && updated ? PASSED_BEFORE_UPDATE : BEFORE_PART[c.base]] : []),
          ...(waits.length ? [`After a red build, the app does not run ${listText(waits)}.`] : []),
          ...(c.timedOut && c.timeoutSec !== null ? [`The app still runs it each time, up to ${limitText(c.timeoutSec)}.`] : []),
          ...(same ? (c.noCompare ? [NO_COMPARE[c.noCompare]] : []) : ["The command changed after this failure. Run the checks again."]),
        ],
        act: free && same ? "skip" : null,
      };
    });
  return rows.length ? { part: p.id, step: b?.step ?? null, red: true, rows } : null;
}

// ps5-plan.md section 4.6: the Build box shows the notes of the newest commit of the part, such as the size note. The restart mark is no
// commit.
export const readyNotes = (t: Pick<TaskDto, "steps">, part: Pick<TaskPartDto, "id"> | null): string[] =>
  (part && t.steps.find((s) => s.part === part.id && s.kind === "commit" && s.state === "ok" && s.item !== "restart")?.detail.notes) || [];

// The stored commit note (src/server/tasks/implement.ts): "Commit <40 hex>", with " in PROJ/repo" for a submodule. null: another note.
export function commitNote(note: string): { hash: string; repo: string | null } | null {
  const m = /^Commit ([0-9a-f]{40})(?: in (.+))?$/.exec(note);
  return m && { hash: m[1] as string, repo: m[2] ?? null };
}

// ps5-plan.md D1: "Change the limit" shows while the part is over the line limit of the task (loop.ts budgetOf), and not after "Keep one
// PR" of an old size reason, because the size note then stays away (loop.ts sizeNote).
export function overLimit(t: Pick<TaskDto, "settings" | "plan">, part: Pick<TaskPartDto, "lines"> | null): boolean {
  const budget = t.settings.lineBudget ?? t.plan?.budget ?? null;
  return !t.settings.keepOnePr && budget !== null && part?.lines != null && part.lines > budget;
}

// ps5-plan.md section 4.7 (AC-B378): the line of a saved patch. PATCH_LOST marks a reset without a patch, so no text names it as a file. The notes of the step
// name the files that went to a folder.
// reason: the line under a denied_path reason, else the line of the Log tab. file: the patch path, shown as code between lead and tail.
export function patchText(patch: string, reason: boolean): { lead: string; file: string | null; tail: string } {
  const back = "The worktree went back to the last commit.";
  if (patch === PATCH_LOST)
    return reason
      ? { lead: `${back} No patch holds the changes. Continue starts a new run.`, file: null, tail: "" }
      : { lead: "No patch holds the changes of this step.", file: null, tail: "" };
  return reason
    ? { lead: `${back} The changes are saved in `, file: patch, tail: ". Continue starts a new run." }
    : { lead: "The changes of this step are saved in ", file: patch, tail: "." };
}

// One sentence for a running step: who works, and on what. name: the part label of a sub-task.
export function stepSentence(t: TaskDto, s: TaskStepDto, runner: string, name?: string): string {
  const ref = partText(t, s.part);
  const of = ref ? ` for ${ref}` : "";
  // ps5-plan.md D4 maps each commit to the checks, but the pointer commit runs outside the build.
  if (s.kind === "commit" && s.item === "pointer") return `Pointing ${t.project}/${t.repo} at the merged commit.`;
  const work = workText(t, s, runner, name ?? ref ?? "your change");
  if (work) return work;
  switch (s.kind) {
    case "update":
    case "resolve":
      return updateSentence(t, s, runner);
    case "interview":
      return `${runner} is reading the task and the code.`;
    case "spec":
      // spec.md section 6.22.9: the plan check run and its repair are spec steps with an item.
      if (s.item === "check") return checkingText(runner);
      if (s.item === "repair") return repairingText(t, runner);
      return `${runner} is writing the plan.`;
    case "replan":
      return `${runner} is writing the plan.`;
    // A step of the PR rows names its repository (pr.ts runRows). The one-PR route names the part branch.
    case "push":
      return s.item && t.prs.some((r) => prName(r) === s.item) ? `Pushing the branch to ${s.item}.` : "Pushing the branch.";
    case "pr":
      return s.item && t.prs.some((r) => prName(r) === s.item) ? `Opening the PR in ${s.item}.` : "Opening the PR.";
    default:
      return `The app works on the task${of}.`;
  }
}

// spec.md section 6.12, stopped: "Stopped at: part 2, task T2.3, running the tests."
const DOING: Partial<Record<TaskStepDto["kind"], string>> = {
  interview: "reading the task",
  spec: "writing the plan",
  replan: "writing the plan",
  tests: "writing the tests",
  implement: "writing the code",
  fix: "fixing the checks",
  check: "running the tests",
  review: "checking its own change",
  commit: "saving a commit",
  push: "pushing the branch",
  pr: "opening the PR",
  size: "the line limit",
  spec_change: "a change to the plan",
  question: "the cause of a red build",
  instruct: "your instructions",
  update: "the update from the base",
  resolve: "the conflicts of the update",
};
// spec.md section 6.22.9: the plan check and its repair are spec steps with an item.
// find-commands.md section 2.7: item commands is a "Find the commands" search.
const SPEC_ITEMS: Record<string, string> = {
  check: "checking the plan",
  repair: "writing the plan again",
  commands: "looking for the commands",
};
const doingOf = (s: TaskStepDto): string[] => {
  const d =
    (s.kind === "spec" && s.item ? SPEC_ITEMS[s.item] : undefined) ??
    (s.kind === "fix" && s.item === "repair"
      ? "looking for why a command fails"
      : s.detail.updateFrom
        ? "the new commits of the branch"
        : DOING[s.kind]);
  return d ? [d] : [];
};

export function stoppedAt(t: TaskDto): string {
  const s = t.steps[0];
  if (!s) return "Stopped.";
  const ref = partText(t, s.part);
  const where = [
    ...(ref ? [ref] : []),
    ...(s.item && /^T\d/.test(s.item) ? [`task ${s.item}`] : []),
    ...(isComments(s) ? ["the PR comments"] : isCi(s) ? ["the red build"] : doingOf(s)),
  ];
  return where.length ? `Stopped at: ${where.join(", ")}.` : "Stopped.";
}

// ---------- The plan check (spec.md section 6.22.9) ----------

const checkingText = (runner: string) => `${runner} is checking the plan against the code.`;
const repairingText = (t: TaskDto, runner: string) =>
  `${runner} is writing the plan again to fix ${plural(t.plan?.check?.sent.length ?? 0, "problem")} of the check.`;

// The status while the check or its repair waits or runs, else null.
export function checkWaitText(t: TaskDto, runner: string): string | null {
  const c = t.plan?.check;
  return c?.state === "pending" ? checkingText(runner) : c?.state === "repairing" ? repairingText(t, runner) : null;
}

export const SEVERITY_WORD: Record<PlanSeverity, string> = { blocker: "Blocker", major: "Major", minor: "Minor", info: "Note" };

// "1 major, 2 minor": the counts by severity, the most severe first.
export function severityCounts(list: readonly Pick<PlanProblem, "severity">[]): string {
  return (["blocker", "major", "minor"] as const)
    .map((v) => [v, list.filter((p) => p.severity === v).length] as const)
    .filter(([, n]) => n > 0)
    .map(([v, n]) => `${n} ${v}`)
    .join(", ");
}

const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const STILL = "You can still approve the plan.";

// The check line of the plan screen. tab: false drops the pointer to the Plan tab (the Plan tab itself).
export function checkLine(t: TaskDto, runner: string, tab = true): string | null {
  const c = t.plan?.check;
  if (!c) return null;
  const more = (s: string) => (tab ? ` ${s}` : "");
  switch (c.state) {
    case "clean":
      return `${runner} checked the plan against the code and found no problem.`;
    case "shown": {
      const n = c.problems.length;
      const found = n
        ? `The plan check found ${plural(n, "problem")}: ${severityCounts(c.problems)}.${more(n === 1 ? "The Plan tab lists it." : "The Plan tab lists them.")}`
        : "";
      // spec.md section 6.22.6: a failed repair keeps the first plan, with its reason.
      const why = c.text ? `${sentence(c.text)} ${STILL}` : "";
      return [found, why].filter(Boolean).join(" ") || `${runner} checked the plan against the code and found no problem.`;
    }
    case "repaired":
      return `${runner} wrote the plan again to fix ${plural(c.sent.length, "problem")} of the check.${more("The Plan tab shows the result.")}`;
    case "failed":
      return `The plan check failed: ${sentence(c.text || "The run failed.")} ${STILL}`;
    case "stopped":
      return `You stopped the plan check. ${STILL}`;
    default:
      return null;
  }
}

// spec.md section 6.22.9: the app checks other than the missing map lines, without info. Each missing map line has one major check.
export function otherChecksLine(t: TaskDto, tab = true): string | null {
  const p = t.plan;
  if (!p) return null;
  const n = Math.max(0, p.checks.filter((c) => c.severity !== "info").length - p.missing);
  if (!n) return null;
  return `The app found ${plural(n, "other problem")} in the plan.${tab ? (n === 1 ? " The Plan tab lists it." : " The Plan tab lists them.") : ""}`;
}

// The label of a plan part in a problem: the first sub-task key in sub-task mode, else "Part n".
export function problemPart(t: TaskDto, part: number | null): string | null {
  if (part === null) return null;
  const key = t.subtasks ? t.plan?.starts.find((x) => x.n === part)?.keys[0] : undefined;
  return key ?? `Part ${part}`;
}

// The answer of the repair run to one sent problem.
export function repairAnswer(t: TaskDto, id: string, runner: string): string {
  const r = t.plan?.check?.repairs.find((x) => x.id === id);
  if (!r) return `${runner} gave no answer for this problem.`;
  return `${runner}: ${r.fixed ? "fixed." : "not changed."}${r.note ? ` ${r.note}` : ""}`;
}

// spec.md section 6.12, spec_draft ready: "The plan is ready: medium, 1 code PR, about 300 changed lines."
export function planSentence(t: TaskDto): string {
  const size = t.size ?? t.plan?.proposed ?? "small";
  // spec.md section 6.16.8: each changed repository gets its own PR, and the build shows which ones change.
  const each = inTask(t).filter((r) => r.access === "edit").length > 1 ? " per changed repository" : "";
  const prs = size === "small" ? `1 PR${each}` : size === "medium" ? `1 code PR${each}` : plural(t.estimate?.parts ?? 2, "part");
  const lines = t.estimate ? `, about ${t.estimate.lines.toLocaleString("en-US")} changed lines` : "";
  return `The plan is ready: ${size}, ${prs}${lines}.`;
}

// "Anna Lee's review" or "the reviews of Anna Lee and Bo Chen".
function waitingFor(names: string[]): string {
  if (!names.length) return "the review of your PR";
  if (names.length === 1) return `${names[0]}'s review`;
  return `the reviews of ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

const stepFor = (t: TaskDto, id: number | null) => (id === null ? null : (t.steps.find((s) => s.id === id) ?? null));
// The setup command, or the check of red/check_time, that reached its time limit (spec.md section 6.7), or null.
export const timedOutCommand = (t: TaskDto) => {
  const s = t.blocked?.kind === "red" ? stepFor(t, t.blocked.step) : null;
  return ((s?.item === "setup" || t.blocked?.cause === "check_time") && s?.detail.commands.find((c) => c.timedOut)) || null;
};

// ---------- PR comments of a task PR (ps6-ps7-plan.md section 4, part-session.md section 2.14) ----------

// fix: the group goes to the part session. reply: its drafts post with the next confirm, and nothing goes to the session.
export type CommentChoice = "fix" | "reply";
// The choices by the key of the group. A key starts with the ID of its sort run, so no two PRs share one. sessionStorage keeps them for a
// reload (TaskView.tsx).
// null: the user took the choice back (verdict-talk.md section 4.2, the short way).
export type CommentPicks = Readonly<Record<string, CommentChoice | null>>;
type SortedGroup = PartCommentsDto["groups"][number];
export type CommentRow = SortedGroup["threads"][number];
// docs/plans/review-v2/task-comments.md section 3.1: the preset of a group. The first match counts, so one thread that needs the decision of
// the user makes the whole group wait (null), and one thread that asks for a change makes the group Fix. The user decides on a new message, a
// waiting revision, a thread that the run gave back, a text that they replaced, and a push-back that rests on the plan (verdict-talk.md
// section 3). A stopped or failed send keeps Fix, because the user sent the group as Fix. A reply with a quote that the app did not find,
// or without a text, has no preset. A reply without a proof field is older than the check.
export const onPlan = (x: CommentRow) => x.basis?.source === "plan" && (x.verdict === "invalid" || x.verdict === "scope");
export function groupChoice(g: SortedGroup): CommentChoice | null {
  const some = (f: (x: CommentRow) => boolean) => g.threads.some(f);
  if (some((x) => x.state !== "choose")) return null;
  if (some((x) => x.back === "stopped")) return "fix";
  if (some((x) => !!x.back || !!x.plan?.changedAt || x.verdict === "decision" || onPlan(x))) return null;
  if (some((x) => x.judgement === "valid" || x.judgement === "partly")) return "fix";
  return some((x) => x.proof === "missing" || x.basis?.found === false || !hasPost(x)) ? null : "reply";
}
// A revision waits for "Use revision" or "Keep mine", so the group is not sent and not posted.
const waits = (g: SortedGroup) => g.threads.some((x) => x.state === "decide");
export const choiceOf = (g: SortedGroup, picks: CommentPicks = {}) => {
  const pick = picks[g.key];
  return waits(g) ? null : pick === undefined ? groupChoice(g) : pick;
};
// task-comments.md section 3.7: the run found a reason against the fix of a thread. replies: each draft of the group argues against its
// comment too, so the user can take it as the answer.
export const objected = (g: SortedGroup) => g.threads.some((x) => x.back === "objection");
export const replies = (g: SortedGroup) =>
  g.threads.every((x) => x.draft.body.trim() !== "" && x.judgement !== "valid" && x.judgement !== "partly");
// The threads of the Fix groups of each PR, for POST /tasks/:id/parts/:part/comments.
export const fixThreads = (comments: readonly PartCommentsDto[], picks: CommentPicks = {}) =>
  comments.flatMap((c) => {
    const groups = openGroups(c).filter((g) => choiceOf(g, picks) === "fix");
    return groups.length ? [{ pr: c.pr, threads: groups.flatMap((g) => g.threads.map((x) => x.thread)) }] : [];
  });
// task-comments.md section 3.5: a reply that the post confirm lists, as the page shows it. A thread in Fix, at a comment run, or with a waiting
// revision never joins. The resolve tick alone answers no newer message.
export type ReplyPost = { of: PartCommentsDto; x: CommentRow };
export const replyPosts = (comments: readonly PartCommentsDto[], picks: CommentPicks = {}): ReplyPost[] =>
  comments.flatMap((of) =>
    of.groups.flatMap((g) => {
      const reply = g.threads.some(takesChoice) && choiceOf(g, picks) === "reply";
      return g.threads
        .filter((x) => toPost(x) || (reply && hasPost(x) && (x.state !== "again" || x.draft.body.trim() !== "")))
        .map((x) => ({ of, x }));
    }),
  );
// docs/plans/review-v2/verdict-talk.md section 4.3: the plan file of the branch, for the row of the comment and for the push confirm.
type PlanFile = NonNullable<NonNullable<CommentRow["change"]>["file"]>;
const KEPT: Record<PlanKept, string> = {
  "no-text": "Fix gives no new text for it",
  missing: "it does not hold this text word for word",
  many: "the plan holds this text more than once",
  code: "the text is in a code block",
  format: "the new text breaks the format of the file",
};
const keeps = (why: PlanKept) => `The plan file keeps the old text, because ${KEPT[why]}.`;
export function planFileText(f: PlanFile, back: boolean, runner: string): string {
  if (f.why) return keeps(f.why);
  if (f.path === null) return `Before ${runner} starts, the app also changes this text in the plan file.`;
  return `The app changed the plan file too.${back ? ` The change stays, also without this fix. To take it back, tell ${runner}.` : ""}`;
}
// "" or the sentences after the text of the confirm, each with a space before it.
export function planPush(comments: readonly PartCommentsDto[]): string {
  const files = comments.flatMap((c) => c.groups.flatMap((g) => g.threads.flatMap((x) => (x.change?.file?.push ? [x.change.file] : []))));
  const lines = files.map((f) => (f.why ? keeps(f.why) : `The push also changes ${f.path}, as you decided.`));
  return [...new Set(lines)].map((l) => ` ${l}`).join("");
}
export const replyPlace = ({ of, x }: ReplyPost, named: boolean) =>
  [...(named ? [commentPr(of)] : []), ...(x.comment ? [x.comment.author] : []), x.place].join(", ");
// The text as it posts (publish/plan.ts buildPlan). A failed post keeps its stored text. "": the post only resolves the thread.
export const replyText = ({ x }: ReplyPost, mark: boolean) =>
  x.post ? x.post.body : !x.draft.body.trim() ? "" : mark ? marked(x.draft.body) : x.draft.body;
export const resolves = ({ x }: ReplyPost) => (x.draft.payload as ReplyPayload).resolveTick === true;
// The commits of the part and its repositories. The confirm pushes only the commits that it showed.
export const partHeads = (t: Pick<TaskDto, "prs">, part: TaskPartDto) => [part.head, ...partRows(t, part).map((r) => r.head)].join();
// Why this reply cannot post any more, or null. now: the part from a new read. heads: the source heads that the PR may have. revision: the
// draft after its accept, null before it.
export function postStop(
  p: ReplyPost,
  now: TaskPartDto | undefined,
  heads: readonly (string | null)[],
  revision: number | null,
): string | null {
  const c = now?.comments?.find((x) => x.pr === p.of.pr);
  const x = c?.groups.flatMap((g) => g.threads).find((y) => y.thread === p.x.thread);
  if (!c || !x) return "The thread is resolved, answered, or gone.";
  if (!heads.includes(c.head)) return "The PR has new commits.";
  if (x.last !== p.x.last || x.comment?.text !== p.x.comment?.text) return "The comment changed.";
  if (atWork(x)) return "A run works on this comment now.";
  const same = x.draft.id === p.x.draft.id && x.post?.id === p.x.post?.id && x.draft.revision === (revision ?? p.x.draft.revision);
  const state = revision === null ? p.x.state : "ready";
  return same && x.state === state && x.draft.revised?.id === p.x.draft.revised?.id ? null : "The reply changed.";
}
export const commentPr = (c: Pick<PartCommentsDto, "project" | "repo" | "prId">) => `PR #${c.prId} of ${prName(c)}`;

// forge: the short name of the code host from meta, for the conflict row (spec.md section 6.18.5). newest: the task_pr ID whose merge
// commit the forge did not name, after the user saw that 409; the pointer button then points at the newest base commit.
// name: the focused part of a task with sub-tasks, such as "ABC-12 (2 of 4)" (spec.md section 6.20.13). The ready sentences use it.
// picks: the choices of the user in the sorted comment groups (CommentGroups.tsx). Absent: the defaults of groupChoice.
// part: the part of a narrow view (subtaskView) that codeParts leaves out, the spec part. Its PR reads no build (spec-pr-path.md Q7).
// others: the loop works on another part of the task.
export function taskView(
  t: TaskDto,
  o: {
    runner: string;
    forge: string;
    now: number;
    newest?: number | null;
    name?: string;
    picks?: CommentPicks;
    part?: TaskPartDto;
    others?: boolean;
    // "Skip this part", when the server takes it. t holds the shown part only.
    skip?: Action;
  },
): TaskView {
  const R = o.runner;
  const run = runningStep(t);
  const base = { detail: leftNote(t), lines: [], more: [], needsYou: false, running: false } satisfies Partial<TaskView>;
  const working = (status: string, more: Action[], screen: Screen = "build"): TaskView => ({
    ...base,
    status,
    detail: run ? elapsed(o.now - run.startedAt) : null,
    primary: null,
    more,
    screen,
    running: true,
  });
  const b = t.blocked;

  if (t.state === "failed") return { ...base, status: b ? `The task failed: ${b.text}` : "The task failed.", primary: null, screen: "end" };
  if (t.state === "done") {
    // spec.md section 6.35: only a task that the user ended before its merge opens again.
    if (t.closedAt !== null)
      return {
        ...base,
        status: `${endWord(t.closedAs)}. The branches and PRs stay as they are.`,
        primary: t.closedFrom === null ? null : REOPEN,
        screen: "end",
      };
    return {
      ...base,
      status: `Done. ${endText(t, codeParts(t))}`,
      primary: null,
      screen: "end",
    };
  }
  // ps4-plan.md section 2.6: held stays in the part row, never in t.blocked, and comes before a slot wait or an open row. With sub-tasks,
  // subtaskView shows the hold of the focused part only.
  const held = !partsPlan(t) ? codeParts(t).find((p) => p.blocked?.kind === "held") : undefined;
  if (held && (t.state === "implementing" || t.state === "stopped")) return heldView(t, held);
  if (t.state === "stopped") {
    // ps5-plan.md section 3: a stop of the build names the part of its newest row and keeps the work. A stop before the build keeps the
    // stoppedAt text.
    const build = t.stoppedFrom === "implementing" || t.stoppedFrom === "ready";
    const at = build ? (codeParts(t).find((p) => p.id === t.steps.find((s) => s.part !== null)?.part) ?? currentPart(t)) : null;
    const many = partsPlan(t) || codeParts(t).length > 1;
    return {
      ...base,
      status: !at ? stoppedAt(t) : many ? `Stopped at ${partRef(t, at)}. The work is kept.` : "Stopped. The work is kept.",
      detail: b?.text ?? null,
      primary: { kind: "resume", label: "Continue" },
      more: [...(at ? againOf(t, at) : []), CLOSE],
      screen: "build",
      needsYou: true,
    };
  }

  if (t.state === "interview") {
    const open = openQuestions(t, "interview");
    if (open.length && !run)
      return {
        ...base,
        status: `${R} has ${plural(open.length, "question")} before it writes the plan.`,
        primary: { kind: "send-answers", label: "Send answers" },
        more: [RECOMMENDED, STOP],
        screen: "questions",
        needsYou: true,
      };
    return working(`${R} is reading the task and the code.`, [STOP], "questions");
  }

  if (t.state === "spec_draft") {
    // spec.md section 6.22.9: while the check or its repair waits or runs, the plan has no primary.
    const checking = checkWaitText(t, R);
    if (checking) return working(checking, [STOP], "plan");
    if (run) return working(stepSentence(t, run, R), [STOP], "plan");
    if (!t.plan) return working(`${R} is writing the plan.`, [STOP], "plan");
    // spec-pr-path.md section 4.8: an old plan that waits for a spec PR takes a second approval, which writes its parts.
    return {
      ...base,
      status: planSentence(t),
      primary: { kind: "approve", label: "Approve the plan" },
      // The server takes it exactly in this state (tasks.ts planAgain), for each size.
      second: { kind: "ask-again", label: `Ask ${R} again` },
      // spec.md section 6.1: a minimum of large leaves one size, and a task with sub-tasks shows no size.
      more: [
        { kind: "edit-plan", label: "Edit" },
        ...(t.plan.minimum !== "large" && t.subtasks === null && !t.plan.adding
          ? [{ kind: "change-size" as const, label: "Change size" }]
          : []),
        STOP,
      ],
      screen: "plan",
      needsYou: true,
    };
  }

  const part = o.part ?? currentPart(t);
  const prs = o.part ? [o.part] : codeParts(t);
  const last = prs.at(-1);
  const others = goesOn(t, part);
  // A reason with its own form keeps it after a merge or a decline, because only the form ends the reason.
  if (t.state === "ready" && !others && !hasForm(t)) {
    const open = t.external.filter((x) => x.state === "open").length;
    const merged =
      prs.length > 0 && prs.every((p) => !p.away && (p.prState === "MERGED" || p.state === "merged" || p.state === "abandoned"));
    const holds = prs.flatMap((p) => endHold(t, p)?.text ?? []);
    // spec.md AC-LG62: the folder of a merged part has changes that no commit holds. The list row names it before the checklist.
    const left = prs.map((p) => endHold(t, p)).find((h) => h?.kind === "uncommitted");
    const steps = `Finish your checklist: ${open === 1 ? "1 step is" : `${open} steps are`} open.`;
    // docs/plans/task-builder-v2.md section 11.1: a merged task waits for its checklist. Each row has its own Done and Waive.
    if (merged && open && !left)
      return {
        ...base,
        detail: [...holds, base.detail].filter(Boolean).join(" ") || null,
        status: `${endText(t, prs)} ${steps}`,
        primary: null,
        more: [CLOSE],
        screen: "end",
        needsYou: true,
      };
    // no-main-pr.md rule 9: the base check confirms these repositories before the task ends.
    const marked = t.prs.filter((r) => r.role !== "main" && r.landed);
    if (merged && (holds.length || marked.length))
      return {
        ...base,
        ...(left && open && { detail: [steps, base.detail].filter(Boolean).join(" ") }),
        status: `${endText(t, prs)} ${holds.join(" ") || `The app checks that the target still has the change of ${listText(marked.map(prName))}.`}`,
        ...(left ? checkOf(left) : { primary: null }),
        more: [CLOSE],
        screen: "end",
      };
    if (merged)
      return {
        ...base,
        status: `Done. ${endText(t, prs)}`,
        primary: null,
        more: [CLOSE],
        screen: "end",
      };
    if (last?.state === "declined" && withoutMain(t, last)) {
      const hold = endHold(t, last);
      if (hold) return { ...base, status: hold.text, ...checkOf(hold), more: [GO_PR, CLOSE], screen: "pr" };
      const [first] = declinedRows(t, last);
      const go: Action = { kind: "go-pr", label: "Go to the PR", pr: first?.pr ?? undefined };
      return { ...base, status: declinedText(t, last), primary: go, more: [CLOSE], screen: "pr", needsYou: true };
    }
    if (last?.prState === "DECLINED")
      return {
        ...base,
        status: `The PR was declined. Open it again on ${o.forge} to go on, or finish the task.`,
        primary: GO_PR,
        more: [CLOSE],
        screen: "pr",
        needsYou: true,
      };
  }

  // implementing, and ready with a send, an update, or a reason of them (spec.md section 6.18).
  const goPr = GO_PR;
  const hasPr = !!part && anyPr(t, part);
  if (b) {
    if (b.kind === "usage") return usageView(b, R, o.now);
    const step = stepFor(t, b.step);
    // ps5-plan.md section 3, D8, and D9: the row follows the kind and the cause. Continue works in implementing and in ready (AC-B344).
    // REASON_EXITS RUN_ENDS and KEPT: "Start this part again" stands before See why and Stop.
    const owner = t.parts.find((x) => x.id === blockedPart(t)) ?? part;
    const again = owner && AGAIN_KEYS.has(reasonKey(b)) ? againOf(t, owner) : [];
    const why: Action[] = b.step === null ? [] : [{ kind: "see-why", label: "See why" }];
    // part-session.md section 9.4 rule 9: "Leave it" replaces Dismiss in ready. loop.ts leaveReason refuses only the reasons with their
    // own form (a plan change, an allow request, an open question), and resume refuses the slot wait.
    const leave: Action[] = t.state === "ready" ? [{ kind: "leave", label: "Leave it" }] : [];
    const go: Action = { kind: "resume", label: "Continue" };
    // fix-setup-checks.md section 5.3: the repair button on a failed setup or check with its step. At REPAIR_MAX it hides, and the
    // detail line says what to do. The server refuses the same cases with 409.
    const repairable = REPAIR_KEYS.has(reasonKey(b)) && b.step !== null && !!owner;
    const repairs = repairable ? repairsOf(t, owner.id) : 0;
    const capped = repairs >= REPAIR_MAX;
    const fix: Action[] = repairable && !capped ? [{ kind: "repair", label: `Let ${R} find a fix`, part: owner.id }] : [];
    // CHECK_STOPS: "Run the checks again" with no fix run. check_env and check_time have it as their resume.
    const rerun: Action[] = CHECK_STOP_KEYS.has(reasonKey(b)) && b.step !== null ? [{ kind: "rerun", label: "Run the checks again" }] : [];
    const blocked = (primary: Action | null, more: Action[], screen: Screen = "build"): TaskView => ({
      ...base,
      status: b.text,
      ...(capped && { detail: REPAIR_CAP_LINE }),
      primary,
      more,
      screen,
      needsYou: true,
    });
    switch (b.kind) {
      case "red":
        if (timedOutCommand(t)) {
          const limit: Action = { kind: "time-limit", label: "Change the time limit" };
          // spec.md section 6.7: "Run the checks again" runs the checks and starts no fix run.
          if (b.cause === "check_time")
            return blocked(limit, [...why, { kind: "resume", label: "Run the checks again" }, ...fix, STOP, ...leave]);
          return blocked(limit, [...why, go, ...fix, STOP]);
        }
        // task-builder-v2.md section 6.3: Continue runs the checks again and starts no fix run.
        if (b.cause === "check_env") return blocked({ kind: "resume", label: "Run the checks again" }, [...fix, ...why, STOP, ...leave]);
        // spec.md section 6.18.3, Checks: red checks after an update offer "Undo the update".
        return blocked(go, [
          ...rerun,
          ...fix,
          ...(t.canUndoUpdate ? [{ kind: "undo-update", label: undoLabel(t, owner) } as const] : []),
          ...again,
          ...why,
          STOP,
          ...leave,
        ]);
      case "blocker":
        return blocked(go, [{ kind: "without", label: "Go on without these fixes" }, ...why, STOP, ...leave]);
      case "question": {
        // check-fix.md: a question of the app, such as a fix step that changed no file, names its step. pushback.md: each push-back
        // question has its point.
        const open = openQuestions(t, "loop");
        // fix-setup-checks.md section 5.3: on red_before, the repair button is the main button, and Continue moves to More. The repair run
        // changes no file, so after it ended, Continue starts the fix run and is the main button.
        if (!open.length && b.cause === "red_before" && repairs)
          return blocked({ ...go, label: "Continue: fix the checks" }, [...fix, ...rerun, ...again, ...why, STOP, ...leave]);
        if (!open.length && fix[0]) return blocked(fix[0], [go, ...rerun, ...again, ...why, STOP, ...leave]);
        if (!open.length) return blocked(go, [...rerun, ...again, ...why, STOP, ...leave]);
        // pushback.md AC-B114: the primary of a push-back stop sends the form. A missing choice shows its error line in the form.
        if (open.every((q) => q.point !== null)) return blocked({ kind: "send-answers", label: "Send decisions" }, [STOP], "questions");
        // The server refuses the recommended answers while a push-back is open, because a push-back has none.
        const all = open.some((q) => recommendedOf(q) !== null) && open.every((q) => q.point === null);
        return blocked({ kind: "send-answers", label: "Send answers" }, all ? [RECOMMENDED, STOP] : [STOP], "questions");
      }
      case "size":
        // No code sets this kind now. A stored one takes the plain Continue row.
        return blocked(go, [...why, STOP, ...leave]);
      case "spec_change":
        return {
          ...blocked({ kind: "accept-change", label: "Accept the change" }, [STOP], "change"),
          second: { kind: "reject-change", label: "Reject" },
        };
      case "slot":
        return { ...working(b.text, [STOP]), detail: step ? elapsed(o.now - step.startedAt) : null };
      case "preflight":
        // spec.md section 6.16.7: a base that is gone gets "Pick a base branch". Every other reason says what to fix on the forge, and
        // "Try again" runs the checks again.
        return b.base && !b.base.held
          ? blocked({ kind: "pick-base", label: "Pick a base branch" }, [{ kind: "resume", label: "Try again" }, STOP, ...leave])
          : blocked({ kind: "resume", label: "Try again" }, [STOP, ...leave]);
      case "allow":
        // spec.md section 6.21.4: Continue of the reason gives 409 until each command has a choice, so "Continue" sends the choices.
        return blocked(t.allowAsk ? { kind: "allow", label: "Continue" } : null, [STOP]);
      case "command":
        // fix-setup-checks.md section 7: "Continue" sends the choices, and Continue of the reason gives 409. The form keeps the button
        // off until each change has a choice.
        return blocked(t.commandAsk ? { kind: "commands", label: "Continue" } : null, [...why, STOP]);
      case "repo":
        // add-repo.md section 4.1: Continue of the reason gives 409. Without the request the page cannot send a choice.
        return t.repoAsk && !takesRepo(t)
          ? {
              ...blocked({ kind: "refuse-repo", label: "Go on without it" }, [STOP]),
              detail: "The PR of this part ended, so the part takes no new repository.",
            }
          : t.repoAsk
            ? {
                ...blocked({ kind: "add-repo", label: "Add the repository" }, [STOP]),
                second: { kind: "refuse-repo", label: "Go on without it" },
              }
            : blocked(null, [STOP]);
      case "update":
        // spec.md section 6.18.4: "The update from <base> stopped: <reason>. The branch is as it was." Stop, then Continue, clears the
        // reason in implementing, where leaveReason answers 409.
        return blocked(
          // The view of another part shows this reason too.
          { kind: "update", label: "Try again", ...(getStopped(t) && { part: blockedPart(t) ?? undefined }) },
          [...(hasPr ? [goPr] : [{ kind: "show-diff", label: "Show the diff" } as const]), ...(leave.length ? leave : [STOP])],
          hasPr ? "pr" : "build",
        );
      default:
        // The other Needs-you reasons, and the legacy kinds budget and push: the sentence of the server and Continue.
        return blocked(go, [...again, ...why, STOP, ...leave]);
    }
  }
  const send = activeSend(t);
  // A send or an update ends by itself, and Hold applies to the build only. Hold needs an open row of the part.
  const stopOnly = !!send || t.state === "ready";
  if (run) return working(stepSentence(t, run, R, o.name), stopOnly || !HOLD_AT.has(rowPhase(run)) ? [STOP] : [...holdOf(run.part), STOP]);
  if (t.working || (t.state === "implementing" && part?.state !== "self_reviewed"))
    return working(t.working ? "The app prepares the next step." : `${R} is building your change.`, [STOP]);
  // The server takes no pointer move and no update for a merged part, so none of the rows below fits it.
  if (others && part) {
    const { text, detail, primary, links, needsYou } = otherWait(t, part);
    return {
      ...base,
      status: `${o.name ? `${o.name}: ${lowerFirst(mainMerged(t, part))}` : mainMerged(t, part)} ${text}`,
      detail: [detail, base.detail].filter(Boolean).join(" ") || null,
      primary,
      more: [{ kind: "show-diff", label: "Show the diff" }, ...links, CLOSE],
      screen: "pr",
      needsYou,
    };
  }

  // spec.md section 6.16.8: the PR rows of a part that changes several repositories. A failed row comes first, then the pointer of a
  // merged submodule.
  // no-main-pr.md rule 2: a repository without a change gets no PR, so no list and no count holds it.
  const all = partRows(t, part);
  const rows = all.filter((r) => !skipsPr(r));
  // The wait of the part decides the row below, and the Tasks row reads the same wait (shared/task-status.ts partWait).
  const wants = part && partWait({ ...partFacts(t, part, prBuild(t)), bases: t.bases })?.kind;
  const auto = part && grantOf(t, part, o.others);
  if (all.length > 1) {
    const failed = failedPrs(all);
    const sub = pointerRow(all);
    const opened = rows.filter((r) => r.remotePr !== null).length;
    // spec.md section 6.38: a refused opening marks one row only. While no PR is open, the normal button sends every row.
    const first = wants === "theirs" || wants === "base" || (auto && !opened) ? undefined : failed[0];
    if (first) {
      return {
        ...base,
        status: failedStatus(all),
        detail: failed.find((r) => r.error)?.error ?? (auto && !auto.opens ? auto.text : null),
        primary: retryPrs(failed),
        // The error of the row can name the pointer button.
        more: [...(sub ? [pointAt(t, sub, o.newest)] : []), opened ? goPr : { kind: "show-diff", label: "Show the diff" }],
        screen: "pr",
        needsYou: true,
      };
    }
    if (sub && wants !== "theirs" && wants !== "base") {
      return {
        ...base,
        status: pointerStatus(t, all, sub),
        detail: sub.error,
        primary: pointAt(t, sub, o.newest),
        more: [goPr],
        screen: "pr",
        needsYou: true,
      };
    }
  }

  // The waits of a built part (spec.md sections 6.12 and 6.18.5).
  const moved = t.bases.some((x) => x.newCommits > 0);
  const conflicted = t.bases.filter((x) => x.conflicted);
  const pickedStatus = pickedText(t, all);
  const bases = movedBases(t);
  const update: Action | null = bases.length ? updateFrom(t) : null;
  const asked = t.needsBase;
  const label = (list: TaskDto["bases"]) => (list.length ? baseLabel(list.map((x) => x.branch)) : t.targetBranch);
  const note =
    sendNote(t, part?.id ?? null, R) ??
    (asked && !moved && part?.grantHold !== GRANT_BASE ? `${R} asked for the newest ${label(t.bases)}. The branch already has it.` : null);
  const none = t.state === "implementing" && rows.length ? all.filter((r) => r.landed || (r.role === "main" && noChange(r))) : [];
  const detail = [...none.map(noPrText), againText(all), note, auto && !auto.opens && auto.text].filter(Boolean).join(" ") || null;
  const why = asked?.reason.trim().replace(/[^.?!]$/, "$&.");
  const askedStatus = asked && `${R} says the branch needs the newest ${label(bases)}${why ? `: ${why}` : "."}`;
  const wait = (status: string, primary: Action | null, more: Action[], screen: Screen, needsYou: boolean): TaskView => ({
    ...base,
    status,
    detail,
    lines: baseLines(t),
    primary,
    more,
    screen,
    needsYou,
  });

  if (t.state === "implementing" && part && wants !== "theirs") {
    const n = prs.length;
    const more: Action[] = [
      { kind: "show-diff", label: "Show the diff" },
      ...(part.points.length ? [{ kind: "fix-points" as const, label: fixPointsLabel(part.points.length) }] : []),
      ...againOf(t, part),
    ];
    // The open-pr click opens the confirm dialog. Only its "Push and open PR" pushes (OpenPrDialog.tsx).
    const asIs: Action = { kind: "open-pr", label: "Push and open the PR as is…" };
    if (update && pickedStatus) return wait(pickedStatus, update, more, "ready", true);
    if (wants === "no-change") {
      // The server takes no skip while a started part builds on this one.
      const end = o.name ? o.skip : CLOSE;
      const said = t.steps.find((s) => s.part === part.id && (s.kind === "implement" || s.kind === "instruct") && s.detail.summary)?.detail
        .summary;
      const correct = end && `If this is correct, ${o.name ? "skip this part" : "finish the task"}. If not, tell ${R} what to change.`;
      return {
        ...wait(
          `There is no change to push for ${o.name ?? t.key}.`,
          end ?? { kind: "tell", label: `Tell ${R}` },
          [...more, ...(update ? [update] : [])],
          "ready",
          true,
        ),
        detail: [said, correct, note].filter(Boolean).join(" ") || null,
      };
    }
    // The app opens the PR also when the base only moved, so this row comes before the rows of the update.
    if (auto?.opens) {
      const who = rows.length > 1 ? `Your change in ${rows.length} repositories` : (o.name ?? (n > 1 ? `Part ${part.ord}` : "Your change"));
      const own: Action = { kind: "open-pr", label: `Push and open the ${rows.length > 1 ? "PRs" : "PR"} yourself…` };
      return { ...wait(`${readyText(t, part, who)} ${auto.text}`, null, [own, ...more], "ready", false), lines: [] };
    }
    if (update && moved && askedStatus) return wait(askedStatus, update, [asIs, ...more], "ready", true);
    if (update && moved) return wait(`${baseNews(t)} since the branch point.`, update, [asIs, ...more], "ready", true);
    if (all.length > 1) {
      const who = rows.length > 1 ? `Your change in ${rows.length} repositories` : (o.name ?? (n > 1 ? `Part ${part.ord}` : "Your change"));
      return wait(readyText(t, part, who), openLate(rows.filter((r) => r.remotePr === null)), more, "ready", true);
    }
    if (o.name) return wait(readyText(t, part, o.name), { kind: "open-pr", label: OPEN_PR }, more, "ready", true);
    return wait(
      readyText(t, part, n > 1 ? `Part ${part.ord}` : "Your change"),
      { kind: "open-pr", label: n > 1 ? `Push and open the PR for part ${part.ord} of ${n}…` : OPEN_PR },
      more,
      "ready",
      true,
    );
  }

  const of = prs.length > 1 && last ? ` of part ${last.ord}` : "";
  if (update && pickedStatus && wants !== "theirs") return wait(pickedStatus, update, [goPr, CLOSE], "pr", true);
  if (update && wants === "conflicts") {
    const pr = prs.length > 1 && last ? `the PR for part ${last.ord}` : "your PR";
    return wait(
      `${o.forge} reports conflicts between ${pr} and ${baseLabel(conflicted.map((x) => x.branch))}.`,
      update,
      [goPr, CLOSE],
      "pr",
      true,
    );
  }
  if (update && askedStatus && wants === "asked") return wait(askedStatus, update, [goPr, CLOSE], "pr", true);
  // spec.md section 6.18.2, step 7: a commit after the push goes to the server only on the click of "Push to <branch>"
  // (POST /parts/:part/push, pr.ts pushNow).
  // task-comments.md section 3.4: the PR comments of a task PR.
  // build-record.md section 15.6: with several PRs, the row counts the comments of each PR and names them.
  const cs = part?.comments ?? [];
  const many = cs.length > 1;
  const { replies: finals, fresh: openFresh } = commentSums(cs);
  const groups = cs.flatMap((c) => openGroups(c).map((g) => ({ n: g.threads.length, choice: choiceOf(g, o.picks) })));
  const by = (k: CommentChoice | null) => groups.filter((g) => g.choice === k).length;
  const [fix, reply, undecided] = [by("fix"), by("reply"), by(null)];
  const sendFix: Action | null = fix ? { kind: "send-comments", label: `Send ${plural(fix, "group")} to ${R}` } : null;
  const open = unsorted(cs);
  const onPrs = listText(open.map((c) => `${plural(c.fresh.length, "comment")} on ${commentPr(c)}`));
  // The sort of new comments stands beside the main button of the push, the groups, and the replies.
  const sortNew: Action | null = open.length ? { kind: "sort-comments", label: `Sort ${plural(openFresh, "new comment")}` } : null;
  const second = (a: Action | null) => (a ? { second: a } : {});
  // Without a main PR, the text names the repository of the only PR.
  const named = many || part?.remotePr === null;
  const toCome = `${named ? onPrs : plural(openFresh, "new comment")} ${openFresh === 1 ? "waits" : "wait"} for a sort.`;
  const goTo = (c: PartCommentsDto): Action => ({ kind: "go-pr", label: `Go to ${commentPr(c)}`, pr: c.pr });
  const goPrs = many && cs.some((c) => c.groups.length || c.fresh.length) ? cs.map(goTo) : [goPr];
  const waits = (n: number) => `${plural(n, "reply", "replies")} ${n === 1 ? "waits" : "wait"}.`;
  const posts = replyPosts(cs, o.picks).length;
  // get-commits.md section 5: the server refuses the push of each other button here.
  if (part && wants === "theirs") {
    const pr = hasPr || rows.some((r) => r.remotePr !== null);
    return {
      ...wait(
        theirText(t, part),
        rewroteText(t, part) ? CHECK_AGAIN : GET_COMMITS,
        [
          { kind: "show-diff", label: "Show the diff" },
          ...(t.state === "implementing" && part.points.length
            ? [{ kind: "fix-points" as const, label: fixPointsLabel(part.points.length) }]
            : []),
          ...(pr ? goPrs : []),
          ...(update ? [update] : []),
          CLOSE,
        ],
        pr ? "pr" : "ready",
        true,
      ),
      ...second(WITH_PR.has(part.state) ? (sendFix ?? sortNew) : null),
    };
  }
  if (part && wants === "late-pr") {
    return wait(
      `${o.name ? `${o.name}: ` : ""}${lateStatus(all)}${posts ? ` ${waits(posts)}` : ""}`,
      openLate(latePrs(rows)),
      [{ kind: "show-diff", label: "Show the diff" }, ...goPrs, ...(update ? [update] : []), CLOSE],
      "pr",
      true,
    );
  }
  if (part && wants === "push") {
    const who = o.name ? o.name : prs.length > 1 ? `Part ${part.ord}` : "Your change";
    return {
      ...wait(
        `${who} has new commits that are not on the server yet.${posts ? ` ${waits(posts)}` : ""}`,
        posts ? { kind: "push-post", label: `Push and ${postLabel(posts, "post")}` } : { kind: "push", label: `Push to ${part.branch}` },
        [{ kind: "show-diff", label: "Show the diff" }, ...goPrs, ...(update ? [update] : []), CLOSE],
        "pr",
        true,
      ),
      ...second(sendFix ?? sortNew),
    };
  }
  const hold = part && (wants === "uncommitted" || !wants) ? endHold(t, part) : null;
  if (hold)
    return wait(
      `${o.name ? `${o.name}: ` : ""}${hold.text}`,
      wants === "uncommitted" ? checkOf(hold).primary : null,
      [goPr, CLOSE],
      "pr",
      wants === "uncommitted",
    );
  if (wants === "sorted" || wants === "replies") {
    const post: Action[] = posts ? [{ kind: "post-replies", label: postLabel(posts) }] : [];
    const words = [
      ...(fix ? [`${plural(fix, "group")} to fix`] : []),
      ...(reply ? [`${fix ? reply : plural(reply, "group")} to answer`] : []),
      ...(undecided ? [`${fix || reply ? undecided : plural(undecided, "group")} to decide`] : []),
    ];
    const left = groups.reduce((n, g) => n + g.n, 0);
    const status = [
      ...(!fix && !posts
        ? [`${plural(left, "comment")} ${left === 1 ? "needs" : "need"} your decision.`]
        : words.length
          ? [`${words.join(", ")}.`]
          : []),
      ...(finals ? [waits(finals)] : []),
      ...(open.length ? [toCome] : []),
    ].join(" ");
    const [main = null, ...rest] = [...(sendFix ? [sendFix] : []), ...post];
    return {
      ...wait(
        status.replace(/^./, (x) => x.toUpperCase()),
        main,
        [...rest, ...goPrs, CLOSE],
        "pr",
        true,
      ),
      ...second(sortNew),
    };
  }
  if (wants === "comments") {
    const on = prs.length > 1 ? ` of part ${part?.ord}` : "";
    const status = named
      ? `${onPrs} ${openFresh === 1 ? "waits" : "wait"} for you.`
      : `${plural(openFresh, "comment")} on the PR${on} ${openFresh === 1 ? "waits" : "wait"} for you.`;
    return wait(status, { kind: "sort-comments", label: "Sort the comments" }, [...goPrs, CLOSE], "pr", true);
  }
  // The line of the sort holds its Log and Stop.
  if (!wants && sortRuns(cs)) return wait(`Nothing to do while ${R} sorts the comments.`, null, [...goPrs, CLOSE], "pr", false);
  // docs/plans/ci-builds.md, Layer A: the build of the newest PR.
  const subs = openSubPrs(rows);
  const build = prBuild(t) ?? (part && withoutMain(t, part) && subs.length === 1 ? (subs[0]?.build ?? null) : null);
  const red = last && wants === "build" ? redBuilds(t, last) : null;
  if (last && red?.list.length) {
    const { list, count, prs: open } = red;
    const reds = list.map((b) => redRow(b, last.id, R));
    const tail = [goPr, ...(update ? [update] : []), CLOSE];
    const row = (status: string, acts: Action[]) => wait(status, acts[0] ?? null, acts.slice(1), "pr", true);
    // The newest answer has the status and the main button. TaskPartDto.ci lists the newest look first.
    const shown =
      last.ci.flatMap((c) => reds.find((b) => b.ci === c && c.state !== "fixed") ?? [])[0] ?? (reds.length === 1 ? reds[0] : undefined);
    if (shown) {
      const status = shown.ci ? shown.text : `The build of your PR failed${shown.name && `: ${shown.name}`}.`;
      const cut = count > list.length ? ` ${unlistedText(count - list.length)}` : "";
      const v = row(`${status}${cut}`, [...shown.acts, ...tail]);
      return { ...v, ...(shown.ci && { detail: null }), red: { shown, others: reds.filter((b) => b !== shown) } };
    }
    const names = reds.flatMap((b) => b.name || []);
    const more = names.length && count > names.length ? [`and ${count - names.length} more`] : [];
    const find: Action[] = reds.some((b) => b.askable) ? [{ kind: "find-cause", label: `Let ${R} find the cause`, part: last.id }] : [];
    const text = `${plural(count, "build")} of your ${open > 1 ? "PRs" : "PR"} failed${names.length ? `: ${[...names, ...more].join(", ")}` : ""}.`;
    return { ...row(text, [...find, ...tail]), red: { shown: null, others: [] } };
  }
  if (part && wants === "changes")
    return wait(
      `${changesText(part)} Tell ${R} what to change.`,
      { kind: "tell", label: `Tell ${R}` },
      [goPr, ...(update ? [update] : []), CLOSE],
      "pr",
      true,
    );
  const allOpen = rows.length > 1 && rows.every((r) => r.state === "pr_open");
  const waiting = `${allOpen ? `All ${rows.length} PRs are open. ` : ""}Waiting for ${waitingFor(last?.waiting ?? [])}${of}.`;
  const ci = build?.state === "running" ? " The build runs." : build?.state === "passed" ? " The build passed." : "";
  // A push of another person alone needs no act of the user.
  if (part && !wants && partBases(t, part).length)
    return wait(`${waiting}${ci} ${theirText(t, part)}`, GET_COMMITS, [goPr, ...(update ? [update] : []), CLOSE], "pr", false);
  if (update && moved) return wait(`${waiting}${ci} ${baseNews(t)}.`, goPr, [update, CLOSE], "pr", false);
  // AC-PRG122: the page asks the user to read the texts.
  const idle = rows.some((r) => r.appOpened) ? "" : " Nothing to do.";
  return wait(`${waiting}${ci || idle}`, goPr, [CLOSE], "pr", false);
}

// ---------- The comments line (build-record.md section 15.8) ----------

// The PR whose button opened the task. by: "sort" is "Judge comments", which also starts the sort. "finding" is Fix of a review finding.
// thread: the comment that "Open in the task" and Fix name.
export type TaskAt = { part: number; pr: number; by: "sort" | "finding" | null; thread?: number };

// The part and the view that the Task view shows. focus: the part that the user picked. With sub-tasks or a stack, focused is that part,
// else the default focus.
export function shownView(t: TaskDto, focus: number | null, o: SubOpts) {
  const focused = partsPlan(t) ? (t.parts.find((p) => p.id === focus) ?? defaultFocus(t)) : null;
  const part = focused ?? currentPart(t);
  const base = withAside(t, part, withBelow(t, part, partsPlan(t) ? subtaskView(t, focused, o) : taskView(t, o)));
  const view = withoutWork(t, part, withEnds(t, withTheirs(t, part, withPosts(part, withRecord(withSetup(t, part, base)), o.picks))));
  // A row with a finding stays below each other wait of the PR.
  if (part && !view.red && view.screen === "pr" && !view.running) {
    const others = redBuilds(t, part).list.flatMap((b) => (b.ci ? redRow(b, part.id, o.runner) : []));
    if (others.length) return { focused, part, view: { ...view, red: { shown: null, others } } };
  }
  return { focused, part, view };
}

// spec.md AC-PRG193, tasks.ts inLower: the server starts no work on a part while its PR is merged into the branch of another part.
// "Continue" still clears a reason, and it starts no run.
const inLower = (p: TaskPartDto) => p.away !== undefined && p.remotePr !== null;
const WORK: ReadonlySet<ActionKind> = new Set(["tell", "rerun", "setup", "repair", "find-cause", "fix-build", "get-commits"]);
function withoutWork(t: TaskDto, part: TaskPartDto | null, v: TaskView): TaskView {
  if (!part || !inLower(part)) return v;
  // The Continue of these reasons names a run.
  const runs = t.blocked?.kind === "red" || t.blocked?.kind === "question";
  const left = (a: Action): Action[] =>
    WORK.has(a.kind) ? [] : a.kind === "update" || (a.kind === "resume" && runs) ? [{ kind: "resume", label: "Continue" }] : [a];
  const more = v.more.flatMap(left);
  const primary = v.primary && (left(v.primary)[0] ?? more.find((a) => a.kind === "resume") ?? null);
  const first = primary?.kind === "resume" ? null : more.find((a) => a.kind === "resume");
  return { ...v, primary, more: more.filter((a) => a.kind !== "resume" || a === first) };
}

// spec.md AC-PRG194: the commits that exist only on this computer, of each part, also in a done task.
export const unsentLines = (t: Pick<TaskDto, "parts">) => t.parts.flatMap((p) => p.unsent ?? []);

// add-repo.md WAR-6: a stacked part starts in an added repository at its base branch, so it does not have the open change of a part below.
function withBelow(t: TaskDto, part: TaskPartDto | null, v: TaskView): TaskView {
  if (!part || part.state === "planned" || part.state === "merged" || part.state === "abandoned") return v;
  const lines: string[] = [];
  const seen = new Set<number>();
  for (let p: TaskPartDto | undefined = part; p && !["base", "merge", null].includes(p.start) && p.after !== null && !seen.has(p.id); ) {
    seen.add(p.id);
    const below: TaskPartDto | undefined = t.parts.find((x) => x.id === p?.after);
    if (below && below.state !== "abandoned")
      for (const r of t.prs)
        if (r.part === below.id && r.role === "added" && r.head && !r.same && r.state !== "merged")
          lines.push(
            `${partName(t, below)} also changes ${r.project}/${r.repo}, and this part does not have that change. If this part changes ${r.project}/${r.repo} too, update it after that PR merges.`,
          );
    p = below;
  }
  return lines.length ? { ...v, detail: [v.detail, ...lines].filter(Boolean).join(" ") } : v;
}

// spec.md section 6.18.4, Copy: the files that the app moved into patches, until the part gets new work. A push and a pointer move are no
// new work. t.steps: newest first. The newest step of the work holds what an open of the worktree or a Stop moved after it.
const AFTER_UPDATE: ReadonlySet<string> = new Set(["update", "resolve", "check", "review", "pr", "push", "retarget"]);
const BACK = " brings them back.";
const BACK_HELP =
  "If git refuses a patch, add --3way after apply, and solve each conflict that git marks. Then run git restore --staged . in that folder.";
function withAside(t: TaskDto, part: TaskPartDto | null, v: TaskView): TaskView {
  if (v.running || !part) return v;
  const mine = t.steps.filter((s) => s.part === part.id);
  const end = mine.findIndex((s) => !AFTER_UPDATE.has(s.kind) && !(s.kind === "commit" && s.item === "pointer"));
  const aside = mine.slice(0, end < 0 ? mine.length : end + 1).flatMap((s) => s.detail.aside.filter((a) => !isVersionNote(a)));
  if (aside.some((a) => a.endsWith(BACK))) aside.push(BACK_HELP);
  // AC-PRG281: a fix step or a request does not end the note about one side of a conflict. A push does.
  const sent = mine.findIndex(
    (s) => (s.state === "ok" && (s.kind === "push" || s.kind === "implement")) || (s.kind === "commit" && s.item === "restart"),
  );
  const sides = mine.slice(0, sent < 0 ? mine.length : sent).flatMap((s) => s.detail.aside.filter(isVersionNote));
  return aside.length || sides.length ? { ...v, detail: [v.detail, ...sides, ...aside].filter(Boolean).join(" ") } : v;
}

// The server stops this work before Abandon, and it refuses Finish until then. A message that waits behind a reason is no work.
export function works(t: TaskDto, v: Pick<TaskView, "running">): boolean {
  const run = runningStep(t);
  return v.running || t.working || (run !== null && !(t.blocked && unstarted(run)));
}
// task-stops.md section 3.2: Finish and Abandon are the last items of More of each open task. Before the plan approval, only Abandon.
function withEnds(t: TaskDto, v: TaskView): TaskView {
  if (t.state === "done" || t.state === "failed") return v;
  const at = t.state === "stopped" ? t.stoppedFrom : t.state;
  const finish = at !== "interview" && at !== "spec_draft" && !works(t, v) && v.primary?.kind !== "finish";
  return { ...v, more: [...v.more.filter((a) => a.kind !== "finish"), ...(finish ? [CLOSE] : []), ABANDON] };
}

// task-stops.md section 3.4: the confirm of Finish and Abandon. Each line is a fact that applies now. live: works(). null: every PR
// merged, all work is on the server, and no folder has an uncommitted change that the app found (AC-LG62), so Finish acts at once.
export function closeConfirm(t: TaskDto, as: TaskEnd, o: { runner: string; forge: string; live: boolean }) {
  const parts = t.parts.filter((p) => p.state !== "abandoned");
  const merged = (p: TaskPartDto) => p.state === "merged" || p.prState === "MERGED";
  const rest = parts.filter((p) => !merged(p) || p.away);
  const rows = t.prs.filter((r) => parts.some((p) => p.id === r.part));
  const open = [...rest.filter((p) => p.remotePr !== null && !closed(p))].map((x) => `#${x.remotePr}`);
  open.push(...openSubPrs(rows).map((r) => `${prName(r)} #${r.remotePr}`));
  const prs = [...new Set(open)];
  // same: the head is the base commit, the merge commit, or in the merged PR, so it is on the server.
  const ahead = (x: Pick<TaskPrDto, "head" | "pushed" | "same">) => x.head !== null && x.head !== x.pushed && !x.same;
  const local = parts.filter(
    (p) =>
      !p.adopted &&
      p.state !== "planned" &&
      (p.state === "implementing" || (!noMainChange(t, p) && ahead(p)) || rows.some((r) => r.part === p.id && ahead(r))),
  );
  // With several repositories, the text names the ones with the commits.
  const place = (p: TaskPartDto) => {
    const own = rows.filter((r) => r.part === p.id);
    const names = own.some((r) => r.role !== "main") ? own.filter(ahead).map(prName) : [];
    return names.length ? `${p.branch} in ${listText(names)}` : p.branch;
  };
  const left = parts.some((p) => endHold(t, p)?.kind === "uncommitted");
  if (as === "finished" && !local.length && parts.length > 0 && !rest.length && !left) return null;
  // A run that waits for the run slot does nothing yet.
  const runs = o.live && (t.blocked?.kind !== "slot" || t.steps.some((s) => s.state === "running"));
  const later = codeParts(t).length > 1 ? codeParts(t).filter((p) => p.state === "planned" && !p.adopted) : [];
  const one = prs.length === 1;
  const text = [
    runs ? `${o.runner} stops its work now.` : "",
    prs.length
      ? `${one ? "PR" : "PRs"} ${listText(prs)} ${one ? "stays" : "stay"} open on ${o.forge}. The app no longer follows ${one ? "it" : "them"}.`
      : "",
    later.length ? `Not built: ${listText(later.map((p) => partName(t, p)))}.` : "",
    local.length ? `The work on ${listText(local.map(place))} is not on the server. It stays on this computer.` : "",
    grantLine(t, null) === null ? "" : "The app no longer opens PRs by itself.",
    `“Reopen the task” brings it back. ${o.runner} then starts a new session.`,
  ];
  const verb = as === "finished" ? "Finish" : "Abandon";
  return { title: `${verb} ${t.key}?`, text: text.filter(Boolean).join("\n"), confirm: `${verb} the task` };
}

const postLabel = (n: number, word = "Post") => `${word} ${plural(n, "reply", "replies")}`;
export const offersPost = (v: TaskView) => [v.primary, ...v.more].some((a) => a?.kind === "post-replies" || a?.kind === "push-post");
// task-comments.md section 3.4: a reason or a conflict never stops an earlier answer, so More keeps "Post N replies". A running step does.
function withPosts(part: TaskPartDto | null, v: TaskView, picks?: CommentPicks): TaskView {
  const n = v.running || offersPost(v) || !part || closed(part) ? 0 : replyPosts(part.comments ?? [], picks).length;
  if (!n) return v;
  const at = v.more.findIndex((a) => a.kind === "stop" || a.kind === "finish");
  const more = [...v.more];
  more.splice(at < 0 ? more.length : at, 0, { kind: "post-replies", label: postLabel(n) });
  return { ...v, more };
}
export const closed = (p: TaskPartDto) =>
  FINAL.has(p.state) || p.state === "declined" || p.prState === "MERGED" || p.prState === "DECLINED";

const ACTS_ON_GROUPS: ReadonlySet<ActionKind> = new Set(["send-comments", "post-replies", "push-post", "push", "check-again"]);
const offersSort = (v: TaskView) => [v.primary, v.second, ...v.more].some((a) => a?.kind === "sort-comments");
// The PRs that "Sort the comments" of v sorts. Empty: v does not offer it.
export const toSort = (part: TaskPartDto | null, v: TaskView): PartCommentsDto[] => (offersSort(v) ? unsorted(part?.comments ?? []) : []);

// build-record.md section 15.8: the Task view of this part offers the sort of this PR, so the button of the PR starts it.
export function sortOffered(t: TaskDto, at: Pick<TaskAt, "part" | "pr">, o: SubOpts): boolean {
  const { part, view } = shownView(t, at.part, o);
  return toSort(part, view).some((c) => c.pr === at.pr);
}

// The next step before the user can sort the comments or send their groups, from the main button of v. null: the status says it.
function commentsAfter(t: TaskDto, part: TaskPartDto, v: TaskView): string | null {
  if (v.running) return "when this step ends";
  const b = part.blocked ?? t.blocked;
  switch (v.primary?.kind) {
    case "resume":
      return t.state === "stopped" ? "after you continue the task" : b?.kind === "usage" ? "after the usage limit ends" : null;
    case "approve":
      return "after you approve the changed plan";
    case "push":
      return "after the push";
    case "get-commits":
      return "after you get the new commits";
    case "push-post":
      return "after you push and post the replies";
    case "update":
    case "move":
    case "push-move":
      if (part.lower) return `after you move ${partName(t, part)} to ${t.targetBranch}`;
      return b ? null : "after the update and the push";
    case "open-pr":
    case "retry-prs":
      return "after all PRs are open";
    case "pointer":
      return `after ${t.project}/${t.repo} points at the merged commit`;
    default:
      return null;
  }
}

// One line under the status while PR comments wait and v does not offer "Sort the comments": what waits, and the next step. v: the view
// that shows, so the line never contradicts its main button. at: the PR whose button opened the task, else null. null: no line.
export function commentsLine(t: TaskDto, part: TaskPartDto | null, v: TaskView, at: number | null = null): string | null {
  if (offersSort(v)) return null;
  if (part && !closed(part)) {
    const cs = part.comments ?? [];
    const { groups } = commentSums(cs);
    const first = blockedPart(t);
    const status = partsPlan(t) && first !== null && first !== part.id ? firstLabel(t) : "the message above";
    const can = (what: string) => {
      const after = commentsAfter(t, part, v);
      return after ? `You can ${what} ${after}.` : `Act on ${status} first. Then you can ${what}.`;
    };
    // The groups show with their own buttons, so each choice moves the main button.
    const sorted =
      !part.blocked &&
      (!t.blocked || clickReason(t.blocked)) &&
      !v.running &&
      (!v.primary || ACTS_ON_GROUPS.has(v.primary.kind) || v.second?.kind === "send-comments");
    // The line of a running sort names its comments.
    const fresh = unsorted(cs);
    const n = fresh.reduce((sum, c) => sum + c.fresh.length, 0);
    if (n) {
      const [it, waits] = n === 1 ? ["it", "waits"] : ["them", "wait"];
      // Before the main PR opens, the list can hold one PR of another repository.
      const named = cs.length > 1 || part.remotePr === null;
      const on = named
        ? listText(fresh.map((c) => `${plural(c.fresh.length, "comment")} on ${commentPr(c)}`))
        : `${plural(n, "comment")} on the PR`;
      return `${on} ${waits} for you. ${can(`sort ${it}`)}`;
    }
    if (groups) {
      if (sorted) return null;
      return `${plural(groups, "comment group")} ${groups === 1 ? "waits" : "wait"} for you. ${can(`send or answer ${groups === 1 ? "it" : "them"}`)}`;
    }
  }
  const others = t.parts.flatMap((p) => {
    const n = (p.comments ?? []).reduce(
      (sum, c) => sum + (sortRuns([c]) ? 0 : c.fresh.length) + openGroups(c).flatMap((g) => g.threads).length,
      0,
    );
    return p.id === part?.id || closed(p) || !n ? [] : [{ p, n }];
  });
  if (others.length) {
    const on = listText(others.map(({ p, n }) => `${plural(n, "comment")} on the PR of ${partRef(t, p)}`));
    const waits = others.length === 1 && others[0]?.n === 1 ? "waits" : "wait";
    // Without a parts plan, the view always shows the first open part.
    const next = partsPlan(t)
      ? `Select ${others.length === 1 ? "that part" : "one of these parts"} in the list to see the next step.`
      : part && `You can sort them after ${partRef(t, part)} merges.`;
    return `${on} ${waits} for you. ${next}`;
  }
  if (at === null) return null;
  const c = t.parts.flatMap((p) => (closed(p) ? [] : (p.comments ?? []))).find((x) => x.pr === at);
  if (!c) return "The app no longer changes this PR. Answer its comments on the PR.";
  if (sortRuns([c])) return null;
  return c.groups.some((g) => g.threads.some((x) => x.state !== "none"))
    ? "Each comment on the PR has a reply draft."
    : "No comment on the PR waits for you.";
}

// The state words of the Tasks row say the same as the status of the Task view: the status starts with them, without "Needs you:".
export function sameWords(state: string, status: string): boolean {
  const plain = (s: string) => s.replace(/^Needs you: /, "").toLowerCase();
  const [a, b] = [plain(state), plain(status)];
  return b.startsWith(a) && !/^\w/.test(b.slice(a.length));
}

// The toast after a click on Fix of a review finding of a task PR. box: the state of the Tell box in the view that opened.
export const findingToast = (box: TellBox, runner: string) => ({
  title: `${runner} fixes this finding only in the task`,
  description:
    box === "none"
      ? `“Tell ${runner}” is not available now. The message at the top of the task says why.`
      : `Describe the finding in “Tell ${runner}”.`,
});

// ---------- Several repositories (spec.md sections 6.16.5 and 6.16.8) ----------

// TaskPrDto.noReview, at the PR of the repository and in its confirm.
export const NO_REVIEW = "No complete own review ran at this commit.";
// The same for the confirm of a push, with a space before it. Empty: each repository has its review.
export const noReviewText = (rows: readonly TaskPrDto[]) => {
  const list = rows.filter((r) => r.noReview && !skipsPr(r)).map(prName);
  return list.length ? ` No complete own review of ${listText(list)} ran at this commit.` : "";
};

// The repository gets no push and no PR: it has no change, or its target has the change already (no-main-pr.md rule 1). Also a submodule
// with that mark, because the server has its commit.
export const skipsPr = (r: TaskPrDto) => noChange(r) || !!r.landed;
export const noPrText = (r: TaskPrDto) =>
  r.landed ? `${r.baseBranch} already has the change of ${prName(r)}, so it gets no PR.` : `${prName(r)} has no change, so it gets no PR.`;

export const prName = (r: Pick<TaskPrDto, "project" | "repo">) => `${r.project}/${r.repo}`;

// "A", "A and B", "A, B, and C".
export function listText(names: string[]): string {
  if (names.length < 3) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

// The PR rows of a part: the submodules deepest first, the main repository last (TaskDto.prs).
export const partRows = (t: Pick<TaskDto, "prs">, part: Pick<TaskPartDto, "id"> | null): TaskPrDto[] =>
  part ? t.prs.filter((r) => r.part === part.id) : [];

const noMainChange = (t: Pick<TaskDto, "prs">, p: Pick<TaskPartDto, "id">) => partRows(t, p).some((r) => r.role === "main" && noChange(r));
const anyPr = (t: Pick<TaskDto, "prs">, p: Pick<TaskPartDto, "id" | "remotePr">) =>
  p.remotePr !== null || partRows(t, p).some((r) => r.remotePr !== null || r.earlier);
// no-main-pr.md rule 5: the part follows the PRs of its other repositories, because its main repository has no change.
export const withoutMain = (t: Pick<TaskDto, "prs">, p: Pick<TaskPartDto, "id" | "remotePr">) => noMainChange(t, p) && anyPr(t, p);
const mainMerged = (t: Pick<TaskDto, "prs">, p: TaskPartDto) => (withoutMain(t, p) ? "A PR merged." : "The main PR merged.");
const declinedRows = (t: Pick<TaskDto, "prs">, p: TaskPartDto) => partRows(t, p).filter((r) => r.state === "declined");
const declinedText = (t: Pick<TaskDto, "prs">, p: TaskPartDto) => {
  const list = declinedRows(t, p);
  return `The ${list.length > 1 ? "PRs" : "PR"} of ${listText(list.map(prName))} ${list.length > 1 ? "were" : "was"} declined.`;
};
const reopenText = (t: Pick<TaskDto, "prs">, p: TaskPartDto, runner: string) => {
  const one = declinedOthers(partRows(t, p)).length === 1;
  return `${declinedText(t, p)} Reopen ${one ? "it" : "them"}, or tell ${runner} to take ${one ? "its change" : "their changes"} back.`;
};

// library-again.md section 2: "PR #12 of PROJ/lib merged. ", the merged PR before the new commits of each row.
const mergedBefore = (rows: readonly TaskPrDto[]) => {
  const prs = rows.flatMap((r) => {
    const n = r.again ? r.remotePr : r.earlier?.at(-1)?.remotePr;
    return n == null ? [] : [`PR #${n} of ${prName(r)}`];
  });
  return prs.length ? `${listText(prs)} merged. ` : "";
};
// The repositories that got their first commit after the main PR opened (add-repo.md, WAR-4), then those with new commits after their PR
// merged, and the button for their PRs.
const lateText = (late: readonly TaskPrDto[]) => {
  const next = late.filter((r) => r.again || r.earlier);
  const first = late.filter((r) => !next.includes(r));
  return [
    ...(first.length ? [`${listText(first.map(prName))} ${first.length === 1 ? "has" : "have"} commits and no PR yet.`] : []),
    ...(next.length
      ? [
          `${mergedBefore(next)}${listText(next.map(prName))} ${next.length === 1 ? "has new commits and needs a new PR" : "have new commits and need new PRs"}.`,
        ]
      : []),
  ].join(" ");
};
// library-again.md section 3, state again: the next base check reads the base branch of the repository, then the button shows. null: none.
const againText = (rows: readonly TaskPrDto[]) => {
  const list = rows.filter((r) => r.again);
  if (!list.length) return null;
  const what = listText(list.map((r) => `${r.baseBranch} of ${prName(r)}`));
  return `${lateText(list)} The app reads ${what} before it offers the ${list.length === 1 ? "PR" : "PRs"}.`;
};

// The repositories with an open PR whose new commits a click on the rows of click also pushes. A push goes out only on a click that names
// its repository (BRIEF 3.6).
export function alsoPushed(all: readonly TaskPrDto[], click: readonly TaskPrDto[]): TaskPrDto[] {
  const main = mainPush(all, click);
  const own = main ? [main] : [];
  return [...childPushes(all, [...click, ...own]).filter((r) => r.remotePr !== null), ...own];
}
// spec.md AC-LG56: the server holds the main repository back while it points at a commit that the server of a submodule does not have. The
// page does not know this before the click.
export const alsoText = (also: readonly TaskPrDto[]) =>
  `also pushes the new commits of ${listText(also.map(prName))}${also.some((r) => r.role === "main") ? " when they can go out" : ""}.`;

// The sentences of a part with an open PR, in the Task view and in the list of parts.
function lateStatus(all: readonly TaskPrDto[]): string {
  const rows = all.filter((r) => !skipsPr(r));
  const late = latePrs(rows);
  const also = alsoPushed(all, late);
  const left = rows.some((r) => r.remotePr !== null && r.state !== "merged" && r.state !== "declined" && ahead(r) && !also.includes(r));
  return `${lateText(late)}${also.length ? ` The button ${alsoText(also)}` : ""}${
    left ? ` Open ${late.length === 1 ? "its PR" : "their PRs"} first. Then push the other new commits.` : ""
  }`;
}
function failedStatus(all: readonly TaskPrDto[]): string {
  const rows = all.filter((r) => !skipsPr(r));
  const failed = failedPrs(all);
  const also = alsoPushed(all, failed);
  return `${rows.length > 1 ? `${rows.filter((r) => r.remotePr !== null).length} of ${rows.length} PRs are open. ` : ""}${
    // spec.md AC-PRG81: a failed row without a sentence was cut by an app end.
    failed.some((r) => r.error)
      ? `The ${failed.length === 1 ? "PR" : "PRs"} for ${listText(failed.map(prName))} failed.`
      : `The app stopped before the server confirmed the PR for ${listText(failed.map(prName))}.`
  }${also.length ? ` “Try again” ${alsoText(also)}` : ""}`;
}
const retryPrs = (failed: readonly TaskPrDto[]): Action => ({
  kind: "retry-prs",
  label: failed.length === 1 ? `Try again for ${listText(failed.map(prName))}` : `Try again for ${failed.length} PRs`,
});
function pointerStatus(t: Pick<TaskDto, "project" | "repo">, all: readonly TaskPrDto[], sub: TaskPrDto): string {
  const parent = `${t.project}/${t.repo}`;
  // A landed main repository gets the pointer commit too.
  const also = childPushes(
    all,
    all.filter((r) => r.role === "main"),
  );
  return `The ${prName(sub)} PR merged. ${parent} still points at the task branch commit.${
    also.length ? ` The button pushes ${listText([...also.map(prName), parent])}.` : ""
  }`;
}
const pointAt = (t: Pick<TaskDto, "project" | "repo">, sub: TaskPrDto, newest?: number | null): Action => ({
  kind: "pointer",
  label:
    newest === sub.id
      ? `Point ${t.project}/${t.repo} at the newest ${sub.baseBranch} commit`
      : `Point ${t.project}/${t.repo} at the merged commit`,
});
const openLate = (late: TaskPrDto[]): Action => ({
  kind: "open-pr",
  label: late.length === 1 ? `Push and open the PR for ${listText(late.map(prName))}…` : `Push and open ${late.length} PRs…`,
});

// add-repo.md section 12.3: what the other repositories of a merged part wait for, from the same wait as the Tasks row. links: the open PRs
// beside the main button. The Task view takes no comments for a merged part, so the detail line leads to the PR pages.
function otherWait(t: TaskDto, p: TaskPartDto) {
  const rows = partRows(t, p);
  const kind = partWait(partFacts(t, p, null))?.kind;
  const late = kind === "late-pr" ? latePrs(rows) : [];
  const push = kind === "push" ? rows.filter((r) => r.role !== "main" && otherState(r) === "ahead") : [];
  const open = openSubPrs(rows);
  const again = againText(rows);
  const names = (list: TaskPrDto[]) => listText(list.map(prName));
  const goTo = open.map((r): Action => ({ kind: "go-pr", label: `Go to ${prName(r)} #${r.remotePr}`, pr: r.pr ?? undefined }));
  const sends = [...late, ...push];
  const subs = sends.filter((r) => r.role === "submodule");
  const what = sends.length === 1 ? "this change" : `the changes of ${names(subs)}`;
  const pin = subs.length ? ` ${t.project}/${t.repo} does not get ${what} by itself.` : "";
  const one = open.length === 1;
  const base = {
    detail:
      [
        late.find((r) => r.error)?.error,
        sends.length + open.length > 0 && again,
        open.length &&
          `Open the ${one ? "page" : "pages"} of the ${names(open)} ${one ? "PR" : "PRs"} to answer or fix ${one ? "its" : "their"} comments.`,
      ]
        .filter(Boolean)
        .join(" ") || null,
    links: goTo,
    needsYou: true,
  };
  if (late.length) return { ...base, text: `${lateText(late)}${pin}`, primary: openLate(late) };
  const [first] = push;
  if (first)
    return {
      ...base,
      text: `${names(push)} ${push.length === 1 ? "has" : "have"} new commits that are not on the server yet.${pin}`,
      primary: { kind: "push", label: `Push to ${first.branch}` } satisfies Action,
    };
  // Without an open PR, the base check starts the next round (library-again.md), or a step of the part works on it now.
  const [primary = null, ...links] = goTo;
  const text = open.length
    ? `Waiting for the ${names(open)} ${one ? "PR" : "PRs"}.`
    : again
      ? [again, endHold(t, p)?.text].filter(Boolean).join(" ")
      : "The app works on the other repositories.";
  return { ...base, text, primary, links, needsYou: false };
}

// no-main-pr.md section 6: why the last base check kept a part open whose PRs all ended. A done task keeps no hold.
const endHold = (t: Pick<TaskDto, "state">, p: TaskPartDto) =>
  t.state === "ready" || t.state === "implementing" ? (p.hold ?? null) : null;
// The app reads the folder again by itself, but only from time to time. So the user gets a button after the work in the folder.
const checkOf = (hold: PartHold) => {
  const needsYou = hold.kind === "uncommitted";
  return { primary: !needsYou ? null : hold.record ? RECORD : CHECK_AGAIN, needsYou };
};

// The merged and declined PRs of the other repositories.
const endedOthers = (t: Pick<TaskDto, "prs">, parts: TaskPartDto[]): TaskPrDto[] =>
  parts.flatMap((p) =>
    p.state === "abandoned" ? [] : partRows(t, p).filter((r) => r.role !== "main" && (r.state === "merged" || r.state === "declined")),
  );

// add-repo.md section 12.3: how the PRs of these parts ended. The app moves no pin after the main PR merged, so the text names each merged
// submodule whose parent does not point at the merge.
function endText(t: TaskDto, parts: TaskPartDto[]): string {
  const others = endedOthers(t, parts);
  const away = parts.flatMap((p) => (p.away ? [` ${awayText(t, p, p.away)}`] : [])).join("");
  if (!others.length) return `${parts.length > 1 ? `All ${parts.length} PRs merged.` : "The PR merged."}${away}`;
  const declined = others.filter((r) => r.state === "declined");
  const mains = parts.filter((p) => p.state !== "abandoned" && !withoutMain(t, p)).length;
  const alone = parts.filter((p) => withoutMain(t, p)).flatMap((p) => partRows(t, p).filter((r) => r.state === "merged" || r.earlier));
  // library-again.md section 3: the first PR merged, and a later one of the same repository was declined.
  const names = (list: TaskPrDto[], n: (r: TaskPrDto) => number | null | undefined) =>
    listText([...new Set(list.map((r) => (r.state === "declined" && r.earlier ? `${prName(r)} #${n(r)}` : prName(r))))]);
  const ended = [
    ...(mains ? [`The main ${mains > 1 ? "PRs" : "PR"} merged.`] : []),
    ...(alone.length ? [`The ${names(alone, (r) => r.earlier?.at(-1)?.remotePr)} ${alone.length > 1 ? "PRs" : "PR"} merged.`] : []),
  ].join(" ");
  const head = declined.length
    ? `${ended} The ${names(declined, (r) => r.remotePr)} ${declined.length > 1 ? "PRs were" : "PR was"} declined.`
    : "All PRs merged.";
  // The newest part with a merged PR of the submodule tells where the pin is.
  // A main repository without a change has the pin already.
  const last = new Map(
    others.filter((r) => r.role === "submodule" && r.state === "merged" && !alone.includes(r)).map((r) => [r.taskRepo, r]),
  );
  const pins = [...last.values()]
    .filter((r) => r.pointer !== "merged_commit")
    .map((r) => {
      const path = r.path ?? r.repo;
      const up = t.repos
        .filter((x) => x.role === "submodule" && x.path && path.startsWith(`${x.path}/`))
        .sort((a, b) => b.depth - a.depth)[0];
      return { name: up?.path ? path.slice(up.path.length + 1) : path, parent: up ? repoName(up) : `${t.project}/${t.repo}` };
    });
  const texts = [...Map.groupBy(pins, (x) => x.parent)].map(([parent, list]) => {
    const one = list.length === 1;
    return ` The app did not move the ${one ? "pin" : "pins"} of ${listText(list.map((x) => x.name))} in ${parent}. Move ${one ? "it" : "them"} in a new PR when ${parent} needs ${one ? "this change" : "these changes"}.`;
  });
  return `${head}${texts.join("")}${away}`;
}

// repos: the repositories with work that no commit holds. null: none. next: what the user can click. A push sends commits only, an update
// moves that work, and Close keeps the folders.
const LOOSE = {
  push: "They stay out of the PR.",
  update: "The update moves these files into a patch.",
  theirs: "“Get their commits” moves these files into a patch.",
  close: "They stay on this computer.",
};
export const uncommittedText = (repos: readonly string[], next: readonly (keyof typeof LOOSE)[] = ["push"]) =>
  repos.length
    ? [`${listText([...repos])} ${repos.length === 1 ? "has" : "have"} changes that are not committed.`, ...next.map((n) => LOOSE[n])].join(
        " ",
      )
    : null;
const PUSHES: ReadonlySet<ActionKind> = new Set(["open-pr", "push", "push-post", "push-move"]);
export const offersPush = (v: TaskView) => [v.primary, v.second, ...v.more].some((a) => a && PUSHES.has(a.kind));
export const offersCommits = (v: TaskView) => [v.primary, ...v.more].some((a) => a?.kind === "get-commits");
export const offersUpdate = (v: TaskView) => [v.primary, v.second, ...v.more].some((a) => a?.kind === "update");

export { childPushes, latePrs, noChange, openGroups, openSubPrs, pointerRow, unsorted };

// The one reviewer who did not approve is the one who asks. With several, the DTO does not say who.
const changesText = (p: Pick<TaskPartDto, "waiting">) => `${p.waiting.length === 1 ? p.waiting[0] : "A reviewer"} asks for changes.`;

// The facts of a part for its wait. build: the build that the view of the part shows.
const partFacts = (t: TaskDto, p: TaskPartDto, build: BuildDto | null): PartFacts => ({
  ...p,
  busy: p.blocked !== null || partStep(t, p.id) !== null,
  // As the server sets it (tasks.ts waitFacts): before the base check ends, away says the same.
  lower: p.lower !== null || (BUILT.has(p.state) && p.away?.state === "gone"),
  prs: partRows(t, p),
  asked: t.needsBase !== null,
  build,
  above: t.parts.some((x) => x.state === "planned"),
});

// A part of the 409 sentence of the pointer route when the forge names no merge commit (pointer.ts noMergeText). The same button then
// sends newest. UI code names no product, so the forge name stays out.
export const NO_MERGE = " did not name the merge commit.";

// The confirm of a pointer move that leaves commits of the submodule out (spec.md section 6.16.8). name: the submodule repository.
export function leaveConfirm(name: string, leave: PointerLeave) {
  const one = leave.count === 1;
  const hidden = leave.count - leave.commits.length;
  return {
    title: `Leave ${one ? "1 commit" : `${leave.count} commits`} of ${name} out?`,
    text: [
      `${one ? "This commit is" : "These commits are"} not in the merged PR of ${name}. The move takes ${one ? "it" : "them"} out of the task branch.`,
      `The app keeps the old head ${leave.head.slice(0, 12)} in its copy of the repository, and the step in the Log tab names it.`,
      ...(hidden ? [`The list shows the newest ${leave.commits.length}.`] : []),
    ].join(" "),
    confirm: `Point at the merged commit and leave ${one ? "this commit" : "these commits"} out`,
    listName: "Commits",
    list: leave.commits.map((c) => ({ at: c.hash.slice(0, 12), text: c.subject, note: null })),
  };
}

// ---------- The PR grant (spec.md section 6.38) ----------

// AC-PRG7, AC-PRG11: the one automatic try is used, or a branch of the part is on the server. The app then never opens the PRs by itself.
const noTry = (t: Pick<TaskDto, "prs" | "steps">, p: TaskPartDto) =>
  !unpushed(t, p) || t.steps.some((s) => s.part === p.id && (s.kind === "push" || s.kind === "pr"));

// A part of a task with the grant that waits for its first PRs. opens: the app opens them by itself (PartWait.auto). Else text is the
// sentence of the server that says why the part waits for the click (TaskPartDto.grantHold), or the error of the failed opening. The hold
// comes first, because both can hold the same sentence. null: no grant, another wait, or nothing to say. others: the loop works on another
// part, and the app opens nothing until that work ends.
export function grantOf(t: TaskDto, p: TaskPartDto, others = false): { opens: boolean; text: string } | null {
  const wait = t.progress.waits.find((w) => w.part === p.id);
  if (t.settings.autoOpen !== true || (wait?.kind !== "open-pr" && wait?.kind !== "open-failed")) return null;
  const rows = partRows(t, p).filter((r) => !skipsPr(r));
  if (wait.auto) {
    const when = needsUser(t.blocked) ? " when the task goes on" : others ? " when the work on the other parts ends" : "";
    return { opens: true, text: `The app opens its ${rows.length > 1 ? "PRs" : "PR"} by itself${when}.` };
  }
  if (p.grantHold) {
    // Without new commits on the base, the page has no update button.
    const text = p.grantHold === GRANT_BASE && !movedBases(p).length ? GRANT_BASE_HERE : p.grantHold;
    // The server refuses the push, the checks, and a message while the loop works (pr.ts BUSY, loop.ts WORKING).
    return { opens: false, text: others ? `${text} You can do this when the work on the other parts ends.` : text };
  }
  const error = rows.find((r) => r.state === "failed")?.error;
  return error ? { opens: false, text: `The app could not open this PR: ${error}` } : null;
}

// pr-grant.md guard G1: the app opens nothing while a reason waits. The run slot and an armed usage limit end without the user.
const needsUser = (b: TaskBlocked | null) => b !== null && b.kind !== "slot" && !(b.kind === "usage" && b.armed);

// The line beside "Stop opening PRs by itself". null: no grant, or no part is left that the app can open by itself. Empty: the view of the
// shown part already says that the app opens its PR, the build waits for the user, or only parts are left that wait for the user. So only
// the button shows.
export function grantLine(t: TaskDto, part: TaskPartDto | null): string | null {
  if (t.settings.autoOpen !== true || (t.state !== "implementing" && t.state !== "ready" && t.state !== "stopped")) return null;
  const left = t.parts.filter(
    (p) => !p.adopted && (p.state === "planned" || p.state === "implementing" || p.state === "self_reviewed") && !noTry(t, p),
  );
  if (!left.length && !t.plan?.adding) return null;
  if (part && !t.working && grantOf(t, part)?.opens) return "";
  if (t.state === "stopped" || needsUser(t.blocked)) return "";
  // noReview: guard G12 holds this commit, also before the server sends the wait.
  const held = t.parts.filter(
    (p) =>
      t.progress.waits.some((w) => w.part === p.id && !w.auto && (w.kind === "open-pr" || w.kind === "open-failed")) ||
      (left.includes(p) && partRows(t, p).some((r) => r.noReview)),
  );
  if (left.every((p) => held.includes(p) || needsUser(p.blocked)) && !t.plan?.adding) return "";
  // How many repositories change is not known before the end of the build.
  const several = inTask(t).filter((r) => r.access === "edit").length > 1;
  const first = several ? "first PRs" : "first PR";
  if (!held.length)
    return t.parts.length > 1
      ? `The app opens the ${first} of each part by itself when the part is ready.`
      : `The app opens the PR${several ? " of each changed repository" : ""} by itself when your change is ready.`;
  // The status already says that the shown part waits.
  const named = held.filter((p) => p.id !== part?.id).map((p) => partRef(t, p));
  const wait = named.length ? `${upper(listText(named))} ${named.length === 1 ? "waits" : "wait"} for your click. ` : "";
  return `${wait}The app opens the ${first} of each other part by itself when the part is ready.`;
}

// The state of one row in "Push and open PRs". sentAt: the newest step ID when the user sent this row in the open dialog, else null. A
// sent row waits until a push or PR step of its repository ends after that step, so an old failure does not show again. A sent row
// whose changed submodule is not on the server waits for that submodule (pr-texts-per-repo.md section 2.3).
export type RowLook = { state: "waiting" | "running" | "open" | "failed"; text: string };
export function prRowLook(r: TaskPrDto, steps: readonly TaskStepDto[], sentAt: number | null): RowLook {
  if (r.running === "push") return { state: "running", text: "Pushing" };
  if (r.running === "pr") return { state: "running", text: "Opening the PR" };
  if (r.landed) return { state: "waiting", text: `${r.baseBranch} already has this change` };
  if (r.remotePr !== null) {
    const word = r.state === "merged" ? "merged" : r.state === "declined" ? "declined" : "open";
    return { state: "open", text: `PR #${r.remotePr} ${word}` };
  }
  const name = prName(r);
  const ended = (s: TaskStepDto) =>
    sentAt !== null &&
    s.id > sentAt &&
    s.item === name &&
    (s.kind === "push" || s.kind === "pr") &&
    s.state !== "running" &&
    s.state !== "waiting";
  if (sentAt !== null && !steps.some(ended)) return { state: "waiting", text: r.waits ? `Waits for ${r.waits}` : "Waiting" };
  // A failed row without a sentence was cut by an app end.
  if (r.state === "failed")
    return { state: "failed", text: r.error ? `Failed: ${r.error}` : `${r.pushed === r.head ? "PR" : "Push"} not confirmed` };
  if (r.state === "pushed") return { state: "waiting", text: "Pushed, no PR yet" };
  // spec.md AC-PRG42: an app end during a push ends its step without a note, and the server can hold the branch. A push of an earlier round
  // went to another branch (library-again.md).
  const round = r.earlier ? r.branch : undefined;
  const cut = steps.some(
    (s) =>
      s.part === r.part &&
      s.kind === "push" &&
      s.item === name &&
      s.detail.branch === round &&
      s.state === "failed" &&
      !s.detail.notes.length,
  );
  return { state: "waiting", text: r.pushed === null && cut ? "Push not confirmed" : "Not pushed" };
}

// A submodule pin that a row moves: the gitlink folder and its old and new commit (TaskDiffDto subs).
export type RowPin = { path: string; base: string; head: string };

// "3 files, 42 lines" of a row, or null before the first line count. pins: the submodules that the row moves, from the part diff;
// undefined before the diff comes. Lines do not count a gitlink (spec.md section 6.16.6), so a row whose only change is a pin names the
// pin instead of "0 files, 0 lines" (pr-texts-per-repo.md section 2.2).
export function rowSize(r: Pick<TaskPrDto, "files" | "lines">, pins?: readonly RowPin[]): string | null {
  const counts = [...(r.files === null ? [] : [plural(r.files, "file")]), ...(r.lines === null ? [] : [plural(r.lines, "line")])];
  if (r.files === 0 && pins === undefined) return null;
  if (!pins?.length || r.files === null) return counts.length ? counts.join(", ") : null;
  if (r.files === 0) return `Moves ${listText(pins.map((p) => `the ${p.path} pin (${p.base.slice(0, 7)}..${p.head.slice(0, 7)})`))}`;
  return `${counts.join(", ")}, and ${listText(pins.map((p) => `the ${p.path} pin`))}`;
}

// "PROJ/lib", or the folder of a submodule that maps to no repository of the forge.
export const repoName = (r: Pick<TaskRepoDto, "project" | "repo" | "path">) =>
  r.project && r.repo ? `${r.project}/${r.repo}` : (r.path ?? "the main repository");

// The repositories of the task, the main one first. A proposed or skipped row is no repository of the task.
export const inTask = (t: Pick<TaskDto, "repos">) => t.repos.filter((r) => r.role !== "added" || (r.proposal ?? "added") === "added");
export const proposals = (t: Pick<TaskDto, "repos">) => t.repos.filter((r) => r.role === "added" && r.proposal === "proposed");
// The plan screen lists the repositories with a base picker each when the task has more than one, or a proposal.
export const showRepos = (t: Pick<TaskDto, "repos">) => inTask(t).length > 1 || proposals(t).length > 0;

export const ACCESS_TEXT: Record<RepoAccess, string> = { edit: "Can change", read: "Read only", none: "Not available" };

export function roleText(r: Pick<TaskRepoDto, "role" | "path">): string {
  if (r.role === "main") return "Main repository";
  if (r.role === "added") return "Added repository";
  return r.path ? `Submodule at ${r.path}` : "Submodule";
}

// The base of each repository that the task changes (spec.md section 6.16.3). The plan approval sends them, and the server refuses a base
// that the plan was not written on. A task made before its rows has the main row 0, which the route does not take.
export function basePicks(t: Pick<TaskDto, "repos" | "targetBranch">): { taskRepo: number; branch: string }[] {
  return inTask(t).flatMap((r) => {
    const branch = r.role === "main" ? t.targetBranch : r.baseBranch;
    return r.id > 0 && r.access === "edit" && r.project && r.repo && branch ? [{ taskRepo: r.id, branch }] : [];
  });
}

export { rowStatus } from "../../shared/task-status";

// The state of a step in the Log tab. The checks of the tests step must fail (StepDetail.expectRed), so their red run is no failure. The
// red checks on the part base (StepDetail.baseline) are no failure of the task either.
export type StepLook = TaskStepDto["state"] | "expected" | "before";
export const stepLook = (s: Pick<TaskStepDto, "state" | "detail">): StepLook =>
  s.state === "failed" && s.detail.expectRed ? "expected" : s.state === "failed" && s.detail.baseline ? "before" : s.state;
export const STEP_TEXT: Record<StepLook, string> = {
  ok: "Done",
  failed: "Failed",
  expected: "Red as expected",
  before: "Red before this task",
  running: "Running",
  waiting: "Waiting",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

// spec.md section 6.8: the branch of a small task. A larger task gets more branches, and each one starts with <prefix><KEY>-.
export const plannedBranch = (prefix: string, t: Pick<TaskDto, "key" | "title">, size: TaskSize) =>
  size !== "large" ? branchName(prefix, t.key, { kind: "small", title: t.title }) : `${prefix}${t.key}-`;

// The branch prefix rule of the plan approval (branchPrefix in dto.ts, spec.md section 6.16.1), with its sentence.
export function prefixProblem(prefix: string): string | null {
  const r = branchPrefix.safeParse(prefix);
  return r.success ? null : (r.error.issues[0]?.message ?? "Invalid branch prefix.");
}

// spec.md sections 6.16.1 and 6.16.4: the branch picks of the plan screen. chip: a prefix of Settings > Tasks, or null for "Other…"
// with the free prefix other. existing: the choice for a planned name that exists on the server.
export type BranchPick = { chip: string | null; other: string; existing: "continue" | "new" };

// The first chip starts selected. A stored prefix of the task comes back, under "Other…" when the list no longer has it.
export function firstPick(stored: string | undefined, prefixes: string[]): BranchPick {
  if (stored && !prefixes.includes(stored)) return { chip: null, other: stored, existing: "continue" };
  return { chip: stored ?? prefixes[0] ?? null, other: "", existing: "continue" };
}

export const pickedPrefix = (p: BranchPick) => p.chip ?? p.other;

// Why no branch can have the planned name: a server branch or a branch rule. The plan approval refuses with the same sentence.
// "Start a new branch" takes a free suffix, so only a server branch above the name blocks it.
export const nameProblem = (d: BranchCheckDto, existing: BranchPick["existing"]) => {
  const found = d.exists.length > 0;
  if (d.blockedBy && !(found && existing === "new" && d.blockedBy.startsWith(`${d.name}/`)))
    return blockedBranch(d.name, d.blockedBy, d.blockedRepo, found);
  return d.ruled ? ruledBranch(d.name, d.ruled) : null;
};

// The branch part of the plan approval. existing goes only with a check of the picked prefix that found the name on the server.
// checked: the prefix of that check.
export function branchApproval(
  p: BranchPick,
  check: { checked: string | null; data: BranchCheckDto | undefined },
): { prefix: string; existing?: BranchPick["existing"] } | { problem: string } {
  const prefix = pickedPrefix(p);
  const problem = prefixProblem(prefix);
  if (problem) return { problem };
  const d = check.checked === prefix ? check.data : undefined;
  const blocked = d ? nameProblem(d, p.existing) : null;
  if (blocked) return { problem: blocked };
  const found = check.checked === prefix && !!check.data?.exists.length;
  return found ? { prefix, existing: p.existing } : { prefix };
}

// "<branch> already exists …": the main repository alone is "the server".
export const existsIn = (l: BranchCheckDto["exists"]) =>
  l.every((x) => x.taskRepo === null) ? "on the server" : `in ${listText(l.map((x) => `${x.project}/${x.repo}`))}`;

// spec.md section 6.16.3: the line under the branch list. text: the filter of that page.
export function branchNote(d: Pick<BranchSearchDto, "branches" | "more">, text: string): string | null {
  if (!d.branches.length) return text ? `No branch matches “${text}”.` : "The repository has no branches.";
  return d.more ? "Type to see more branches." : null;
}

// spec.md section 6.16.3: "Cannot read the branches of PROJ/repo. <reason>". The route sends that sentence; other errors get its start.
export const branchesError = (message: string, project: string, repo: string) =>
  message.startsWith("Cannot read the branches") ? message : `Cannot read the branches of ${project}/${repo}. ${message}`;

// The step strip of the server (stepStrip), with the current step: its index, or -1 for a failed or stopped task.
export const stripSteps = (t: Pick<TaskDto, "strip">) =>
  t.strip.steps.map((label, i) => ({ label, current: i === t.strip.current, done: i < t.strip.current }));

// ---------- Attachments of a task (spec.md section 6.17) ----------

// One attachment of the form or of the Attachments tab. kind: from the file bytes after the download, else from the listed type.
// why: the reason that it stays listed only, null when it has a box.
export type FileChoice = {
  id: string;
  filename: string;
  size: number;
  type: string | null;
  kind: "image" | "pdf" | "text" | "file";
  why: string | null;
  file: AttachmentDto | null;
};

export function fileChoices(attachments: AttachmentMeta[], files: AttachmentDto[]): FileChoice[] {
  return attachmentRows({ attachments, files }).map((r) => {
    const f = r.file;
    const kind = f ? (f.image ? "image" : f.pdf ? "pdf" : f.text ? "text" : "file") : (listedKind(r.type) ?? "file");
    // A row that the listing no longer names is a downloaded file, so its bytes decide too.
    const why = f ? fileOnly(f) : listedOnly({ mimeType: r.type, size: r.size });
    return { id: r.id, filename: r.filename, size: r.size, type: r.type, kind, why, file: f };
  });
}

// spec.md section 6.20.3: the files of one issue in the Attachments tab. summary: "" for a key that the task no longer lists.
export type FileGroup = { key: string; summary: string; rows: FileChoice[] };

// The groups of the Attachments tab: the parent first, then the sub-tasks in plan order, then the rest in tracker order. A group without
// files is left out. null: the task builds no sub-tasks, so the tab shows one list.
export function fileGroups(t: Pick<TaskDto, "key" | "title" | "attachments" | "files" | "subtasks" | "parts">): FileGroup[] | null {
  const subs = t.subtasks;
  if (!subs) return null;
  const planned = [...t.parts].sort((a, b) => a.ord - b.ord).flatMap((p) => p.keys);
  const stored = t.files.flatMap((f) => (f.issue ? [f.issue] : []));
  const keys = [...new Set([...planned, ...subs.map((s) => s.key), ...stored])].filter((k) => k !== t.key);
  const of = (key: string) => t.files.filter((f) => (f.issue ?? t.key) === key);
  const groups = [
    { key: t.key, summary: t.title, rows: fileChoices(t.attachments, of(t.key)) },
    ...keys.map((key) => {
      const s = subs.find((x) => x.key === key);
      return { key, summary: s?.summary ?? "", rows: fileChoices(s?.attachments ?? [], of(key)) };
    }),
  ];
  return groups.filter((g) => g.rows.length > 0);
}

// The boxes that start ticked in the form: every box when the setting askAttachments is off, else none.
export const firstPicks = (rows: FileChoice[], ask: boolean): string[] => (ask ? [] : rows.filter((r) => r.why === null).map((r) => r.id));

// The state line of a file in the Attachments tab.
export function fileChoiceState(r: FileChoice, runner: string): string {
  if (r.why) return r.why;
  if (!r.file) return "Not downloaded. A tick downloads it.";
  if (!r.file.include) return `Downloaded. ${runner} does not get it.`;
  return r.kind === "text" && r.file.size > RUN_TEXT_BYTES
    ? `${runner} gets it, cut at ${RUN_TEXT_BYTES / 1024} KB.`
    : `${runner} gets it in each step.`;
}

const KIND_TEXT = { image: "image", pdf: "PDF", text: "text", file: "file" } as const;
// "2 KB, image/png": the size and the type of a file.
export const fileMeta = (r: FileChoice) => `${sizeText(r.size)}, ${r.type ?? KIND_TEXT[r.kind]}`;

// ---------- The repository of the Build form (spec.md section 6.12) ----------

export type RepoChoice = { project: string; repo: string; key: string };
export const REPOS_SHOWN = 50;

// The known repositories (of the stored PRs and of the tasks) first, then the listed ones of the forge, each key once.
export function repoChoices(known: { project: string; repo: string }[], listed: { project: string; repo: string }[]): RepoChoice[] {
  const out = new Map<string, RepoChoice>();
  for (const r of [...known].sort((a, b) => `${a.project}/${a.repo}`.localeCompare(`${b.project}/${b.repo}`)).concat(listed)) {
    const key = `${r.project}/${r.repo}`;
    if (!out.has(key)) out.set(key, { project: r.project, repo: r.repo, key });
  }
  return [...out.values()];
}

// The choices whose key holds the text, case-insensitive, at most REPOS_SHOWN. more: the matches that the list leaves out.
export function repoMatches(choices: RepoChoice[], text: string): { items: RepoChoice[]; more: number } {
  const q = text.trim().toLowerCase();
  const all = q ? choices.filter((c) => c.key.toLowerCase().includes(q)) : choices;
  return { items: all.slice(0, REPOS_SHOWN), more: Math.max(0, all.length - REPOS_SHOWN) };
}

// ---------- The repository request of a step (docs/plans/review-v2/add-repo.md sections 3 N6 and 5.4) ----------

// The name of the runner means this repository: "PROJ/lib" or "lib", ignoring case.
const isNamed = (name: string, r: { project: string; repo: string }) =>
  [`${r.project}/${r.repo}`, r.repo].some((x) => x.toLowerCase() === name.trim().toLowerCase());

// The repository that the form fills: the only one of the writable list that the name means. complete: the list holds every match. A
// list that is not complete gives only a name with its project, because another project can have the same slug.
export function askedRepo(name: string, choices: RepoChoice[], complete: boolean): RepoChoice | null {
  const [one, other] = choices.filter((c) => isNamed(name, c));
  return one && !other && (complete || one.key.toLowerCase() === name.trim().toLowerCase()) ? one : null;
}

// The Log line of a request. An open request can have lapsed after Stop, so it names no wait.
export function repoAskLine(a: NonNullable<StepDetail["repoAsk"]>, runner: string): string {
  const asked = `${runner} asked for ${a.repo}.`;
  if (a.state === "refused") return `${asked} You went on without it.`;
  if (a.state === "open") return asked;
  const it = !a.project || !a.slug || isNamed(a.repo, { project: a.project, repo: a.slug });
  return it ? `${asked} You added it.` : `${asked} You added ${a.project}/${a.slug} instead.`;
}

// ---------- The workflow of the Build form (docs/plans/review-v2/writing-subagents.md R8) ----------

// The workflows that Build can pin (src/server/tasks/agents.ts PINNABLE). id "": App steps, and the request sends no workflow.
export const WORKFLOW_CHOICES = [
  { id: "", name: "App steps" },
  { id: "preset", name: "Lead and agents" },
];

// agents.ts presetAgents: rl-implementer, rl-implementer-strong, and rl-investigator use Opus. R1: build, fix, and message runs only.
export const workflowHelp = (id: string, runner: string) =>
  id
    ? `${runner} builds, fixes, and follows your instructions with agents that write files and run commands. Most agents use Opus, so a step can cost more.`
    : `${runner} builds, fixes, and follows your instructions itself.`;

// ---------- The note of a task (066_task_note.sql) ----------

export const noteHelp = (runner: string, tracker: string) =>
  `${runner} reads this note in every step of the task. Use it for rules that the ${tracker} task does not hold, for example: Read the ponytail skill first.`;
export const noteEditHelp = (runner: string) =>
  `${runner} reads the new note from the next step that starts. A running step keeps its note.`;
// A note longer than NOTE_FOLD characters, or with more than one line, starts folded in "Task setup" of the Task view.
export const NOTE_FOLD = 160;
export const noteFolds = (note: string) => note.length > NOTE_FOLD || note.includes("\n");
// PUT /api/tasks/:id/note refuses a closed task, so its header shows the note without the edit action.
export const noteEditable = (t: Pick<TaskDto, "state">) => t.state !== "done" && t.state !== "failed";

// ---------- Pick a base branch (spec.md section 6.16.7) ----------

// The repository whose base the pre-flight did not find, for the base picker under the status. null: no such reason.
export function goneBase(t: Pick<TaskDto, "blocked" | "repos" | "project" | "repo">) {
  const b = t.blocked?.kind === "preflight" ? t.blocked.base : undefined;
  if (!b || b.held) return null;
  const r = t.repos.find((x) => x.id === b.taskRepo);
  const project = r?.project ?? t.project;
  const repo = r?.repo ?? t.repo;
  return { taskRepo: b.taskRepo, branch: b.branch, project, repo, name: `${project}/${repo}` };
}

// ---------- Sub-tasks: one PR per sub-task (spec.md section 6.20) ----------

// tracker: the tracker name from meta. forge: the code host name from meta. UI code names no product.
export type SubOpts = { runner: string; forge: string; tracker: string; now: number; newest?: number | null; picks?: CommentPicks };

const FINAL = new Set<TaskPartDto["state"]>(["merged", "abandoned"]);
const WITH_PR = new Set<TaskPartDto["state"]>(["pr_open", "changes_requested", "approved"]);

// "ABC-12", or "ABC-15, ABC-16" for a part that builds two sub-tasks. A part without keys takes its label "ABC-10 (2 of 3)", as the
// server names it (tasks.ts partNames).
export const partName = (t: Pick<TaskDto, "key" | "parts">, p: Pick<TaskPartDto, "id" | "keys">) =>
  p.keys.length ? p.keys.join(", ") : partLabel(t, p);

// The PR title of a part, as the server writes it (pr.ts subtaskPrText), in the title format of the repository: {key} is "ABC-12", or
// "ABC-15, ABC-16" for two sub-tasks. {part} is "part 2 of 2" for a split sub-task, "plan" for the spec part, else empty. A task without
// sub-tasks: the task key and title.
export function prTitle(
  t: Pick<TaskDto, "key" | "title" | "parts" | "subtasks" | "size" | "settings" | "titleFormat">,
  p: Pick<TaskPartDto, "id" | "keys" | "title">,
) {
  const title = (key: string, part: string, text: string) => formatPrTitle(t.titleFormat, { key, part, title: text });
  if (!partsPlan(t)) return title(t.key, "", t.title);
  if (isSpec(t, p)) return title(t.key, "plan", p.title);
  const key = p.keys[0] ?? t.key;
  const twins = codeParts(t).filter((x) => (x.keys[0] ?? t.key) === key);
  if (p.keys.length > 1) return title(p.keys.join(", "), "", p.title);
  return title(key, twins.length > 1 ? `part ${twins.findIndex((x) => x.id === p.id) + 1} of ${twins.length}` : "", p.title);
}

// "ABC-12 (2 of 4)": the part k of n of the task (spec.md section 6.20.13). The spec part is "ABC-10 (plan)", and the one code part of a
// medium plan is "ABC-10", as the server names them (tasks.ts partNames, spec-pr-path.md section 4.7).
export function partLabel(t: Pick<TaskDto, "key" | "parts">, p: Pick<TaskPartDto, "id" | "keys">): string {
  if (isSpec(t, p)) return `${t.key} (plan)`;
  const parts = codeParts(t);
  if (parts.length === 1 && !p.keys.length) return t.key;
  return `${p.keys.length ? p.keys.join(", ") : t.key} (${parts.findIndex((x) => x.id === p.id) + 1} of ${parts.length})`;
}

const subOf = (t: Pick<TaskDto, "subtasks">, key: string | undefined) => t.subtasks?.find((s) => s.key === key) ?? null;
// The spec part of a spec PR (spec-pr-path.md section 3.1). The lookup by ID takes callers that pass only the ID and the keys.
const isSpec = (t: Pick<TaskDto, "parts">, p: Pick<TaskPartDto, "id">) => t.parts.some((x) => x.id === p.id && x.kind === "spec");
const lowerPart = (t: Pick<TaskDto, "parts">, p: Pick<TaskPartDto, "after">) =>
  p.after === null ? null : (t.parts.find((x) => x.id === p.after) ?? null);
// Each sub-task of the part is done in the tracker.
const doneInTracker = (t: Pick<TaskDto, "subtasks">, p: Pick<TaskPartDto, "keys">) =>
  p.keys.length > 0 && p.keys.every((k) => subOf(t, k)?.category === "done");

// loop.ts repoAsk: the part that asked takes no new repository after its PR ended.
export function takesRepo(t: Pick<TaskDto, "blocked" | "steps" | "parts">): boolean {
  const p = t.parts.find((x) => x.id === blockedPart(t)) ?? t.parts.at(-1);
  return !p || (p.state !== "merged" && p.state !== "declined" && !inLower(p));
}
// The part of a reason: the part that the reason names, else the part of its step.
export function blockedPart(t: Pick<TaskDto, "blocked" | "steps">): number | null {
  const b = t.blocked;
  if (!b) return null;
  return b.part ?? (b.step === null ? null : (t.steps.find((s) => s.id === b.step)?.part ?? null));
}

// spec.md section 6.25.6: the reason of a part, first or waiting in its row. A wait for the run slot holds no part.
const reasonOf = (t: TaskDto, p: TaskPartDto) =>
  p.blocked ?? (t.blocked && t.blocked.kind !== "slot" && blockedPart(t) === p.id ? t.blocked : null);

// The label of the part that holds the first reason, else the task key.
const firstLabel = (t: TaskDto) => {
  const p = t.parts.find((x) => x.id === blockedPart(t));
  return p ? partLabel(t, p) : t.key;
};
const goTo = (t: TaskDto, p: TaskPartDto | null | undefined): Action | null =>
  p ? { kind: "go-part", label: `Go to ${partLabel(t, p)}`, part: p.id } : null;
const goFirst = (t: TaskDto) =>
  goTo(
    t,
    t.parts.find((x) => x.id === blockedPart(t)),
  );
// The part that holds a planned part: schedule.ts heldBelow takes the lowest part below, because the PRs merge in that order.
function goHolder(t: TaskDto, p: TaskPartDto): Action | null {
  const below: TaskPartDto[] = [];
  for (let x = lowerPart(t, p); x && !below.includes(x); x = lowerPart(t, x)) below.unshift(x);
  const kind = p.waitKind === "pointer" ? "pointer" : "other-declined";
  return goTo(t, below.find((x) => partWait(partFacts(t, x, x.build))?.kind === kind) ?? below.at(-1));
}
// AC-WAR51: no part starts while a reason of another part waits for the user.
const waitsForFirst = (t: TaskDto, p: TaskPartDto) => !p.wait && needsUser(t.blocked) && blockedPart(t) !== p.id;

// spec.md section 6.25.6: the part label of a loop question in a task with sub-tasks, by the part of its step.
export function questionPart(
  t: Pick<TaskDto, "key" | "parts" | "steps" | "subtasks" | "size" | "settings">,
  q: TaskQuestionDto,
): string | null {
  if (!partsPlan(t) || q.source !== "loop") return null;
  const id = t.steps.find((s) => s.id === q.step)?.part;
  const p = t.parts.find((x) => x.id === id);
  return p ? partLabel(t, p) : null;
}

// spec.md section 6.20.13, the default focus, first match: the part of the reason; the part of the first wait, which the Tasks row names
// too; a part whose lower part merged or whose base moved; the part that the runner builds; the first part that waits for a review. Then
// the first part that is not merged or dropped, then the merged part whose other repositories go on, then the first part. The spec part
// (ord 0) comes first (spec-pr-path.md section 4.3).
export function defaultFocus(t: TaskDto): TaskPartDto | null {
  const parts = t.parts;
  const b = blockedPart(t);
  const wait = partWaits(parts.map((p) => partFacts(t, p, p.build)))[0];
  const tests: ((p: TaskPartDto) => boolean)[] = [
    (p) => p.id === b,
    (p) => p.id === wait?.part,
    (p) => p.lower !== null && !FINAL.has(p.state),
    (p) => movedBases(p).length > 0,
    (p) => p.state === "implementing",
    (p) => (p.state === "pr_open" || p.state === "changes_requested") && !p.away,
    (p) => !FINAL.has(p.state),
    (p) => goesOn(t, p),
  ];
  for (const f of tests) {
    const hit = parts.find(f);
    if (hit) return hit;
  }
  return parts[0] ?? null;
}

// One row of the sub-task list: one sentence and one actor (spec.md section 6.20.13). part: null for a sub-task without a part.
// action: the secondary action of the row. status: the tracker status of the first sub-task. hint: a tracker status that does not fit
// the PR, never a move. settle: a second action of a part whose change the target can have already (AC-PRG197), or the pointer
// button beside a failed PR.
export type SubRow = {
  id: string;
  part: TaskPartDto | null;
  key: string;
  summary: string;
  label: string;
  text: string;
  actor: string;
  action: Action | null;
  settle?: Action;
  status: string | null;
  hint: string | null;
};

// self-approved-plans.md section 5.1: a part of a plan without sub-tasks is no sub-task. spec-pr-path.md section 3.3: the drop of the spec
// part is "Build without a spec PR".
const dropOf = (t: Pick<TaskDto, "subtasks" | "parts">, p: Pick<TaskPartDto, "id">): Action => ({
  kind: "drop",
  label: isSpec(t, p) ? BUILD_WITHOUT : t.subtasks ? "Drop this sub-task" : "Drop this part",
});
export const BUILD_WITHOUT = "Build without a spec PR";
// spec.md section 6.36.1: the texts of the spec part.
const SPEC_READY = "The plan is ready for colleagues.";
const OPEN_SPEC: Action = { kind: "open-pr", label: "Open the spec PR…" };
const GO_SPEC = "Go to the spec PR";
const START_WITHOUT = "Start without approval";
// spec-pr-path.md section 3.3: the server drops a planned or declined part and skips an implementing or self_reviewed one (loop.ts drop,
// skip). null: the spec part takes neither now, or the part is no spec part.
export function withoutSpec(p: Pick<TaskPartDto, "id" | "kind" | "state">): Action | null {
  if (p.kind !== "spec") return null;
  if (p.state === "planned" || p.state === "declined") return { kind: "drop", label: BUILD_WITHOUT, part: p.id };
  if (p.state === "implementing" || p.state === "self_reviewed") return { kind: "skip", label: BUILD_WITHOUT, part: p.id };
  return null;
}
const trackerMove = (tracker: string): Action => ({ kind: "tracker-move", label: `Move in ${tracker}…` });

// merged-below.md, Texts T1, T2, T3, and T7: the PR of p merged into the branch of another part. T5 when the PR of that part is declined.
function awayText(t: TaskDto, p: TaskPartDto, a: NonNullable<TaskPartDto["away"]>, forge = ""): string {
  const name = partName(t, p);
  const to = t.targetBranch;
  const at = `PR #${a.pr} merged into ${a.into}`;
  const lower = holderOf(t, p);
  // AC-PRG195: a revert in that branch.
  const undone = a.reverted ? ` Commit ${a.reverted.slice(0, 12)} in that branch took the change out again.` : "";
  const gone = `${at}, but ${to} does not have ${name}.${undone}`;
  // No PR of a done task or of a dropped part brings the code to the target.
  if (t.state === "done" || lower?.state === "abandoned") return a.state === "gone" ? gone : `${at}, the branch of ${a.lower}.${undone}`;
  if (a.state === "checks") return `${at}. The app checks whether ${to} has it.`;
  if (a.loop)
    return `${at}, and the PRs of these parts merged into each other.${undone} Merge ${p.branch} into ${to} on ${forge}, then move ${name} to ${to}.`;
  if (a.state === "waits") {
    const inside = lower && insideText(t, lower, forge);
    if (inside) return `${inside}${undone}`;
    const next = undone
      ? `${undone} Revert that commit there${p.adopted ? "" : `, or move ${name} to ${to} after ${a.lower} merges`}.`
      : ` ${to} gets it when ${a.lower} merges.`;
    return `${at}, the branch of ${a.lower}.${next}`;
  }
  return p.adopted
    ? `${gone} ${undone && "Revert that commit there. "}Open a PR from ${a.into} to ${to} on ${forge}. When ${to} has the change, drop ${name} here.`
    : `${gone} Move ${name} to ${to}, then open a new PR.`;
}
// The part whose branch took the PR of p.
const holderOf = (t: Pick<TaskDto, "parts">, p: TaskPartDto) => t.parts.find((x) => x.id !== p.id && x.branch === p.away?.into) ?? null;
// T5: p is declined while its branch holds the code of another part. The server then refuses the drop (loop.ts upperOf). null: no such part.
function insideText(t: TaskDto, p: TaskPartDto, forge: string): string | null {
  const inside = p.state === "declined" && !p.away ? t.parts.find((x) => holderOf(t, x)?.id === p.id) : undefined;
  if (!inside) return null;
  return `${partName(t, inside)} merged into ${p.branch}, but the PR of ${partName(t, p)} is declined. Open that PR again on ${forge}, or finish the task.`;
}
function awayRow(t: TaskDto, p: TaskPartDto, a: NonNullable<TaskPartDto["away"]>, o: SubOpts): Pick<SubRow, "text" | "actor" | "action"> {
  const text = awayText(t, p, a, o.forge);
  const row = (actor: string, action: Action | null = null) => ({ text, actor, action });
  if (t.state === "done") return row("No one");
  if (a.state === "checks") return row("The app");
  const lower = holderOf(t, p);
  if (a.state === "waits" && !a.loop) {
    if (lower && WITH_PR.has(lower.state))
      return row(lower.state === "approved" ? "The merger" : lower.waiting.length ? listText(lower.waiting) : "Reviewers");
    return row(lower?.state === "implementing" ? o.runner : "You");
  }
  if (p.adopted) return row("You", p.state === "declined" ? dropOf(t, p) : null);
  return row("You", awayNext(t, p)?.action ?? null);
}
// The way to the target: the update when it is needed, then the move. null: the part still has its old PR, and the next sync cycle takes it.
// AC-PRG198: only the move ends a loop.
const awayNext = (t: TaskDto, p: TaskPartDto) => {
  if (p.away?.loop) return { status: "", action: moveTo(t, p) };
  return p.state !== "self_reviewed" ? null : (lowerAction(t, p) ?? { status: "", action: moveTo(t, p) });
};
const moveTo = (t: TaskDto, p: TaskPartDto): Action => ({ kind: "move", label: `Move ${partName(t, p)} to ${t.targetBranch}` });

// loop.ts skip and upperOf: "Skip this part" for a part whose PR step can refuse for good (AC-PRG164). A started part on top of it, or a
// part inside its branch, holds it. AC-PRG262: the drop of a declined part asks for the skip of each built part above it (loop.ts upperOf).
function skipOf(t: TaskDto, p: TaskPartDto): Action[] {
  const failed = t.prs.some((r) => r.part === p.id && r.role === "main" && r.state === "failed");
  const own = partRows(t, p);
  const unchanged = own.length > 0 && own.every(noChange);
  const below = (x: TaskPartDto) => t.parts.find((l) => l.id === x.after && l.branch === x.baseBranch && l.kind !== "spec");
  const onDeclined = (x: TaskPartDto): boolean => {
    const l = below(x);
    return !!l && (l.state === "declined" || onDeclined(l));
  };
  if (p.state !== "self_reviewed" || p.kind === "spec" || (p.pushed === null && !failed && !unchanged && !onDeclined(p))) return [];
  const started = (x: TaskPartDto) => x.state !== "planned" && !FINAL.has(x.state);
  const held = t.parts.some((x) => (x.after === p.id && x.baseBranch === p.branch && started(x)) || holderOf(t, x)?.id === p.id);
  return held ? [] : [{ kind: "skip", label: "Skip this part", part: p.id }];
}

// The sentence, the actor, and the row action of a part (spec.md section 6.20.13 table).
function partRow(t: TaskDto, p: TaskPartDto, o: SubOpts): Pick<SubRow, "text" | "actor" | "action"> {
  const R = o.runner;
  const name = partName(t, p);
  const who = p.waiting.length ? listText(p.waiting) : null;
  const spec = p.kind === "spec";
  const goPr: Action = { kind: "go-pr", label: spec ? GO_SPEC : "Go to the PR" };
  const drop = dropOf(t, p);
  // spec-pr-path.md SP-4: the reason of the changed parts holds the spec part in each built state.
  const moved = spec ? reasonOf(t, p) : null;
  if (moved?.kind === "error" && moved.cause === "plan_parts")
    return { text: moved.text, actor: "You", action: withoutSpec(p) ?? (WITH_PR.has(p.state) ? goPr : null) };
  const wants = reasonOf(t, p) ? undefined : partWait(partFacts(t, p, p.build))?.kind;
  if (wants === "theirs" && !inLower(p)) return { text: theirText(t, p), actor: "You", action: rewroteText(t, p) ? null : GET_COMMITS };
  if (p.away) return awayRow(t, p, p.away, o);
  if (wants === "base") return { text: pickedText(p, partRows(t, p)) ?? "", actor: "You", action: updateFrom(p) };
  if (p.lower !== null && !FINAL.has(p.state) && p.state !== "planned")
    return {
      text: `${p.lower.key} merged. Move ${name} to ${t.targetBranch}.`,
      actor: "You",
      action: lowerAction(t, p)?.action ?? null,
    };
  const hold = (wants === "uncommitted" || !wants) && !goesOn(t, p) && !reasonOf(t, p) && !partStep(t, p.id) ? endHold(t, p) : null;
  if (hold)
    return {
      text: `${p.state === "merged" ? "Merged. " : ""}${hold.text}`,
      actor: hold.kind === "uncommitted" ? "You" : "The app",
      action: null,
    };
  if (wants === "other-declined") return { text: reopenText(t, p, R), actor: "You", action: { kind: "tell", label: `Tell ${R}` } };
  // library-again.md section 2: the list says the same as the Task view.
  // A part whose main PR failed stays self_reviewed while the PR of another repository is open or merged.
  if ((WITH_PR.has(p.state) || (p.state === "self_reviewed" && anyPr(t, p))) && !p.adopted) {
    const all = partRows(t, p);
    const you = (text: string, action: Action) => ({ text, actor: "You", action });
    if (wants === "late-pr") return you(lateStatus(all), openLate(latePrs(all.filter((r) => !skipsPr(r)))));
    const failed = failedPrs(all);
    const sub = pointerRow(all);
    if (wants === "open-failed")
      return {
        ...you([failedStatus(all), failed.find((r) => r.error)?.error].filter(Boolean).join(" "), retryPrs(failed)),
        ...(sub && { settle: pointAt(t, sub) }),
      };
    if (wants === "pointer" && sub) return you([pointerStatus(t, all, sub), sub.error].filter(Boolean).join(" "), pointAt(t, sub));
    const again = againText(all);
    if (again && (!wants || wants === "push")) return { text: again, actor: "The app", action: goPr };
  }
  switch (p.state) {
    case "planned": {
      if (doneInTracker(t, p)) return { text: `Done in ${o.tracker}.`, actor: "No one", action: drop };
      if (p.keys.some((k) => subOf(t, k)?.removed != null))
        return { text: `Removed in ${o.tracker}.`, actor: "You", action: { kind: "drop", label: "Drop" } };
      if (spec) return { text: "The app adds the plan files next.", actor: "The app", action: drop };
      const lower = lowerPart(t, p);
      if (waitsForFirst(t, p)) return { text: `Waits until you act on ${firstLabel(t)}.`, actor: "You", action: null };
      const text = p.wait ?? `${R} builds it next.`;
      if (lower?.state === "declined") return { text, actor: "You", action: drop };
      if (lower?.away) return { text, actor: awayRow(t, lower, lower.away, o).actor, action: null };
      const lowerWho = lower?.waiting.length ? listText(lower.waiting) : "Reviewers";
      if (lower && p.start === "merge" && !FINAL.has(lower.state)) return { text, actor: lowerWho, action: null };
      if (p.waitKind === "declined" || p.waitKind === "pointer") return { text, actor: "You", action: null };
      if (lower && p.waitKind === "review" && !lower.gate?.pass)
        return { text, actor: lowerWho, action: { kind: "start-now", label: lower.kind === "spec" ? START_WITHOUT : "Start now" } };
      if (codeParts(t).some((x) => x.state === "implementing")) return { text, actor: R, action: null };
      return { text, actor: p.wait ? "Reviewers" : R, action: null };
    }
    case "implementing": {
      const reason = reasonOf(t, p);
      if (reason?.kind === "held") return { text: "On hold. Its work is kept.", actor: "You", action: null };
      if (reason?.kind === "usage") return { text: usageStatus(reason, R, o.now), actor: reason.armed ? "The app" : "You", action: null };
      if (reason) return { text: reason.text, actor: "You", action: withoutSpec(p) };
      const s = partStep(t, p.id);
      const work = s && workText(t, s, R);
      if (spec && !work) return { text: "The app adds the plan files.", actor: "The app", action: null };
      return { text: work || `${R} builds it.`, actor: s && work && APP_AT.has(rowPhase(s)) ? "The app" : R, action: null };
    }
    case "self_reviewed": {
      // The server refuses the click while the part has a reason (pr.ts ready).
      const reason = reasonOf(t, p);
      if (reason && needsUser(reason)) return { text: reason.text, actor: "You", action: withoutSpec(p) };
      if (wants === "no-change") return { text: "There is no change to push.", actor: "You", action: skipOf(t, p)[0] ?? null };
      const auto = grantOf(t, p, t.working);
      const ready = spec ? SPEC_READY : "Ready.";
      if (auto?.opens) return { text: `${ready} ${auto.text}`, actor: "The app", action: null };
      return {
        text: auto ? `${ready} ${auto.text}` : spec ? SPEC_READY : "Ready. Push it and open its PR.",
        actor: "You",
        action: spec ? OPEN_SPEC : { kind: "open-pr", label: OPEN_PR },
      };
    }
    case "pr_open":
      if (p.adopted) return { text: `In review outside the app: PR #${p.remotePr}.`, actor: who ?? "Reviewers", action: goPr };
      return { text: who ? `In review by ${who}.` : "In review.", actor: who ?? "Reviewers", action: goPr };
    case "changes_requested":
      if (p.adopted) return { text: changesText(p), actor: "The PR author", action: goPr };
      return { text: changesText(p), actor: "You", action: { kind: "tell", label: `Tell ${R}` } };
    case "approved": {
      // Builds do not hold the part gate, so the merger reads their state here. The spec PR reads no build.
      const state = spec ? null : p.build?.state;
      const ci = state === "failed" ? " A build failed." : state === "running" ? " A build runs." : "";
      return { text: `Approved.${ci} Waits for the merge.`, actor: "The merger", action: goPr };
    }
    case "merged": {
      if (!goesOn(t, p)) return { text: "Merged.", actor: "No one", action: null };
      const { text, primary, needsYou } = otherWait(t, p);
      return { text: `${mainMerged(t, p)} ${text}`, actor: needsYou ? "You" : "Reviewers", action: primary };
    }
    case "declined": {
      const inside = insideText(t, p, o.forge);
      if (inside) return { text: inside, actor: "You", action: p.remotePr === null ? null : goPr };
      return { text: p.adopted ? "Declined outside the app." : "Declined.", actor: "You", action: drop };
    }
    case "abandoned":
      return { text: "Dropped.", actor: "No one", action: null };
  }
}

// spec.md section 6.20.9: the row hints. They say what does not fit and never move anything.
function rowHint(p: TaskPartDto, sub: SubtaskDto | null, tracker: string): string | null {
  if (!sub?.status || p.away) return null;
  if (sub.category === "new" && WITH_PR.has(p.state)) return `${tracker} says ${sub.status}, but the PR is open.`;
  if (p.state === "merged" && sub.category !== "done") return `The PR merged. ${tracker} says ${sub.status}.`;
  return null;
}

// The rows in tracker order: each part at its first sub-task, then each sub-task that no part builds. A part that names no listed
// sub-task comes last. The spec part names no sub-task, and its ord 0 puts it first (spec-pr-path.md section 3.1).
export function subtaskRows(t: TaskDto, o: SubOpts): SubRow[] {
  const parts = t.parts;
  const out: SubRow[] = [];
  const seen = new Set<number>();
  const add = (p: TaskPartDto) => {
    seen.add(p.id);
    const sub = subOf(t, p.keys[0]);
    out.push({
      id: `part-${p.id}`,
      part: p,
      key: partName(t, p),
      summary: sub?.summary ?? p.title,
      label: partLabel(t, p),
      ...partRow(t, p, o),
      ...(p.canSettle &&
        !p.blocked &&
        !partStep(t, p.id) &&
        (t.state === "implementing" || t.state === "ready") && { settle: moveTo(t, p) }),
      status: sub?.status ?? null,
      hint: rowHint(p, sub, o.tracker),
    });
  };
  for (const s of t.subtasks ?? []) {
    const own = parts.filter((p) => !seen.has(p.id) && p.keys[0] === s.key);
    for (const p of own) add(p);
    if (own.length || parts.some((p) => p.keys.includes(s.key))) continue;
    const row = { id: `sub-${s.key}`, part: null, key: s.key, summary: s.summary, label: s.key, status: s.status, hint: null };
    if (s.category === "done") out.push({ ...row, text: `Done in ${o.tracker}.`, actor: "No one", action: null });
    else if (s.removed !== null) out.push({ ...row, text: `Removed in ${o.tracker}.`, actor: "No one", action: null });
    else if (s.added !== null && t.plan?.adding && livePlan(t).some((x) => x.keys.includes(s.key)))
      out.push({ ...row, text: `${o.runner} planned ${s.key}. Approve the changed plan.`, actor: "You", action: null });
    else if (s.added !== null)
      out.push({ ...row, text: `${s.key} is new in ${o.tracker}.`, actor: "You", action: { kind: "add-plan", label: "Add to plan" } });
    else out.push({ ...row, text: `${o.runner} planned no PR for ${s.key}.`, actor: "No one", action: null });
  }
  for (const p of parts) if (!seen.has(p.id)) add(p);
  return out;
}

// spec.md section 6.20.9: the parent row hint, when every part merged or was dropped.
export function parentHint(t: TaskDto, tracker: string): string | null {
  const parts = codeParts(t);
  if (!parts.length || !parts.every((p) => FINAL.has(p.state)) || !parts.some((p) => p.state === "merged")) return null;
  if (parts.some((p) => p.away || goesOn(t, p))) return null;
  return `All sub-tasks merged. ${tracker} says ${t.issueStatus ?? "an unknown status"} for ${t.key}.`;
}

// spec.md sections 6.10 and 6.20.6: the confirm of "Start now" of a part that waits for a review of its lower part. A part on the spec
// part starts without the approval of the plan.
export function startNowConfirm(t: TaskDto, p: TaskPartDto): { title: string; text: string; confirm: string } {
  const name = partName(t, p);
  const lower = t.parts.find((x) => x.id === p.after);
  if (lower?.kind === "spec")
    return {
      title: `Start ${name} without approval?`,
      text: "Colleagues have not approved the spec yet. Start building anyway?",
      confirm: START_WITHOUT,
    };
  return {
    title: `Start ${name} now?`,
    text: `Colleagues have not approved ${lower ? partName(t, lower) : `the ${t.subtasks ? "sub-task" : "part"} below`} yet. Start ${name} anyway?`,
    confirm: "Start now",
  };
}

// spec.md section 6.36.1: the confirm of "Build without a spec PR". Code part 1 then builds on the target (spec-pr-path.md 4.4).
export const WITHOUT_SPEC_CONFIRM = {
  title: "Build without the spec PR?",
  text: "Colleagues will not review the plan.",
  confirm: BUILD_WITHOUT,
} as const;

// spec-pr-path.md SP-6 (user answer 2026-12-12): code part 1 on a declined spec part has an open PR on the spec branch. The drop then also
// moves that PR to the target (loop.ts prOnSpec), so the confirm names the PR and both branches, and the drop sends move true. The approval
// reset follows BSERV-12623 and is not verified on the server.
export function withoutSpecConfirm(
  t: TaskDto,
  p: TaskPartDto,
  forge: string,
): { title: string; text: string; confirm: string; move?: true } {
  const code =
    p.kind === "spec" && p.state === "declined"
      ? t.parts.find((x) => x.after === p.id && x.baseBranch === p.branch && x.remotePr !== null && !x.adopted && WITH_PR.has(x.state))
      : undefined;
  if (!code) return WITHOUT_SPEC_CONFIRM;
  const to = t.targetBranch;
  return {
    title: WITHOUT_SPEC_CONFIRM.title,
    text: `Move PR #${code.remotePr} of ${partName(t, code)} from ${p.branch} to ${to}? ${forge} can remove its approvals. The PR then also holds the plan commit. Colleagues will not review the plan.`,
    confirm: `Move to ${to}`,
    move: true,
  };
}

// spec.md section 6.20.10: what a part whose lower part merged needs next. A squash or another merge needs the update first. A pushed
// update goes to the server with the move.
export function lowerAction(t: TaskDto, p: TaskPartDto): { status: string; action: Action | null } | null {
  const lower = p.lower;
  if (!lower) return null;
  const name = partName(t, p);
  const base = t.targetBranch;
  // AC-PRG165: a picked base needs the update after a merge commit too.
  const picked = p.bases.some((b) => b.changed);
  if (picked || (lower.how !== "merge" && p.bases.some((b) => b.newCommits > 0))) {
    const from = picked ? baseLabel(movedBases(p).map((b) => b.branch)) : base;
    if (getStopped(t))
      return { status: `${lower.key} merged. Act on ${firstLabel(t)} first. Then update ${name} from ${from}.`, action: null };
    return { status: `${lower.key} merged. Update ${name} from ${from} first.`, action: { kind: "update", label: `Update from ${from}` } };
  }
  if (p.remotePr !== null && ahead(p))
    return {
      status: `${name} is up to date with ${base}. Push it and move its PR to ${base}.`,
      action: { kind: "push-move", label: `Push and move to ${base}` },
    };
  return { status: `${lower.key} merged. ${name} must point to ${base} now.`, action: moveTo(t, p) };
}

// The line of how the lower part merged (spec.md section 6.20.10).
export function lowerHow(t: TaskDto, p: TaskPartDto, forge: string): string | null {
  const lower = p.lower;
  if (!lower) return null;
  const name = partName(t, p);
  if (lower.how === "merge") return `${lower.key} merged with a merge commit, so ${name} needs no git work.`;
  if (lower.how === "squash")
    return `${forge} squashed ${lower.key} into one commit. The update records the squash, so the PR shows only the changes of ${name}.`;
  return `${forge} merged ${lower.key} in a way that the app cannot match. The update merges ${t.targetBranch}, and conflicts can come up.`;
}

// spec.md section 6.20.1: "ABC-10 has 4 sub-tasks: 2 open, 1 in progress, 1 done." The words follow the status category of the tracker.
const CATEGORY_TEXT = { new: "open", indeterminate: "in progress", done: "done" } as const;
export function subtaskCount(key: string, list: { category: SubtaskDto["category"] }[]): string {
  const parts = (["new", "indeterminate", "done"] as const).flatMap((c) => {
    const n = list.filter((s) => s.category === c).length;
    return n ? [`${n} ${CATEGORY_TEXT[c]}`] : [];
  });
  const other = list.filter((s) => s.category === null).length;
  if (other) parts.push(`${other} with an unknown status`);
  return `${key} has ${plural(list.length, "sub-task")}: ${parts.join(", ")}.`;
}

// spec.md section 6.20.5: "The plan is ready: 4 sub-tasks, 2 to build, about 600 changed lines."
export function subPlanSentence(t: TaskDto): string {
  const n = t.subtasks?.length ?? 0;
  const build = livePlan(t).length;
  const lines = t.estimate ? `, about ${t.estimate.lines.toLocaleString("en-US")} changed lines` : "";
  return `The plan is ready: ${plural(n, "sub-task")}, ${build} to build${lines}.`;
}

// spec.md section 6.20.14: "The changed plan is ready: 1 new sub-task, about 120 changed lines."
export function addPlanSentence(t: TaskDto): string {
  const live = livePlan(t);
  const keys = new Set(live.flatMap((s) => s.keys));
  const lines = live.reduce((n, s) => n + (s.lines ?? 0), 0);
  const tail = lines ? `, about ${lines.toLocaleString("en-US")} changed lines` : "";
  return keys.size
    ? `The changed plan is ready: ${plural(keys.size, "new sub-task")}${tail}.`
    : "The changed plan adds no sub-task. Approve it to close it.";
}

// The Task view of a task with sub-tasks: the status and the one primary button of the focused part (spec.md section 6.20.13).
// focus: the part that the user picked, else the default focus.
export function subtaskView(t: TaskDto, focus: TaskPartDto | null, o: SubOpts): TaskView {
  const read: Action = { kind: "tracker-read", label: `Read ${o.tracker} again` };
  if (t.state === "spec_draft") {
    const v = taskView(t, o);
    if (v.primary?.kind !== "approve") return v;
    return {
      ...v,
      status: subPlanSentence(t),
      more: [{ kind: "edit-plan", label: "Edit" }, read, STOP],
    };
  }
  // ps4-plan.md section 2.6: a held part keeps its On hold row in a stopped task too.
  const shown = focus ?? defaultFocus(t);
  if (t.state === "stopped" && shown?.blocked?.kind === "held") return heldView(t, shown);
  if (t.state !== "implementing" && t.state !== "ready") return taskView(t, o);
  // spec.md section 6.20.14: the changed plan of "Add to plan" waits for the approval before a new part starts.
  if (t.plan?.adding)
    return {
      status: addPlanSentence(t),
      detail: null,
      lines: [],
      needsYou: true,
      running: false,
      primary: { kind: "approve", label: "Approve the changed plan" },
      more: [read],
      screen: "plan",
    };
  const p = shown;
  if (!p) return taskView(t, o);
  const v = partView(t, p, o, read);
  return p.kind === "spec" ? specView(t, p, v, o.forge) : v;
}

const beforeStop = (more: Action[], a: Action): Action[] => {
  const at = more.findIndex((x) => x.kind === "stop");
  return at < 0 ? [...more, a] : [...more.slice(0, at), a, ...more.slice(at)];
};

// The label of the fix button of the own review points. picked: the ticked points, fewer than all when the user leaves some out.
export const fixPointsLabel = (all: number, picked = all) =>
  picked < all ? `Fix selected (${picked})` : all === 1 ? "Fix the point" : `Fix all (${all})`;
// spec.md AC-PRG295 to AC-PRG298: the points of the own review that stay to read beside a PR. The screen "ready" lists them with "Fix all".
export function leftPoints(t: Pick<TaskDto, "state">, part: TaskPartDto | null, screen: Screen): TaskPointDto[] {
  if (!part || t.state === "done" || part.away) return [];
  return WITH_PR.has(part.state) || screen === "pr" ? part.points : [];
}

// spec-pr-path.md sections 3.3 and 7: the view of the spec part, from the view of a code part in its state. The words name the plan.
// "Build without a spec PR" shows where the server drops or skips the part, and "Start without approval" starts code part 1 while
// colleagues review. Stop stays, so a task that waits for its spec PR can stop and close (Q8). "Open the PR again" of a declined spec PR
// has no route, so Build without a spec PR is the primary there.
function specView(t: TaskDto, p: TaskPartDto, v: TaskView, forge: string): TaskView {
  const relabel = (a: Action): Action =>
    a.kind === "go-pr" ? { ...a, label: GO_SPEC } : a.kind === "drop" || a.kind === "skip" ? { ...a, label: BUILD_WITHOUT } : a;
  let primary = v.primary && relabel(v.primary);
  let status = v.status;
  // The own review points of the code are no work of the plan.
  let more = v.more.filter((a) => a.kind !== "fix-points").map(relabel);
  if (primary?.kind === "open-pr") {
    primary = OPEN_SPEC;
    status = SPEC_READY;
  }
  // The app opens the spec PR by itself.
  if (primary === null && more.some((a) => a.kind === "open-pr")) {
    more = more.map((a) => (a.kind === "open-pr" ? OPEN_SPEC : a));
    status = `${SPEC_READY} The app opens the spec PR by itself.`;
  }
  const without = withoutSpec(p);
  // spec-pr-path.md SP-4: the target changed the parts of the plan. Continue answers 409 (loop.ts formOf). An open spec PR takes no
  // drop or skip (section 3.3), so the user declines it in the forge first.
  if (t.blocked?.kind === "error" && t.blocked.cause === "plan_parts" && blockedPart(t) === p.id) {
    const open = WITH_PR.has(p.state);
    const first: Action = without ?? (open ? { kind: "go-pr", label: GO_SPEC } : STOP);
    return {
      ...v,
      detail: open ? `Decline the spec PR in ${forge} first. Then build without it.` : v.detail,
      primary: first,
      more: [...more.filter((a) => a.kind === "see-why"), ...(first === STOP ? [] : [STOP])],
    };
  }
  // A reason in the row of the part waits behind the first reason (spec.md section 6.25.6). The server skips no part while it runs.
  if (without && !v.running && !p.blocked && ![primary, ...more].some((a) => a?.kind === without.kind)) more = beforeStop(more, without);
  if (p.state === "declined" && primary === null) {
    primary = more.find((a) => a.kind === "drop") ?? null;
    more = more.filter((a) => a.kind !== "drop");
  }
  if ((WITH_PR.has(p.state) || p.state === "declined") && !more.some((a) => a.kind === "stop")) more = [...more, STOP];
  if (WITH_PR.has(p.state)) {
    const code = t.parts.find((x) => x.after === p.id && x.state === "planned" && x.start === ON_TOP);
    if (code && p.state !== "approved" && !p.gate?.pass)
      more = beforeStop(more, { kind: "start-now", label: START_WITHOUT, part: code.id });
    // The plain wait of a PR with no comments, pushes, or updates.
    if (p.state === "pr_open" && primary?.kind === "go-pr" && !v.needsYou) {
      const why = p.gate && !p.gate.pass ? ` ${p.gate.why}` : p.waiting.length ? ` Waiting for ${waitingFor(p.waiting)}.` : "";
      status = `Colleagues review the plan as a PR.${why}`;
    }
  }
  return { ...v, status, primary, more };
}

// The view of the focused part p of a parts plan.
function partView(t: TaskDto, p: TaskPartDto, o: SubOpts, read: Action): TaskView {
  const name = partLabel(t, p);
  // A stack plan has no tracker items (self-approved-plans.md section 5.1).
  const extra = t.subtasks ? [trackerMove(o.tracker), read] : [];
  const withExtra = (v: TaskView): TaskView => ({ ...v, more: [...v.more.filter((a) => a.kind !== "finish"), ...extra] });
  // The task stays in implementing while another part builds or waits. The view of a part with a PR reads like a task in ready, and
  // the loop work on another part is not the work of this part.
  const run = runningStep(t);
  const narrow: TaskDto = {
    ...t,
    working: t.working && (run ? run.part === p.id : p.state === "implementing"),
    // The open row of another part is no work of this part, and the working rows name this part.
    steps: t.steps.filter((s) => s.part === p.id || (s.state !== "running" && s.state !== "waiting")),
    parts: [p],
    bases: p.bases,
    prs: t.prs.filter((r) => r.part === p.id),
    // AC-WAR44: the reason of a PR click of another part does not stop this part.
    blocked: clickReason(t.blocked) && t.blocked.part !== p.id ? null : t.blocked,
  };
  // codeParts leaves out the spec part, so the view of the spec part names it as its part.
  const own = { ...o, name, others: t.working && !narrow.working, skip: skipOf(t, p)[0], ...(p.kind === "spec" && { part: p }) };
  const base = { detail: leftNote(narrow), lines: [], needsYou: false, running: false } satisfies Partial<TaskView>;
  const goPr: Action = { kind: "go-pr", label: "Go to the PR" };
  const drop = dropOf(t, p);
  const b = t.blocked;
  const bp = blockedPart(t);
  if (p.blocked?.kind === "held") return withExtra(heldView(t, p));
  // spec.md section 6.25.6: the reason that waits in the part row. The user acts on the first reason first.
  if (p.blocked)
    return {
      ...base,
      status: p.blocked.kind === "usage" ? usageStatus(p.blocked, o.runner, o.now) : p.blocked.text,
      detail: `Act on ${firstLabel(t)} first.`,
      primary: goFirst(t),
      more: [...(p.blocked.step !== null ? [{ kind: "see-why", label: "See why" } as const] : []), STOP],
      screen: "build",
      needsYou: true,
    };
  if (b && (bp === p.id || bp === null)) {
    return withExtra(taskView(narrow, own));
  }
  // A message that waits behind the reason of another part does not run, so this part waits too (spec.md section 6.25.6).
  if (run && run.part === p.id && !(b && unstarted(run))) return withExtra(taskView(narrow, own));
  const wants = partWait(partFacts(t, p, p.build))?.kind;
  // The part can still be merged from an older version (merged-below.md rule 8), so this row comes before its state.
  if (p.away && (inLower(p) || wants !== "theirs")) {
    const gone = p.away.state === "gone" || p.away.loop === true;
    const next = gone && !p.adopted ? awayNext(t, p) : null;
    const how = lowerHow(t, p, o.forge);
    const holder = holderOf(t, p);
    const declinedHolder = holder?.state === "declined";
    return {
      ...base,
      status: `${name}: ${awayText(t, p, p.away, o.forge)}`,
      detail: next && (next.action?.kind === "move" ? how : [next.status, how].filter(Boolean).join(" ")),
      primary: next?.action ?? (declinedHolder ? goTo(t, holder) : null),
      more: [
        ...(next ? [{ kind: "show-diff", label: "Show the diff" } as const] : []),
        ...(p.remotePr !== null ? [goPr] : []),
        ...skipOf(t, p),
        ...(gone && p.adopted && p.state === "declined" ? [drop] : []),
        ...extra,
      ],
      screen: next && p.remotePr === null ? "ready" : "pr",
      needsYou: gone || declinedHolder,
    };
  }
  const hold = endHold(t, p);
  switch (p.state) {
    case "planned": {
      const row = partRow(t, p, o);
      const acts = [...(row.action && row.action.kind !== "drop" ? [row.action] : []), drop];
      const needsYou = p.waitKind === "declined" || p.waitKind === "pointer";
      const primary = !row.action && waitsForFirst(t, p) ? goFirst(t) : needsYou ? goHolder(t, p) : null;
      return { ...base, status: `${name}: ${row.text}`, primary, more: [...acts, ...extra], screen: "build", needsYou };
    }
    case "implementing": {
      // spec.md section 6.25.6: the reason of another part holds this part too.
      if (b && b.kind !== "slot")
        return { ...base, status: `${name} waits until you act on ${firstLabel(t)}.`, primary: goFirst(t), more: [STOP], screen: "build" };
      // Another part can hold the first open row of the task, so this part reads its own row. Hold needs an open row.
      const step = partStep(t, p.id);
      const more: Action[] = step && HOLD_AT.has(rowPhase(step)) ? [...holdOf(p.id), STOP] : [STOP];
      const idle = p.kind === "spec" ? `The app adds the plan files of ${name}.` : `${o.runner} builds ${name}.`;
      return {
        ...base,
        status: step ? stepSentence(narrow, step, o.runner, name) : idle,
        primary: null,
        more,
        screen: "build",
        running: true,
      };
    }
    case "merged":
    case "abandoned":
      if (goesOn(t, p)) return withExtra(taskView({ ...narrow, state: "ready" }, own));
      return {
        ...base,
        status: `${name}: ${
          endedOthers(t, [p]).length ? endText(t, [p]).replace(/^./, (x) => x.toLowerCase()) : p.state === "merged" ? "merged." : "dropped."
        }${hold ? ` ${hold.text}` : ""}`,
        ...(hold ? checkOf(hold) : { primary: null }),
        more: extra,
        screen: "pr",
      };
    case "declined": {
      const inside = insideText(t, p, o.forge);
      if (inside)
        return {
          ...base,
          status: `${name}: ${inside}`,
          primary: p.remotePr === null ? null : goPr,
          more: extra,
          screen: "pr",
          needsYou: true,
        };
      const only = withoutMain(t, p);
      if (hold)
        return {
          ...base,
          status: `${name}: ${hold.text}`,
          ...checkOf(hold),
          more: [goPr, ...extra],
          screen: "pr",
        };
      return {
        ...base,
        status: only ? `${name}: ${lowerFirst(declinedText(t, p))}` : `${name}: the PR was declined${p.adopted ? " outside the app" : ""}.`,
        // specView gives a declined spec PR its own main button.
        ...(p.kind === "spec"
          ? { primary: null, more: [drop, ...extra] }
          : { primary: only ? { ...goPr, pr: declinedRows(t, p)[0]?.pr ?? undefined } : goPr, second: drop, more: extra }),
        screen: "pr",
        needsYou: true,
      };
    }
  }
  const lower = wants === "theirs" ? null : lowerAction(t, p);
  if (lower)
    return {
      ...base,
      status: lower.status,
      detail: lowerHow(t, p, o.forge),
      primary: lower.action,
      more: [{ kind: "show-diff", label: "Show the diff" }, ...(anyPr(t, p) ? [goPr] : []), ...skipOf(t, p), ...extra],
      screen: anyPr(t, p) ? "pr" : "ready",
      needsYou: true,
    };
  if (p.adopted) return { ...base, status: `${name}: ${partRow(t, p, o).text}`, primary: goPr, more: extra, screen: "pr" };
  // spec.md section 6.20.10: commits after the push go to the server only on this click.
  // With several PRs, taskView adds the replies and the groups of each PR (build-record.md section 15.6).
  if (wants === "push" && (p.comments?.length ?? 0) < 2)
    return {
      ...base,
      detail: [againText(partRows(t, p)), base.detail].filter(Boolean).join(" ") || null,
      status: `${name} has new commits that are not on the server yet.`,
      primary: { kind: "push", label: `Push to ${p.branch}` },
      more: [{ kind: "show-diff", label: "Show the diff" }, goPr, ...extra],
      screen: "pr",
      needsYou: true,
    };
  if (wants === "changes")
    return {
      ...base,
      status: `${name}: ${partRow(t, p, o).text} Tell ${o.runner} what to change.`,
      primary: { kind: "tell", label: `Tell ${o.runner}` },
      more: [goPr, ...extra],
      screen: "pr",
      needsYou: true,
    };
  if (wants === "other-declined")
    return {
      ...base,
      status: `${name}: ${lowerFirst(reopenText(t, p, o.runner))}`,
      primary: { kind: "tell", label: `Tell ${o.runner}` },
      more: [goPr, ...extra],
      screen: "pr",
      needsYou: true,
    };
  const view = taskView({ ...narrow, state: WITH_PR.has(p.state) ? "ready" : t.state }, own);
  // AC-PRG132: a part whose change is in the target already gets no PR, so the user can end it here.
  const v = withExtra(view.running ? view : { ...view, more: [...view.more, ...(view.primary?.kind === "skip" ? [] : skipOf(t, p))] });
  // A part that waits for colleagues says so in the words of its row.
  const their = v.primary?.kind === "get-commits" ? ` ${theirText(t, p)}` : "";
  return v.screen === "pr" && !v.needsYou && v.lines.length === 0 ? { ...v, status: `${name}: ${partRow(t, p, o).text}${their}` } : v;
}

// ---------- The plan of a task with sub-tasks (spec.md section 6.20.5) ----------

// START_MODES[1]: the part starts on top of the branch of another part. The UI words for it are "on top of" and "builds on".
export const ON_TOP: StartMode = START_MODES[1];

type Start = NonNullable<TaskDto["plan"]>["starts"][number];
// The start of a plan part on the plan screen. after: a part number such as "2", or the key of a tracked sub-task.
export type StartPick = { n: number; start: StartMode; after: string | null; existing?: "continue" | "new" };

export const livePlan = (t: Pick<TaskDto, "plan">) => (t.plan?.starts ?? []).filter((s) => !s.skip);

// "ABC-12", or "ABC-13 (2 of 2)" for part k of a split sub-task, as the server names a plan part.
export function startLabel(s: Pick<Start, "n" | "keys">, live: Pick<Start, "n" | "keys">[]): string {
  const key = s.keys[0];
  if (key === undefined) return `Part ${s.n}`;
  const twins = live.filter((x) => x.keys[0] === key);
  const name = s.keys.join(", ");
  return twins.length > 1 ? `${name} (${twins.findIndex((x) => x.n === s.n) + 1} of ${twins.length})` : name;
}

type FoundPr = Extract<FoundItem, { kind: "pr" }>;
type FoundBranch = Extract<FoundItem, { kind: "branch" }>;
// The PRs and branches that name a sub-task (spec.md section 6.20.2).
export const openPrs = (s: Pick<SubtaskDto, "found">) => s.found.filter((f): f is FoundPr => f.kind === "pr" && f.state === "OPEN");
export const mergedPr = (s: Pick<SubtaskDto, "found">) =>
  s.found.find((f): f is FoundPr => f.kind === "pr" && f.state === "MERGED") ?? null;
export const foundBranch = (s: Pick<SubtaskDto, "found">) => s.found.find((f): f is FoundBranch => f.kind === "branch") ?? null;

// The sub-tasks with a tracked open PR. A plan part can build on them or start after them.
export const trackedKeys = (t: Pick<TaskDto, "subtasks">) =>
  (t.subtasks ?? []).filter((s) => s.category !== "done" && openPrs(s).length > 0).map((s) => s.key);

// The starts of the plan as the runner proposed them.
export function firstStarts(t: Pick<TaskDto, "plan">): StartPick[] {
  return livePlan(t).map((s) => ({ n: s.n, start: s.start, after: s.start === "base" ? null : s.after }));
}

// The first cycle of the picked starts, as the sentence of the server: "ABC-13 cannot build on ABC-14, because ABC-14 builds on ABC-13."
export function startCycle(picks: StartPick[], live: Pick<Start, "n" | "keys">[]): string | null {
  const lower = (p: StartPick) =>
    p.start !== "base" && p.after !== null && /^\d+$/.test(p.after) ? picks.find((x) => x.n === Number(p.after)) : undefined;
  const label = (p: StartPick) => startLabel(live.find((s) => s.n === p.n) ?? { n: p.n, keys: [] }, live);
  for (const p of picks) {
    const seen = new Set<number>([p.n]);
    for (let x = lower(p); x; x = lower(x)) {
      if (x.n === p.n) {
        const b = lower(p) as StartPick;
        return `${label(p)} cannot build on ${label(b)}, because ${label(b)} builds on ${label(p)}.`;
      }
      if (seen.has(x.n)) break;
      seen.add(x.n);
    }
  }
  return null;
}

// spec.md section 6.20.6: the planned branch of a plan part. Part k of a split sub-task gets the part form of the name.
export function startBranch(prefix: string, s: Pick<Start, "n" | "keys" | "title">, live: Pick<Start, "n" | "keys">[], summary: string) {
  const key = s.keys[0] ?? "";
  const twins = live.filter((x) => x.keys[0] === key);
  const title = summary || s.title;
  return twins.length > 1
    ? branchName(prefix, key, { kind: "part", n: twins.findIndex((x) => x.n === s.n) + 1, title })
    : branchName(prefix, key, { kind: "small", title });
}

// spec.md section 6.20.2: "Continue on <branch>" needs the key of the part and the push name rule (<prefix><KEY>-).
export const continuable = (prefix: string, key: string, branch: string) => branch.startsWith(`${prefix}${key}-`);

// The open tasks first, newest first. Done and failed tasks follow.
export function taskGroups(rows: TaskRowDto[]): { id: "open" | "done"; label: string; rows: TaskRowDto[] }[] {
  const open = rows.filter((r) => r.state !== "done" && r.state !== "failed");
  const done = rows.filter((r) => r.state === "done" || r.state === "failed");
  return [
    ...(open.length ? [{ id: "open" as const, label: "Open", rows: open }] : []),
    ...(done.length ? [{ id: "done" as const, label: "Done", rows: done }] : []),
  ];
}

// The task that the Tasks view shows without a pick of the user. kept: the last one. It stays until it closes or leaves the list, so
// another task that moves to the top never replaces the task on screen.
export function defaultTask(rows: TaskRowDto[], kept: number | null): number | null {
  const first = taskGroups(rows)[0]?.rows ?? [];
  return first.some((r) => r.id === kept) ? kept : (first[0]?.id ?? null);
}

// The focus stays on a control that takes text or a pick, in a dialog, in the run log, in the Tell box (spec.md section 7.1), and in a
// comment row, because the end of its talk changes the primary button (verdict-talk.md section 4.1).
const KEEPS_FOCUS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], dialog, #run-log, [data-tell], [data-thread]';
export const keepsFocus = (at: Pick<Element, "closest"> | null) => !!at?.closest(KEEPS_FOCUS);
