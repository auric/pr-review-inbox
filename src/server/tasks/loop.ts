// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The build loop of a task part (docs/plans/review-v2/spec.md sections 6.2, 6.7, and 6.14; part-session.md sections 2 and 9.3.3): the
// part rows, the plan commit, the setup commands, the baseline, one Claude session per part with its runs, the tick check, the final
// checks gate with its fix runs, one commit per green gate, the size note, the own review, the blocked reasons, hold, resume, stop,
// and the waits for the run slot. advance() and advancePart() make every state change. The phase send helper orders the work of a part.
// A restart or a resume starts again from the last commit of the part branch: the commit rows and the ticks of the plan file tell what
// is done.
import type { Database } from "bun:sqlite";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { initialTransition, transition } from "xstate";
import type { BuildCounts, BuildStatus } from "../../shared/build";
import { indentBlock, oneLine } from "../../shared/consult";
import type {
  BuildDto,
  PartHold,
  TaskAllowInput,
  TaskAnswersInput,
  TaskAskInput,
  TaskCiFixInput,
  TaskCiInput,
  TaskCloseInput,
  TaskCommandListInput,
  TaskCommandsInput,
  TaskCommentsInput,
  TaskDiffFileDto,
  TaskPlanChangeInput,
  TaskRepoAskInput,
  TaskResumeInput,
  TaskSkipCheckInput,
  TheirCommitsDto,
} from "../../shared/dto";
import { plural, replyVerdict, shortHash } from "../../shared/outcome";
import type { FindingPayload, ReplyPayload } from "../../shared/review";
import { LIMIT_HINTS, type RunCut } from "../../shared/run-log";
import {
  ALLOW_BLOCKS_MAX,
  ASK_TEXT,
  allowProblem,
  asksOf,
  BASE_CHECK_AGE_MS,
  BUILT_PARTS,
  CHECK_STOPS,
  CI_LINES_MAX,
  type CiLook,
  type CommandKind,
  clickReason,
  DEFAULT_TEST_GLOBS,
  EXCERPT_CUT,
  FAILURE_TAIL,
  type ImplementResult,
  type InstructCi,
  type InstructComments,
  type InstructDetail,
  isVersionNote,
  keptOutput,
  LEFT_CHANGES,
  limitText,
  nameClash,
  nameClashText,
  OUTPUT_TAIL,
  PART_STATE_TEXT,
  type PartKind,
  type PartState,
  REPAIR_MAX,
  REPAIR_REASONS,
  REPO_ASKS_MAX,
  RESOLVE_STOPS,
  RUN_LIMITS,
  refusedLine,
  repoAskText,
  runLimitsOf,
  type SessionPurpose,
  SHELL_WARNING_FIRST,
  SKIP_STOPS,
  type StartMode,
  type StepDetail,
  type StepMode,
  setupMissing,
  stepDetail,
  TASK_STATE_TEXT,
  type TaskBlocked,
  type TaskDoc,
  TOO_MANY_ASKS,
  taskBlocked,
  type UpdateDetail,
  updateDetail,
} from "../../shared/task";
import { ahead } from "../../shared/task-status";
import { APP_BUILD } from "../build";
import { MAX_LOG_BYTES } from "../ci/jenkins";
import { foundOf } from "../context/task-file";
import { BUILD_COLUMNS, buildOf, type RawBuild, toBuild } from "../inbox/builds";
import type { Live } from "../live";
import { log, redacted } from "../log";
import { removePathSync } from "../remove";
import { DEFAULT_PROFILE, type Profile, SHIPPED_PROFILES } from "../review/catalog";
import { identity } from "../review/clone";
import { commentsFile, continueDiffFile, continueFile, pushbackHistory } from "../review/context-files";
import { storeDescriptionAsk } from "../review/description-head";
import { findingItem, sentRun } from "../review/discuss";
import { currentDrafts, writeThreadDraft } from "../review/drafts";
import { fold } from "../review/edits";
import { globMatch } from "../review/file-kind";
import { git } from "../review/git";
import { triage } from "../review/items";
import type { ReviewJobs, TaskReviewStart } from "../review/jobs";
import { type Ending, quoteHolds } from "../review/judge";
import { contextThreads } from "../review/pr-context";
import { quoteIn } from "../review/quote";
import { TIME_LIMIT_TEXT } from "../review/stream";
import { repoPath } from "../review/validate";
import { type BranchRemote, type ContextFile, cachePath, fetchInto, locked, longPath, noUrl } from "../review/workspace";
import { branchPrefixesOf, type Settings } from "../settings";
import { askRow, changeOf, insertAssumed, moveAsk } from "./asks";
import { buildShell, manifest, partRepoLines } from "./capabilities";
import { CHECK_KINDS, type ChecksResult, checkStep, EXCERPT_MAX, envFault, errorLines, excerptOf } from "./checks";
import { CI_LINK_OLD, readCiLog } from "./ci-log";
import { addExternal, movedTasks, type NewExternal } from "./external";
import { partFolders } from "./folders";
import { endDue, endsNow, followOthers, markedRows, type RoundRow, roundRows, rowsOf, startable } from "./gates";
import { keptLine, movedReason } from "./gitstate";
import {
  addOwnCommit,
  appFileSet,
  bashLine,
  CARD_TICK,
  commitTask,
  endStep,
  fixAnyway,
  foreignRepos,
  inDir,
  insertStep,
  madeSet,
  mainPath,
  ORDER_KEPT,
  oldStart,
  outsideRepo,
  ownCommit,
  PATCH_LOST,
  type PathProblem,
  PointerBack,
  partBudget,
  partHeadOf,
  patchStep,
  planChanged,
  pointerBack,
  recordClick,
  recordGo,
  repoLabel,
  runningStep,
  type StepInput,
  type StepOutcome,
  startOf,
  startStep,
  stepAfterCommit,
  stepDetailOf,
  unrecorded,
} from "./implement";
import { type Answer, answerHolding, answerProblem, type QuestionRow } from "./interview";
import {
  MARK,
  PHASE_GUARDS,
  type Phase,
  type PhaseContext,
  type PhaseEvent,
  partMachine,
  phaseMachine,
  RESTART_ITEM,
  repoAskMachine,
} from "./machine";
import { replayTwin } from "./move";
import { noteTaskWaits } from "./notify";
import {
  closedTask,
  type Docs,
  docsLevel,
  levelDocs,
  type ParsedTasks,
  type ParseError,
  type Plan,
  parseDoc,
  partStepFile,
  tickDoc,
} from "./plan";
import {
  changesText,
  dropChange,
  type PlanText,
  RESET_COMMENTS,
  replacePlan,
  setPlanFile,
  storeSent,
  storeTalk,
  untried,
  planChanges as userChanges,
  verdictOf,
} from "./plan-changes";
import { onServer, serverHeads } from "./pointer";
import { moveSpecPr, patchFiles } from "./pr";
import { startPrTexts } from "./pr-text";
import { ENDED_PR, goneReason, type PreflightDeps, pickRefusal, preflight } from "./preflight";
import { changedList, checkChanges, decide, type FileState, PROPOSALS_DROPPED, STALE_PROPOSAL, staleProposal } from "./proposals";
import { buildRecord } from "./record";
import { type Addition, checkAdd, decideRepoAsk, NO_REPO_ASK, REPO_ASK_ENDED, rowsRefuse } from "./repo-ask";
import {
  ADDED_ROOT,
  baseCommitOf,
  editRows,
  fullPath,
  inTask,
  joinRepo,
  keepStart,
  liveState,
  type MarkedRow,
  ownCommits,
  partStart,
  pinsAt,
  refusedRepo,
  repoAskCount,
  repoAskLines,
  saveMainRepo,
  savePartStart,
  sentBranches,
  sentText,
  sourceOf,
  startsOf,
  type TaskRepoRow,
  taskRepos,
  type UpdateRepo,
  updateRepos,
  usesRow,
} from "./repos";
import { allowAsks, hostsOf, mergeAllow, originsOf, type StepShell } from "./shell";
import { againstBase, endSkip, noCompare, partSkips, type SkipCheck, setSkip, skipCheck } from "./skips";
import { groupsOf, liveTaskPart, NO_TASK_PR, type PartPr, partPrs, placeOf, sendable, sentRuns } from "./task-pr";
import {
  advance,
  advancePart,
  awayOf,
  baseCheckOf,
  budgetOf,
  buildsAtOnceOf,
  cancelRepairs,
  canSettle,
  currentPart,
  defaultIds,
  docsOf,
  dropSessions,
  editDocs,
  fromRoot,
  holdBlocked,
  inLower,
  instructTarget,
  keysOf,
  type LowerPart,
  lastBaseOf,
  lowerHowOf,
  lowerOf,
  moveHeads,
  mustFixPoint,
  OPENING,
  openPoints,
  ownReviewKey,
  PAUSED,
  type PartSession,
  type PinWait,
  partDocsOf,
  partNames,
  partOf,
  partSession,
  partsPlan,
  repoSettings,
  revertAsks,
  reviewGivenUp,
  SESSION_ENDS,
  type SessionHeads,
  SPEC_CI,
  saveAllow,
  saveLastBase,
  saveToDefaults,
  scheduleOf,
  sessionRunning,
  setBaseMoves,
  setBlocked,
  setLowerHow,
  setPartHold,
  setSettings,
  setTaskCommands,
  setUsageArmed,
  sha256File,
  shownAnswers,
  softReason,
  stepAnswers,
  stopForRun,
  stopSends,
  syncDocs,
  TASK_CHANGED,
  type TaskResult,
  type TaskRow,
  taskCommands,
  taskDto,
  taskFilesOf,
  taskProfile,
  taskRow,
  taskSettingsOf,
  undoTarget,
  updateBase,
  updateTarget,
  WAITING,
  WORK_COMMIT,
  WORKING,
  waitingOf,
  waitingPart,
  wayOff,
  workCommit,
} from "./tasks";
import {
  type BaseMove,
  BranchGone,
  baseAfter,
  baseIn,
  CaseTwin,
  type Conflict,
  checkBase,
  commitPointer,
  conflictsFile,
  continueUpdate,
  countOf,
  endsChanged,
  fetchBase,
  fetchedBase,
  fetchSub,
  finalNotes,
  followGitlinks,
  goneText,
  hasWork,
  headsOf,
  holds,
  inMerge,
  inRebase,
  landedIn,
  lowerMerge,
  markerLeft,
  mergeInto,
  ontoText,
  pointerFor,
  pointerText,
  refuseCaseTwin,
  resetToPre,
  resolveProblems,
  resolveSnapshot,
  SideLost,
  type SideNotes,
  stageResolved,
  startUpdate,
  UpdateAbort,
  unmergedPaths,
} from "./update";
import {
  addedFolders,
  adminOf,
  backNote,
  branchName,
  cardPath,
  contentHash,
  contentOf,
  copyFailed,
  copyNotes,
  deepestFirst,
  deleteCopies,
  dropLinks,
  dropSetupMark,
  firstFree,
  freeBranch,
  gitlinkAt,
  handWork,
  hasIgnored,
  headOf,
  keepHead,
  keepLocked,
  keepSub,
  lockedAt,
  madeNote,
  matchEol,
  mergeBase,
  moveWorktree,
  noneDirty,
  OffBranch,
  offCopies,
  openRepoTrees,
  openWorktree,
  partDir,
  patchFile,
  type RepoTree,
  readMadeMark,
  readSetupMark,
  remoteBranches,
  removeWorktree,
  resetTrees,
  resetWorktree,
  type Say,
  type StatusEntry,
  saveOutside,
  savePatch,
  saveSubs,
  saveWork,
  setupHash,
  showEdits,
  status,
  takeLocalBranch,
  takenBranches,
  takeRemoteBranch,
  taskDir,
  treePatch,
  type Worktree,
  withCopies,
  workEntries,
  writeMadeMark,
  writeSetupMark,
  wtGit,
} from "./worktree";

// spec.md section 0. The default of Settings > Tasks "Test-fix tries".
export const TEST_FIX_TRIES = RUN_LIMITS.testFixTries.def;
export const REVIEW_FIX_TRIES = 2;
// part-session.md section 9.3.3, guard continuesLeft: the automatic continues of one driver of a part (opus55-prompting.md U1).
export const AUTO_CONTINUES = 2;
// spec.md section 6.1, Counting: the excluded globs when the repository sets none.
export const LOCK_GLOBS = ["bun.lock", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "Cargo.lock", "poetry.lock", "*.lock"];

// The part states with a worktree (tasks.ts HAS_WORKTREE).
const WORKTREE = new Set<PartState>(["implementing", "self_reviewed", "pr_open", "changes_requested", "approved"]);
// spec.md sections 6.20.6 and 6.20.7: a PR that colleagues review, a started part, and a part that keeps the task in implementing.
const HAS_PR = new Set<PartState>(["pr_open", "changes_requested", "approved"]);
const STARTED = new Set<PartState>([...WORKTREE, "declined"]);
const WAITS_PR = new Set<PartState>(["planned", "implementing", "self_reviewed"]);
const NO_TEST = "Needs you: add a test command in More, Commands of this task. The build needs it to see red and green tests.";
const BUSY = "The build still ends its step. Try again when it ends.";
// spec.md section 6.7, Spec change: the notes that Reject adds to the spec_change row. The other notes hold the reason of Claude.
const REJECTED = "The user rejected the change.";
const AGAIN = "Runs again without the plan change.";
// part-session.md section 2.2: the Log note of a resume that failed before any tool call, the line of a run after an app restart, and
// the line of the run that continues a cut run. Section 2.6 item 10: the note of a part with no changed test file.
const RESUME_FAILED = "The app could not resume the session. It started a new one with the earlier work.";
const RESTART_LINE = "The last run stopped when the app stopped. Its changes are in the worktree. context/continue.md lists them.";
const cutLine = (cut: RunCut) => `The last run reached its ${cut === "turns" ? "turn cap" : "time limit"}. Continue where you stopped.`;
const NO_TEST_FILE = "Claude added or changed no test file.";
// spec.md section 6.25.5: the 409 of "Run setup again" on a part whose row holds a reason.
const SETUP_WAITS = "This part waits for you. Act on the first reason first.";
// The note of "Fix these too" with no open point.
export const NO_POINTS = "No point waits for a fix.";
// fix-setup-checks.md sections 5.2 and 5.3: the 409 texts of "Let Claude find a fix", and the notes of a repair run.
const NO_REPAIR = "No failed setup or check of this part waits for a fix.";
// The 409 of "Run the checks again" (resume option checks) without a reason in CHECK_STOPS.
const NO_RERUN = "No red check waits for you.";
const NO_CHECK_STEP = "The reason names no failed setup or check step.";
// skip-check.md section 5: the 409 texts of "Skip for this part" of a check and of its Undo, and the Log notes.
const NO_SKIP = "This failed check no longer waits for you.";
const NO_SKIP_END = "This check has no skip in this part.";
const SKIP_CHANGED = "The command changed after this failure. Run the checks again.";
const SKIP_SET = (name: string) => `You skipped ${oneLine(name)} for this part.`;
const SKIP_ENDED = (name: string) => `You ended the skip of ${oneLine(name)}.`;
const SKIP_PASSED = (name: string) => `${oneLine(name)} passed, so its skip ended.`;
// task-commands.md section 3.3: the 409 texts of "Run the checks again" of a part.
const NO_BUILD = "This part has no finished build.";
const NO_CHECK_COMMAND = "This task has no check command.";
export const REPAIR_CAP = `Claude looked for a fix ${REPAIR_MAX} times. Change the commands in More, Commands of this task.`;
export const NO_FIX = "Claude found no fix.";
export const REPAIR_QUOTE_LOST = "Claude named a cause, but the output of the failed commands does not hold its quote.";
// fix-setup-checks.md sections 5.2 and 6.3: the reason command, and the texts of its form and its route.
export const COMMAND_TEXT = "Needs you: Claude proposes a command change.";
const NO_PROPOSAL = "No command change waits for this step.";
// The changed paths that context/step.md of a repair run lists.
const REPAIR_PATHS = 200;
// ps4-plan.md section 4: the texts of Hold, Skip, Start again, and the usage arm.
// part: the partWord of the part.
const HOLD_WHEN = (part: string) => `Hold works while Claude builds or fixes ${part}.`;
const HOLD_FIRST = (part: string) => `Hold ${part} first.`;
const HELD_TEXT = (part: string) => `${upper(part)} is on hold. Its work is kept.`;
// part-session.md section 9.4: a held part goes on by "Continue with part" only.
const HELD_GO = (part: string) => `${upper(part)} is on hold. Continue it from its row.`;
// spec-pr-path.md section 4.7: the spec part (ord 0) is "<KEY> (plan)" in user texts, as tasks.ts partNames writes it.
const partWord = (t: Pick<TaskRow, "key">, p: Pick<PartRow, "kind" | "ord">) => (p.kind === "spec" ? `${t.key} (plan)` : `part ${p.ord}`);
const upper = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
const NO_ARM = "No resume is armed.";
// setTimeout takes at most 2^31 - 1 ms.
const TIMER_MAX_MS = 2 ** 31 - 1;
// part-session.md section 2.7: the note of a failed or cut critic, and the critic run (AC-B333).
const CRITIC_FAILED = "The quick review failed. The own review still runs.";
// ps4-plan.md section 8 item 2: the prompt and the modules of the shipped default profile, so the user's profile edits do not reach it.
// Only the always-use skills of the task profile reach it (spec.md section 6.19.2).
const SHIPPED = SHIPPED_PROFILES.find((p) => p.id === DEFAULT_PROFILE) as Profile;
// User decision of 2026-11-14: Opus at low effort, not Haiku.
const CRITIC_PROFILE: Profile = {
  ...SHIPPED,
  model: "opus",
  maxTurns: 30,
  effort: "low",
  advisor: null,
  languageChecks: false,
  reviewer: { ...SHIPPED.reviewer, mode: "off" },
  verifier: { ...SHIPPED.verifier, mode: "off" },
};
// pushback.md sections 6.23.4 and 6.23.5: the options of a push-back question, the 400 of an answer without a choice, and the discard
// reason of an accepted push-back by its why.
const PUSHBACK_OPTIONS = [
  { label: "Accept the push-back", detail: "The point closes. Later reviews of this part skip it." },
  { label: "Fix it anyway", detail: "Claude fixes the point in the next step." },
];
const PUSHBACK_FIRST = "Judge each push-back of Claude first.";
const DISCARD_OF = { already: "bug", invalid: "bug", scope: "place", plan: "intended" } as const;

// The loop stops here: a reason now blocks the task, or the task stopped. The reason is already stored.
class Halt extends Error {}
// The run of an instruct or resolve step failed or was cancelled: its driver restores the earlier reason or aborts the update (spec.md
// section 6.18.7). text: the sentence of the CLI.
class StepFailed extends Halt {
  constructor(readonly text: string) {
    super(text);
  }
}

export type LineCount = { files: number; added: number; removed: number; lines: number };

// spec.md section 6.1, Counting: the added and removed lines of `git diff --numstat <base>..<head>` without the paths of the excluded
// globs. A binary file counts 0. git-diff(1), --numstat with -z: a rename has an empty path, then the old and the new path. eol: also
// count a change of line ends only, for the repair check (spec.md section 6.7, Line endings).
export async function changedLines(wt: Worktree, base: string, head: string, exclude: readonly string[], eol = false): Promise<LineCount> {
  // spec.md section 6.16.6: gitlink entries do not count.
  const cr = eol ? [] : ["--ignore-cr-at-eol"];
  const out = (await wtGit(wt, ["diff", "--numstat", "-z", "-M", ...cr, "--ignore-submodules=all", base, head])).split("\0");
  let files = 0;
  let added = 0;
  let removed = 0;
  for (let k = 0; k < out.length; k++) {
    const rec = out[k];
    if (!rec) continue;
    const [a, r, named] = rec.split("\t");
    let path = named ?? "";
    if (!path) {
      k += 2;
      path = out[k] ?? "";
    }
    if (exclude.some((g) => globMatch(g, path))) continue;
    files++;
    added += Number(a) || 0;
    removed += Number(r) || 0;
  }
  return { files, added, removed, lines: added + removed };
}

// "<spec_dir>/<name>.md" as a repository path.
const specPath = (specDir: string, name: string) => `${specDir.replace(/\/+$/, "")}/${name}.md`;
// spec.md section 6.20.8: task_part.base_commit is the branch point of a part. NULL takes task.base_commit.
const baseOf = (t: { base_commit: string | null }, p: { base_commit: string | null }) => p.base_commit ?? t.base_commit;
const PLAN_CHANGE = (label: string) => `${label}: Change the plan`;
const PLAN_LATER = (why: string) => `The app did not change the plan file: ${why} It tries again at the next run on the comments.`;
const onDisk = (wt: Worktree, path: string) => join(wt.repo, ...path.split("/"));
// spec-pr-path.md section 4.5 (Q5): the part numbers and titles and the Outside Claude list of a parsed plan file. An error never equals
// a plan.
const outline = (p: ParsedTasks | ParseError | null) =>
  JSON.stringify(p === null || "error" in p ? p : [p.parts.map((x) => [x.n, x.title]), p.external]);
const moved = (docs: Docs, doc: TaskDoc, text: string) =>
  outline(parseDoc(doc, docs[doc] ?? "", docs.parsed.parts)) !== outline(parseDoc(doc, text, docs.parsed.parts));
export const PLAN_PARTS = "Needs you: the plan edit changes the parts of the plan. A spec PR keeps the approved parts.";
// spec-pr-path.md SP-4 (user answer 2026-12-12): the reason of a spec part after an update that merged other parts from the target.
export const planMovedText = (target: string, key: string) =>
  `Needs you: ${target} changed the parts of the plan of ${key}. Stop the task, or build without a spec PR.`;
export const PLAN_MOVED_GO = "Continue cannot take the changed parts of the plan. Stop the task, or build without a spec PR.";
// spec-pr-path.md SP-6 (user answer 2026-12-12): a merged spec part takes no Drop and no Skip, so Stop is the only exit.
export const planMergedText = (target: string, key: string) =>
  `Needs you: ${target} changed the parts of the plan of ${key} after the spec PR merged. Stop the task.`;
export const PLAN_MERGED_GO = "Continue cannot take the changed parts of the plan. Stop the task.";
// spec-pr-path.md section 8 item 2: a spec part with no plan commit has no head, so its PR cannot open.
export const specEmpty = (name: string, target: string) =>
  `Needs you: ${target} already holds the plan files of ${name}, so a spec PR has no change. Build without a spec PR, or stop the task.`;
const same = (a: string, b: string) =>
  (repoPath(a) ?? a).split("/").map(fold).join("/") === (repoPath(b) ?? b).split("/").map(fold).join("/");

// The ID comes from Claude or from a heading on disk, so every regex character is escaped.
const heading = (mark: " " | "x" | "-", id: string) => new RegExp(`^### \\[${mark}\\] ${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `, "m");
const markTask = (text: string, id: string, mark: "x" | "-") =>
  heading(" ", id).test(text) ? text.replace(heading(" ", id), `### [${mark}] ${id} `) : null;

// The tick of a task in the tasks grammar (spec.md section 6.4). null: the plan has no open task with this ID. A task with the [-] mark
// is closed (task-builder-v2.md section 5.4).
export const tickTask = (text: string, id: string): string | null => markTask(text, id, "x");
// task-builder-v2.md section 5.4: the app moves an open task to the checklist with the [-] mark. null as tickTask.
export const moveTask = (text: string, id: string): string | null => markTask(text, id, "-");

// part-session.md section 2.4: the IDs that disk ticks against head, when disk equals head with only these ticks (`### [ ] <id> ` to
// `### [x] <id> `). null: disk holds another change, such as a tick of a heading that head does not hold open. Line ends do not count.
// moved: the plan tasks that the app moved to the checklist (external.ts movedTasks). Only they may change from `[ ]` to `[-]`.
export function tickDiff(head: string, disk: string, moved: ReadonlySet<string> = new Set()): string[] | null {
  const r = tickApply(head, disk, moved);
  return r.text === disk.replaceAll("\r\n", "\n") ? r.ids : null;
}

// head with the ticks of disk on its open tasks and the moved marks of disk, and the IDs of those ticks. Other changes of disk go.
export function tickApply(head: string, disk: string, moved: ReadonlySet<string> = new Set()): { text: string; ids: string[] } {
  const h = head.replaceAll("\r\n", "\n");
  const d = disk.replaceAll("\r\n", "\n");
  const ids = [...d.matchAll(/^### \[x\] (\S+) /gm)].map((m) => m[1] as string).filter((id) => tickTask(h, id) !== null);
  let text = h;
  for (const id of ids) text = tickTask(text, id) as string;
  for (const id of moved) if (heading("-", id).test(d)) text = moveTask(text, id) ?? text;
  return { text, ids };
}
// part-session.md section 2.19: the Log note of a run that changed the card beyond its ticks.
export const CARD_DROPPED = `Claude changed ${CARD_TICK} beyond its ticks. The app kept only the ticks.`;

// One command of the checks on the part base (StepDetail.baseline). red: it did not exit with 0. errors: the error lines of its kept
// output (checks.ts errorLines). id: null in a row from before task-builder-v2.md section 6.2.
export type BaseRun = {
  id: string | null;
  name: string;
  argv: string[];
  red: boolean;
  timedOut: boolean;
  exit: number | null;
  errors: string[];
};
type RunCommand = { id: string | null; name: string; argv: readonly string[] };
type RunOutput = RunCommand & { exit: number | null; tail: string; excerpt?: string | undefined };
// The rows of the checks on the part base. task-builder-v2.md section 6.3: a skipped row has no result of its own, so the base has no
// run of that command.
export const baseRuns = (commands: StepDetail["commands"]): BaseRun[] =>
  commands
    .filter((x) => !x.skipped)
    .map((x) => ({
      id: x.id,
      name: x.name,
      argv: x.argv,
      red: x.exit !== 0,
      timedOut: x.timedOut,
      exit: x.exit,
      errors: errorLines(keptOutput(x)),
    }));

// A command of a later check against the run on the part base, by command ID (check-order.md fix 3). A base row without an ID matches
// by name. same: the base ran the same argv. null: the base run has no such command.
export function onBase<B extends RunCommand>(c: RunCommand, base: readonly B[] | null) {
  const b = base?.find((x) => (x.id === null ? x.name === c.name : x.id === c.id));
  if (!b) return null;
  const same = b.argv.length === c.argv.length && b.argv.every((a, i) => a === c.argv[i]);
  return { ...b, same };
}

// spec.md section 6.7, Baseline: a failure is the failure of the part base when the base ran the same argv and failed with the same
// exit code, and the output of c holds no error line that the base output lacks. An output with no error line is new, so a wrong
// verdict costs a fix run and never hides a new failure.
export function sameFailure(c: RunOutput, base: readonly BaseRun[] | null): boolean {
  const b = onBase(c, base);
  if (!b?.red || !b.same || b.exit !== c.exit) return false;
  const now = errorLines(keptOutput(c));
  const was = new Set(b.errors);
  return now.length > 0 && now.every((e) => was.has(e));
}

// The marks of failure.md (spec.md section 6.7). Claude can copy a mark into its quote, so quoteFound drops it.
const ON_BASE = "- On the part base: ";
export const BASE_SAME = "Also red on the part base.";
export const BASE_OTHER = "New. It failed on the part base too, but not with the same errors.";
const BASE_GREEN = "New. It passed on the part base.";
const BASE_GREEN_ARGV = "New. The command passed on the part base.";
const BASE_MARKS = [BASE_SAME, BASE_OTHER, BASE_GREEN, BASE_GREEN_ARGV];

function beforeLine(c: RunOutput, base: readonly BaseRun[] | null): string[] {
  const b = onBase(c, base);
  if (!b) return [];
  if (b.red && b.same) return [ON_BASE + (sameFailure(c, base) ? BASE_SAME : BASE_OTHER)];
  if (b.red) return [`${ON_BASE}the command \`${oneLine(b.argv.join(" "))}\` also failed on the part base.`];
  return [ON_BASE + (b.same ? BASE_GREEN : BASE_GREEN_ARGV)];
}

// part-session.md section 2.2, Guard: the reason why a run starts a new session, or null when it can resume the kept transcript. gates:
// the facts of Gate B37 (claude.ts SESSION_GATES). heads: the HEAD of each worktree now. cap: Settings > Tasks "Session context cap".
// Rule 4 (a denied path or a git state change) drops the kept transcript at the run end (implement.ts), so rule 1 covers it. The task
// Log shows the reason as "New session: <reason>", so each reason is a sentence for the user.
export function resumeProblem(
  s: Pick<PartSession, "file" | "sha256" | "heads" | "context"> | null,
  heads: SessionHeads,
  cap: number,
  gates: { resume: boolean },
): string | null {
  if (!gates.resume) return "This app version starts a new session for each run.";
  if (!s?.file || !existsSync(s.file)) return "No session of an earlier run is saved.";
  if (sha256File(s.file) !== s.sha256) return "The saved session changed on disk.";
  const at = new Map(s.heads.map((h) => [h.taskRepo, h.head]));
  if (heads.length !== at.size || heads.some((h) => at.get(h.taskRepo) !== h.head)) return "The branch moved after the last run.";
  if (s.context === null) return "The size of the last session is not known.";
  if (s.context > cap) return `The last session is larger than your limit of ${cap} tokens.`;
  return null;
}

// The changed paths of every worktree, from the main repository root, with the status and a hash of the content of each. A fix step
// often edits a file that the implement step changed: its path stays in git status, so only the content shows the change.
type Seen = Map<string, { xy: string; h: string }>;
const seenOf = (list: readonly Change[]): Seen => new Map(list.map((e) => [e.path, { xy: e.xy, h: contentHash(e.file) }]));
const seen = async (trees: readonly RepoTree[]) => seenOf(await changes(trees));

// true: a and b hold the same changes, apart from the paths of skip.
function sameSeen(a: Seen, b: Seen, skip: ReadonlySet<string>) {
  const key = (m: Seen) =>
    [...m]
      .filter(([p]) => !skip.has(p))
      .map(([p, v]) => `${p}\0${v.xy}\0${v.h}`)
      .sort()
      .join("\n");
  return key(a) === key(b);
}

// The "diff --git" line of a path in a patch. git quote.c (sq_must_quote, quote_c_style): with core.quotePath on, a path with a control
// byte, a byte from 0x7f, '"', or '\' is C-quoted with its prefix inside the quotes.
function diffLine(p: string) {
  const esc: Record<number, string> = { 7: "a", 8: "b", 9: "t", 10: "n", 11: "v", 12: "f", 13: "r", 34: '"', 92: "\\" };
  let q = "";
  let quoted = false;
  for (const b of Buffer.from(p)) {
    const e = esc[b] ?? (b < 0x20 || b >= 0x7f ? b.toString(8).padStart(3, "0") : null);
    quoted ||= e !== null;
    q += e === null ? String.fromCharCode(b) : `\\${e}`;
  }
  return quoted ? `diff --git "a/${q}" "b/${q}"` : `diff --git a/${p} b/${p}`;
}

// The paths that lie in the repository at full, by path from its root. full "" is the main repository.
const inTree = (full: string, paths: Iterable<string>) =>
  [...paths].flatMap((p) => (!full ? [p] : p.startsWith(`${full}/`) ? [p.slice(full.length + 1)] : []));

// The patch without the sections of paths. Each section starts at its "diff --git" line (git-diff(1), Generating patches).
export function dropFiles(patch: string, paths: readonly string[]): string {
  if (!paths.length) return patch;
  const drop = new Set(paths.map(diffLine));
  return patch
    .split(/^(?=diff --git )/m)
    .filter((s) => !drop.has(s.slice(0, s.indexOf("\n"))))
    .join("");
}

// fix-setup-checks.md section 4.1: the tracked files and deletions that were clean before the commands and are changed after them. A
// path that was dirty before can hold work of Claude, such as a lock file of a package install in Bash, so it never counts. A folder, a
// link, and a gitlink never count, so a commit never leaves out the new pointer of a submodule.
const madeOf = (before: ReadonlySet<string>, after: Seen) =>
  [...after]
    .filter(([p, v]) => v.xy !== "??" && v.h !== "other" && !before.has(p))
    .map(([p]) => p)
    .sort();

// context/failure.md of a fix step after red checks: the failed commands with the end of their output, each marked against the checks on
// the part base. All outputs together stay within FAILURE_TAIL (spec.md section 0, OUTPUT_TAIL: 32 KB sent to Claude). An output that
// is longer than its share shows the excerpt of the part that its end leaves out above the end (spec.md section 6.7, Excerpt). The
// excerpt takes at most a quarter of the share. A repair run gets the commands of a stored check row (fix-setup-checks.md section 5.2).
export function checkFailure(
  r: Extract<ChecksResult, { status: "ran" }> | { commands: StepDetail["commands"] },
  base: readonly BaseRun[] | null = null,
  skips: SkipCheck | null = null,
): ContextFile {
  const failed = redOf(r.commands);
  const skipped = r.commands.filter((c) => c.skipped).map((c) => oneLine(c.name));
  const each = Math.floor(FAILURE_TAIL / Math.max(1, failed.length));
  const out = [
    "# Check output",
    "",
    "The app ran the approved commands after your run. These commands failed. Each shows the end of its output. A long output shows its first error lines above the end.",
    ...(skipped.length ? [`The app did not run ${skipped.join(", ")}, because a build failed.`] : []),
    "",
  ];
  for (const c of failed) {
    // skip-check.md section 4: a new failure of a check whose earlier failure the user skipped.
    const v = skips?.(c);
    const only = v && !v.unsure && v.news.length > 0;
    const mark = v
      ? [
          `- The user skipped an earlier failure of this check. Do not change code for that failure. ${only ? "Only the new lines are here." : "The app cannot tell which lines are new."}`,
        ]
      : [];
    const room = Math.min(EXCERPT_MAX, Math.floor(each / 4));
    const tail = tailText(c.tail, each - room);
    const rest = c.tail.slice(0, c.tail.length - tail.length);
    const head = Buffer.byteLength(c.tail) > each || c.excerpt ? excerptOf(keptOutput({ excerpt: c.excerpt, tail: rest }), room) : null;
    const text = only
      ? tailText(v.news.join("\n"), each)
      : head
        ? `${head}\n${EXCERPT_CUT}\n${tailText(c.tail, each - Buffer.byteLength(head))}`
        : tailText(c.tail, each);
    out.push(`## ${oneLine(c.name)}: ${c.exit === null ? "no exit code" : `exit ${c.exit}`} after ${c.ms} ms`, "");
    out.push(
      `- Command: ${oneLine(c.argv.join(" "))}`,
      ...beforeLine(c, base),
      ...mark,
      "",
      indentBlock(text.trimEnd() || "(no output)"),
      "",
    );
  }
  return { name: "failure.md", text: out.join("\n") };
}

// The failed commands that wait for a fix: the user did not skip the failure, and the command ran.
const redOf = <T extends StepDetail["commands"][number]>(list: readonly T[]) =>
  list.filter((c) => c.exit !== 0 && !c.skipped && !c.userSkip);

// The checks of a reason text: the check "a", or the checks "a", "b" and "c".
const checkList = (list: readonly { name: string }[]) => {
  const names = list.map((x) => `"${oneLine(x.name)}"`);
  return names.length === 1 ? `the check ${names[0]}` : `the checks ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

// task-builder-v2.md section 6.3: Claude's quote of a fault outside the code counts only when the output of a failed command that ran
// holds it. Both sides get CRLF to LF and an ANSI strip, as the quote check of PS7a. The output is the excerpt and the tail. A failure.md
// mark at the end of the quote goes. review/quote.ts quoteIn compares the rest.
export const QUOTE_LOST =
  "Claude says that the checks fail outside the code, but the check output does not hold its quote. The fixes go on.";
export const QUOTE_LOST_END = "Claude says that the checks fail outside the code, but the check output does not hold its quote.";
export function quoteFound(quote: string, commands: readonly { tail: string; excerpt?: string | undefined }[]): boolean {
  const norm = (s: string) => Bun.stripANSI(s.replaceAll("\r\n", "\n"));
  let q = norm(quote).trim();
  for (const m of BASE_MARKS)
    for (const end of [`(${m})`, m])
      if (q.endsWith(end) && q.length > end.length) {
        q = q.slice(0, -end.length).trim();
        break;
      }
  return quoteIn(
    q,
    commands.map((c) => norm(keptOutput(c))),
  );
}

// The error texts of a file that Windows holds locked: Win32 ERROR_ACCESS_DENIED (5) and ERROR_SHARING_VIOLATION (32) as Python and
// Windows print them, and the Node and Bun codes. Antivirus scans of new files cause them. A run again often passes. The C runtime maps
// both Win32 codes to EACCES (errno 13), so a Python open() prints "[Errno 13] Permission denied: '<file>'". The plain C library text
// counts only with a file: a quoted name after it, or a path with a slash before it. "git@host: Permission denied (publickey)" has none.
const FILE_LOCK =
  /access is denied|\bWinError (?:5|32)\b|being used by another process|\bEBUSY\b|EPERM: operation not permitted, rename|\[Errno 13\] Permission denied|Permission denied: ['"]|[\\/][^\s:'"]*: Permission denied/i;
export function fileLockHint(
  commands: readonly { tail: string; excerpt?: string | undefined }[],
  platform: NodeJS.Platform,
  again: string,
): string {
  if (platform !== "win32" || !commands.some((c) => FILE_LOCK.test(keptOutput(c)))) return "";
  return ` Windows refused access to a file. Antivirus or another program can hold new files for a short time. Click "${again}".`;
}

// jenkins-logs.md sections 2 to 4: the notes of a look, and the refusals of the ci routes.
export const CI_QUOTE_LOST = "The app did not find a line that Claude quoted in the log, so it left the line out.";
export const CI_NO_CAUSE = "Claude gave no cause.";
export const CI_PUSH_FIRST = "Push the new commits first.";
export const CI_NOT_FAILED = "The build of the newest commit did not fail.";
export const CI_NO_LIST = "Bitbucket did not answer, so the app does not know which build failed. Try again.";
export const CI_GREEN = (name: string) => `${name} is green now. There is nothing to fix.`;
export const CI_RUNS = (name: string) => `${name} runs again. Ask when it ends.`;
export const CI_READ_ENDED = "You ended the read of the log.";
const LOOK_RESTART = "The app stopped during the run.";
export const CI_NO_FINDING = "This finding is not of the newest commit. Ask for the cause again.";
export const CI_STOPPED = "Stopped. The app undid the work on the red build.";

// The last max bytes of text. The cut skips UTF-8 continuation bytes, so no character breaks.
export function tailText(text: string, max: number): string {
  const b = Buffer.from(text);
  if (b.length <= max) return text;
  let at = b.length - max;
  while (at < b.length && ((b[at] as number) & 0xc0) === 0x80) at++;
  return b.subarray(at).toString();
}

// The log as context/ci-log.md shows it, without the indent. indentBlock breaks lines at a bare CR and drops control characters, so
// the quote check must use this text and not the stored log.
export function ciLogBody(text: string | null): string {
  return indentBlock(Bun.stripANSI((text ?? "").replaceAll("\r\n", "\n")).trimEnd()).replaceAll(/^ {4}/gm, "");
}

// AC-B401: context/ci-log.md of a look, and of the fix of its finding. files: the files that the PR changes.
export function ciLogFile(o: {
  build: { name: string } | null;
  head: string;
  text: string | null;
  facts?: readonly string[];
  files?: readonly string[];
  finding?: CiLook["result"];
  read?: CiLook["read"];
}): ContextFile {
  const build = o.build ? ` "${oneLine(o.build.name)}"` : "";
  const files = (o.files ?? []).map(oneLine);
  const more = files.length > CI_FILES_MAX ? ` and ${files.length - CI_FILES_MAX} more` : "";
  const facts = [
    ...(files.length ? [`This PR changes these files: ${files.slice(0, CI_FILES_MAX).join(", ")}${more}.`] : []),
    ...(o.facts ?? []),
  ];
  return {
    name: "ci-log.md",
    text: [
      "# Build log",
      "",
      `The build${build} of commit ${shortHash(o.head)} failed.`,
      "",
      ...(o.finding ? ["## Finding of the run before", "", `${CAUSED[o.finding.caused]} ${oneLine(o.finding.why)}`, ""] : []),
      ...(o.finding?.lines.length ? [...o.finding.lines.map((l) => `    ${oneLine(l)}`), ""] : []),
      ...(facts.length ? ["## Facts from the app", "", ...facts.map((x) => `- ${x}`), ""] : []),
      "## Log",
      "",
      `${LOG_PART[o.read ?? "paste"]} Each line has a 4-space indent.`,
      "",
      indentBlock(ciLogBody(o.text) || "(no log)"),
      "",
    ].join("\n"),
  };
}
// read of CiLook. tail: the app cut the start.
const LOG_PART: Record<NonNullable<CiLook["read"]> | "paste", string> = {
  paste: `This is the end of the log, at most the last ${OUTPUT_TAIL / 1024} KB.`,
  whole: "This is the whole log. Its newest lines are at the end of this file.",
  tail: `The log is too long, so its start is cut. These are its last ${MAX_LOG_BYTES / 1024 ** 2} MB. The newest lines are at the end of this file.`,
};
const CI_FILES_MAX = 200;
const CAUSED: Record<NonNullable<CiLook["result"]>["caused"], string> = {
  change: "This PR broke the build.",
  other: "Something else broke the build.",
  unclear: "The cause is not clear.",
};

// jenkins-logs.md section 2: "app build passed, QA tests failed." with the states of Bitbucket. total: the count of all builds of the
// commit, which can be more than the list holds.
const BUILD_WORD: Record<string, string> = { SUCCESSFUL: "passed", FAILED: "failed", INPROGRESS: "running", CANCELLED: "cancelled" };
export function buildList(list: readonly BuildStatus[], total = list.length): string {
  if (!list.length) return "no build status.";
  const cut = total > list.length ? ` Only ${list.length} of ${total} builds are listed.` : "";
  return `${list.map((b) => `${oneLine(b.name)} ${BUILD_WORD[b.state] ?? "unknown"}`).join(", ")}.${cut}`;
}
const buildTotal = (c: BuildCounts) => c.successful + c.inProgress + c.failed + c.cancelled + c.unknown;

type Point = { id: number; payload: FindingPayload };
type FindingPushback = NonNullable<FindingPayload["pushback"]>;

// The points of the own review that the loop fixes: confirmed blocker and major findings (spec.md section 6.7).
export const mustFix = (points: Point[]) => points.filter((p) => mustFixPoint(p.payload));

// pushback.md section 6.23.3: the header of failure.md after the own review. The critic has no check step (part-session.md section 2.7).
export const REVIEW_HEAD =
  "A second Claude run reviewed this part. Its check step confirmed these points. Judge each one against the code and the plan.";
export const CRITIC_HEAD =
  "A quick second Claude run reviewed the added lines of this part. Judge each point against the code and the plan.";

// context/failure.md of a judging run: the points with path:line, and the check reason and evidence of each checked point.
// The points of "Fix selected": the open points in ids. No ids: all open points.
const picked = <T extends { id: number }>(points: T[], ids: readonly number[]) =>
  ids.length ? points.filter((p) => ids.includes(p.id)) : points;

export function reviewFailure(points: Point[], head = REVIEW_HEAD): ContextFile {
  const out = ["# Review points", "", head, ""];
  for (const { id, payload: f } of points) {
    out.push(`## Point ${id}: ${f.severity} at ${oneLine(f.path)}:${f.line}`, "", indentBlock(f.body.trim() || "(no text)"), "");
    const lines = [
      ...(f.trigger?.trim() ? [`- Trigger: ${oneLine(f.trigger)}`] : []),
      ...(f.verify?.reason ? [`- Check: ${oneLine(f.verify.reason)}`] : []),
      ...(f.verify?.evidence ? [`- Evidence: ${oneLine(f.verify.evidence)}`] : []),
    ];
    if (lines.length) out.push(...lines, "");
  }
  return { name: "failure.md", text: out.join("\n") };
}

// spec.md section 6.21.5: context/failure.md of the step after a shell step whose Bash commands wrote new files. files: the new files
// that are still on disk. A failure.md or comments.md of the step keeps its name and text, and this section follows it.
export function bashFailure(failure: ContextFile | undefined, files: readonly string[]): ContextFile | undefined {
  if (!files.length) return failure;
  const out = [
    "# New files that are not committed",
    "",
    "A Bash command of the last step wrote these new files. The app commits a new file only when the Write tool wrote it. Leave out a file that the step does not need.",
    "",
    ...files.map((p) => `- ${bashLine(p)}`),
    "",
  ].join("\n");
  return { name: failure?.name ?? "failure.md", text: failure ? `${failure.text.trimEnd()}\n\n${out}` : out };
}

type PartRow = {
  id: number;
  ord: number;
  kind: PartKind;
  title: string;
  branch: string;
  base_branch: string;
  state: PartState;
  head: string | null;
  pushed: string | null;
  keys_json: string | null;
  start_mode: StartMode | null;
  after_part: number | null;
  base_commit: string | null;
  spec_dir: string | null;
  adopted: number;
  override: number;
  blocked_json: string | null;
  remote_pr: number | null;
  pin_wait: string | null;
};

type Ctx = {
  db: Database;
  id: number;
  t: TaskRow;
  part: PartRow;
  wt: Worktree;
  base: string;
  // spec.md section 6.20.6: the Jira key, the name in commit messages, the title, and the plan folder of the part. The task key, the task
  // title, and task.spec_dir for a task without sub-tasks.
  key: string;
  label: string;
  title: string;
  specDir: string;
  docs: Docs;
  plan: Plan;
  budget: number;
  // "Keep one PR": the line budget stops the part no more.
  keep: boolean;
  exclude: string[];
  testGlobs: string[] | null;
  who: { name: string; email: string } | null;
  profile: Profile;
  // Every repository of the part folder, main first (spec.md section 6.16.5). One entry for a task with one repository.
  trees: RepoTree[];
  // build: the build of the part, in state implementing. instruct and update (spec.md section 6.18): one step on a built part, also in
  // state ready.
  mode: DriverMode;
  // part-session.md section 9.3.3: the phase of the part. The build, follow-up, and update drivers track it.
  // rounds: the review rounds of this driver. continues: the automatic continues of this driver. waited: a run or a step of this part
  // set its own reason.
  phase: Phase | null;
  rounds: number;
  continues: number;
  waited: boolean;
  // The first follow-up row that this driver ran, or null. Each later run of that follow-up has a higher row ID.
  follow: number | null;
};

// The texts of the reason question.
const askText = (asks: { text: string }[]) =>
  asks.length === 1 ? `Needs you: Claude asks: ${oneLine(asks[0]?.text ?? "")}` : `Needs you: Claude has ${asks.length} questions.`;
const pushbackText = (n: number, ord: number) =>
  `Needs you: Claude disagrees with ${n === 1 ? "1 review point" : `${n} review points`} of part ${ord}. Judge ${n === 1 ? "it" : "them"}.`;

type DriverMode = "build" | "instruct" | "update" | "look";
// ps4-plan.md section 2.5: the rows of a follow-up run, which map to the phase following.
export const FOLLOW = "(kind = 'instruct' OR (kind = 'fix' AND item IN ('points', 'pushback')))";
const isFollow = (r: { kind: string; item: string | null }) =>
  r.kind === "instruct" || (r.kind === "fix" && (r.item === "points" || r.item === "pushback"));
// fix-setup-checks.md section 6.2: a repair row is a fix row with item repair. It leaves no work of its own.
const NOT_REPAIR = "NOT (kind = 'fix' AND item IS 'repair')";
const isRepair = (r: { kind: string; item: string | null }) => r.kind === "fix" && r.item === "repair";
// jenkins-logs.md section 4: a look is a row of kind question with item ci. No other row has that kind, so no query of the build reads it.
const LOOK = { kind: "question", item: "ci" } as const;
const OTHER_PRS_MAX = 20;
// What a driver does first with the uncommitted work of each part that builds (build-redesign.md section 2.2). false: nothing. true:
// the Continue rule.
type Reset = boolean;

const Q = {
  parts: `SELECT id, ord, kind, title, branch, base_branch, state, head, pushed, keys_json, start_mode, after_part, base_commit, spec_dir,
    adopted, override, blocked_json, remote_pr, pin_wait FROM task_part WHERE task = $task ORDER BY ord`,
  // spec.md section 6.20.6, Start of a part: its branch, its base branch and commit, and the lease of Continue.
  partStart: `UPDATE task_part SET branch = $branch, base_branch = $base, base_commit = $commit, pushed = $pushed, updated_at = $now
    WHERE id = $id AND state = 'planned'`,
  // large-repos.md table 7.3: the reason of the button "Wait for the merge" that the app has no more. It has no cause, and no other reason
  // names a planned part without a cause and a step.
  oldWait: `SELECT t.id FROM task t JOIN task_part p ON p.task = t.id AND p.id = json_extract(t.blocked_json, '$.part')
    WHERE t.state = 'implementing' AND p.state = 'planned' AND json_extract(t.blocked_json, '$.kind') = 'error'
    AND json_extract(t.blocked_json, '$.step') IS NULL AND COALESCE(json_extract(t.blocked_json, '$.cause'), 'lower_repo') = 'lower_repo'`,
  // The row of another repository in the part below (table 7.3, "Update from").
  belowRow: `SELECT x.state, x.pointer_state FROM task_part p JOIN task_pr x ON x.part = p.id AND x.task_repo = $repo
    WHERE p.id = $part AND p.branch = $branch`,
  // The open or declined PR of the part below, whose commit the target took with the main PR of that part.
  belowPr: "SELECT state FROM task_pr WHERE part = $part AND task_repo = $repo AND head = $head AND state IN ('pr_open', 'declined')",
  pinWait: "UPDATE task_part SET pin_wait = $wait WHERE id = $id",
  found: "SELECT found_json FROM task_subtask WHERE task = $task AND key = $key",
  // pushed: the lease of the first push, the fetched remote head for Continue (spec.md section 6.16.4).
  insertPart: `INSERT INTO task_part (task, ord, kind, title, branch, base_branch, pushed, state, created_at, updated_at)
    VALUES ($task, $ord, $kind, $title, $branch, $base, $pushed, $state, $now, $now) RETURNING id`,
  setBase: "UPDATE task SET base_commit = $base WHERE id = $id",
  attempt: "SELECT COALESCE(MAX(attempt), 0) + 1 AS n FROM task_step WHERE part = $part AND kind = $kind AND item = $item",
  committed: "SELECT 1 FROM task_step WHERE part = $part AND kind = 'commit' AND item = $item AND state = 'ok' AND id > $after",
  // ps6-ps7-plan.md AC-B392: the comment runs of a part that judged their threads and wait for the commit of their fixes.
  undrafted: `SELECT id FROM task_step WHERE part = $part AND kind = 'instruct'
    AND json_extract(detail_json, '$.instruct.comments.verdicts') IS NOT NULL AND json_extract(detail_json, '$.instruct.comments.drafted') = 0
    ORDER BY id`,
  prHeads: "SELECT id, project, repo, pr_id, my_role, source_head FROM pull_request WHERE id = $id",
  partPr: "SELECT pr FROM task_part WHERE id = $id",
  // The merged submodules. pin: the parent still points at the task branch commit.
  mergedSubs: "SELECT task_repo, head IS NOT base_commit AS pin FROM task_pr WHERE part = $part AND state = 'merged'",
  // The update took the pointer of the base (tasks/pr.ts moved, subHead, and pointed). onBase: the base branch on the server holds it. A
  // row at its start commit has no change, so it moves too.
  pinMoved: `UPDATE task_pr SET head = $commit, base_commit = $commit, error = NULL, pointer_state = iif($onBase, 'merged_commit', pointer_state)
    WHERE part = $part AND task_repo = $repo AND (state = 'merged' OR head = base_commit)`,
  // Before the write of head and base: an undo of that move gives the button back.
  pinBack: `UPDATE task_pr SET pointer_state = 'task_branch'
    WHERE part = $part AND task_repo = $repo AND state = 'merged' AND head IS base_commit AND $head IS NOT $base`,
  // build-record.md section 15.4: the PR of a changed repository of a part. The main repository has its PR in task_part.pr.
  repoPr: "SELECT pr FROM task_pr WHERE part = $part AND task_repo = $repo",
  stepPart: "SELECT part FROM task_step WHERE id = $id",
  lastStep: "SELECT MAX(id) AS id FROM task_step WHERE part = $part",
  // The merged parts of the app whose commit head no push sent and that noteUnsent did not check yet at this head.
  unsentParts: `SELECT p.id, p.task, r.source_head AS source FROM task_part p LEFT JOIN pull_request r ON r.id = p.pr WHERE p.state = 'merged' AND p.adopted = 0
    AND p.remote_pr IS NOT NULL AND p.head IS NOT NULL AND p.head IS NOT p.pushed AND p.head IS NOT r.source_head
    AND EXISTS (SELECT 1 FROM task_step s WHERE s.part = p.id)
    AND NOT EXISTS (SELECT 1 FROM task_step s WHERE s.part = p.id AND json_extract(s.detail_json, '$.unsent.head') = p.head)`,
  lines: "UPDATE task_part SET lines = $lines, files = $files, updated_at = $now WHERE id = $id",
  clone: "SELECT path FROM repo_clone WHERE project = $project AND repo = $repo",
  points: "SELECT id, payload_json FROM review_item WHERE run = $run AND kind = 'finding' ORDER BY id",
  question: `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, step, asked_at, cause)
    VALUES ($task, 'loop', $round, $ord, $text, $why, $kind, $options, $recommended, $step, $now, 'decision')`,
  openLoop: "SELECT * FROM task_question WHERE task = $task AND source = 'loop' AND state = 'open' ORDER BY id",
  // spec.md section 6.25.4: the waiting reasons that an answer ends.
  clearAsked: `UPDATE task_part SET blocked_json = NULL WHERE task = $task AND json_extract(blocked_json, '$.kind') = 'question'
    AND json_extract(blocked_json, '$.step') = $step`,
  step: "SELECT id, part, kind, item, state, detail_json FROM task_step WHERE id = $id AND task = $task",
  rowAttempt: "SELECT attempt FROM task_step WHERE id = $id",
  stepState: "SELECT state FROM task_step WHERE id = $id",
  // spec.md section 6.18.2: "I<n>" names the rows of the n-th Tell Claude send; "U<n>" the rows of the n-th update.
  sends: "SELECT COUNT(*) AS n FROM task_step WHERE task = $task AND kind = $kind",
  restarts: `SELECT id, part, item, detail_json FROM task_step WHERE task = $task AND kind = 'update'
    AND json_extract(detail_json, '$.update.result') = 'restart' AND COALESCE(json_extract(detail_json, '$.update.recovered'), 0) = 0`,
  // AC-PRG330: the folders of an ended task belong to the user.
  restartTasks: `SELECT DISTINCT s.task FROM task_step s JOIN task t ON t.id = s.task WHERE s.kind = 'update'
    AND t.state NOT IN ('done', 'failed') AND json_extract(s.detail_json, '$.update.result') = 'restart'
    AND COALESCE(json_extract(s.detail_json, '$.update.recovered'), 0) = 0`,
  baseCommit: "UPDATE task SET base_commit = $base WHERE id = $id",
  // spec.md section 6.20.8: the base commit of a part with its own base.
  partBase: "UPDATE task_part SET base_commit = $base, updated_at = $now WHERE id = $id",
  override: "UPDATE task_part SET override = 1, updated_at = $now WHERE id = $id AND state = 'planned'",
  // self-approved-plans.md section 5.8: the planned parts on top of a dropped part build on the part below it, else on the target.
  // spec-pr-path.md SP-5: $early also moves a ready part with no PR yet. Its base commit stays. SP-6: $moved is the part whose PR the drop
  // moved to the target on the server.
  repoint: `UPDATE task_part SET after_part = $to, base_branch = COALESCE((SELECT branch FROM task_part WHERE id = $to), $target),
    updated_at = $now WHERE task = $task AND after_part = $from
    AND (state = 'planned' OR ($early = 1 AND state = 'self_reviewed') OR id = $moved)`,
  repoBase: "UPDATE task_repo SET base_commit = $base WHERE id = $id",
  repoPin: "UPDATE task_repo SET pinned = $pinned, base_commit = $base WHERE id = $id",
  prBase: "UPDATE task_pr SET base_commit = $base, head = $head WHERE part = $part AND task_repo = $repo",
  prBases: "SELECT task_repo, base_commit FROM task_pr WHERE part = $part",
  prHead: "UPDATE task_pr SET head = $head WHERE part = $part AND task_repo = $repo",
  partPushed: "UPDATE task_part SET pushed = $pushed WHERE id = $part",
  prPushed: "UPDATE task_pr SET pushed = $pushed WHERE part = $part AND task_repo = $repo",
  pushedHead: "SELECT pushed FROM task_part WHERE id = $id",
  partHead: "UPDATE task_part SET head = $head, updated_at = $now WHERE id = $id",
  subLines: "UPDATE task_pr SET lines = $lines, files = $files WHERE part = $part AND task_repo = $repo",
  subLease: `INSERT INTO task_pr (part, task_repo, branch, base_branch, base_commit, head, pushed, state)
    VALUES ($part, $repo, $branch, $base, $commit, $lease, $lease, 'changed') ON CONFLICT (part, task_repo) DO NOTHING`,
  target: "UPDATE task SET target_branch = $branch, base_commit = $base WHERE id = $id",
  partBranch: "UPDATE task_part SET base_branch = $branch WHERE task = $task AND state NOT IN ('merged', 'abandoned')",
  repoBranch: "UPDATE task_repo SET base_branch = $branch, base_commit = $base WHERE id = $id",
  prBranch: `UPDATE task_pr AS x SET base_branch = $branch WHERE x.task_repo = $repo AND NOT ${ENDED_PR}`,
  // One mark per started part, because each part takes the new base with its own update. A submodule starts at a gitlink, not at its base
  // head, so a part that starts later gets the mark too (laterBase, startMarks).
  basePicked: `INSERT OR IGNORE INTO task_base_change (part, task_repo) SELECT p.id, r.id FROM task_part p JOIN task_repo r ON r.task = p.task
    WHERE p.task = $task AND p.adopted = 0 AND p.state <> 'planned' AND (r.id = $id OR ($main = 1 AND r.role = 'main'))`,
  laterBase: "UPDATE task_repo SET base_changed = 1 WHERE id = $id AND role = 'submodule'",
  startMarks: `INSERT OR IGNORE INTO task_base_change (part, task_repo) SELECT p.id, r.id FROM task_part p JOIN task_repo r ON r.task = p.task
    WHERE p.id = $part AND r.base_changed = 1`,
  baseTaken: "DELETE FROM task_base_change WHERE part = $part AND task_repo = $repo",
  baseBack: "INSERT OR IGNORE INTO task_base_change (part, task_repo) VALUES ($part, $repo)",
  // library-again.md section 5: the rounds of a repository. sent: a push of the app sent the source commit of the PR.
  roundPr: `SELECT x.base_commit, x.pushed, x.base_branch, x.remote_pr, p.source_head, p.target_branch, EXISTS (SELECT 1 FROM task_step s
      WHERE s.part = x.part AND s.kind = 'push' AND s.item = $name AND s.detail_json ->> '$.sent' = p.source_head) AS sent
    FROM task_pr x LEFT JOIN pull_request p ON p.id = x.pr WHERE x.id = $id`,
  mergedSource: "SELECT source_head FROM pull_request WHERE id = $id AND state = 'MERGED'",
  works: "SELECT 1 FROM task_step WHERE task = $task AND state = 'running'",
  roundBusy: "SELECT 1 FROM task_step WHERE part = $part AND state = 'running'",
  // step: undoTarget reads it.
  roundStart: `UPDATE task_pr SET state = 'changed', base_branch = $target, base_commit = $base, pr = NULL, remote_pr = NULL, pushed = NULL,
      pointer_state = NULL, error = NULL, branch = $branch,
      earlier_json = json_insert(COALESCE(earlier_json, '[]'), '$[#]',
        json_object('pr', pr, 'remotePr', remote_pr, 'branch', branch, 'pushed', pushed, 'base', base_branch,
          'step', (SELECT max(id) FROM task_step WHERE part = task_pr.part)))
    WHERE id = $id AND state = 'merged' AND head = $head`,
  roundBase: "SELECT earlier_json ->> '$[#-1].base' AS base FROM task_pr WHERE id = $id",
  roundOther: "UPDATE task_pr SET other_head = head WHERE id = $id AND state = 'merged' AND head = $head",
  // The branch names of every task in one repository, also of the merged PRs and of rounds that sent nothing.
  repoNames: `WITH r AS (SELECT q.id, q.task FROM task_repo q JOIN task t ON t.id = q.task
      WHERE COALESCE(q.project, t.project) = $project COLLATE NOCASE AND COALESCE(q.repo, t.repo) = $repo COLLATE NOCASE)
    SELECT p.branch FROM task_part p WHERE p.task IN (SELECT task FROM r)
    UNION SELECT x.branch FROM task_pr x WHERE x.task_repo IN (SELECT id FROM r)
    UNION SELECT e.value ->> '$.branch' FROM task_pr x, json_each(x.earlier_json) e WHERE x.task_repo IN (SELECT id FROM r)`,
  // The branches of the task. A part on top can hold the commits of the part below.
  roundNames: `SELECT branch FROM task_part WHERE task = $task UNION SELECT x.branch FROM task_pr x JOIN task_part p ON p.id = x.part
    WHERE p.task = $task UNION SELECT e.value ->> '$.branch' FROM task_part p JOIN task_pr x ON x.part = p.id, json_each(x.earlier_json) e
    WHERE p.task = $task`,
  // onBase: the base branch on the server has the commit that the parent points at. Without it, the parent needs the pointer move. null: no
  // submodule.
  // to: the base branch that the row had its last commits compared with.
  roundNone: `UPDATE task_pr SET base_commit = head, base_branch = $to,
      pointer_state = CASE $onBase WHEN 1 THEN 'merged_commit' WHEN 0 THEN 'task_branch' ELSE pointer_state END
    WHERE id = $id AND state = 'merged' AND head = $head`,
  roundBack: `UPDATE task_pr SET state = 'merged', error = NULL, base_commit = head, base_branch = $to, pr = earlier_json ->> '$[#-1].pr',
      remote_pr = earlier_json ->> '$[#-1].remotePr', branch = earlier_json ->> '$[#-1].branch', pushed = earlier_json ->> '$[#-1].pushed',
      pointer_state = CASE $onBase WHEN 1 THEN 'merged_commit' WHEN 0 THEN 'task_branch' END,
      earlier_json = iif(json_array_length(earlier_json) = 1, NULL, json_remove(earlier_json, '$[#-1]'))
    WHERE id = $id AND earlier_json IS NOT NULL AND pushed IS NULL AND remote_pr IS NULL AND head = $head`,
  // add-repo.md WAR-6: the open changes of the parts below in the added repositories. This part does not have them.
  belowAdded: `WITH RECURSIVE below (id) AS (SELECT after_part FROM task_part WHERE id = $part AND start_mode = 'stack'
      UNION SELECT p.after_part FROM task_part p JOIN below b ON p.id = b.id WHERE p.start_mode = 'stack')
    SELECT x.part, x.branch, r.project, r.repo FROM task_pr x JOIN task_part p ON p.id = x.part JOIN task_repo r ON r.id = x.task_repo
    WHERE x.part IN below AND p.state <> 'abandoned' AND r.role = 'added' AND x.state <> 'merged' AND x.head <> x.base_commit ORDER BY x.id`,
  // spec.md section 6.21: the last run of one step, the allow blocks of a part, and the steps of a task that asked to allow commands.
  lastRun: `SELECT detail_json FROM task_step WHERE part = $part AND kind = $kind AND item = $item AND run IS NOT NULL
    ORDER BY id DESC LIMIT 1`,
  // spec.md section 6.21.5: the last Claude step of a part that ended.
  lastClaude: `SELECT detail_json FROM task_step WHERE part = $part AND kind IN ('tests', 'implement', 'fix', 'instruct', 'resolve')
    AND ${NOT_REPAIR} AND ended_at IS NOT NULL ORDER BY id DESC LIMIT 1`,
  // build-redesign.md section 2.2: the rows of a part after its last commit, with the run end of each Claude step.
  work: `SELECT s.id, s.kind, s.item, s.state, s.attempt, s.run, json_extract(s.detail_json, '$.patch') AS patch,
      CASE WHEN s.kind IN ('tests', 'implement', 'fix', 'instruct', 'resolve') THEN s.detail_json END AS detail_json,
      r.status AS run_status, r.error_kind, r.error_text
    FROM task_step s LEFT JOIN review_run r ON r.id = s.run
    WHERE s.part = $part AND s.id > COALESCE((SELECT MAX(id) FROM task_step WHERE part = $part AND kind = 'commit'), 0) ORDER BY s.id`,
  allowBlocks: "SELECT COUNT(*) AS n FROM task_step WHERE part = $part AND json_extract(detail_json, '$.allowAsk') IS NOT NULL",
  allowAsks: "SELECT detail_json FROM task_step WHERE task = $task AND json_extract(detail_json, '$.allowAsk') IS NOT NULL",
  // add-repo.md section 4.1: a part whose runs may ask for a repository.
  mayAskRepo: "SELECT 1 FROM task_part WHERE id = $part AND kind <> 'spec'",
  // spec.md section 6.7, Baseline: the checks on the part base, and whether the part ran them or a Claude step already.
  baseline: `SELECT detail_json FROM task_step WHERE part = $part AND kind = 'check' AND item = 'base' AND state IN ('ok', 'failed')
    ORDER BY id DESC LIMIT 1`,
  // fix-setup-checks.md section 6.1: a repair row changes no file, so the baseline still runs after it.
  started: `SELECT 1 FROM task_step WHERE part = $part AND ((kind IN ('tests', 'implement', 'fix', 'instruct', 'resolve') AND ${NOT_REPAIR})
    OR (kind = 'check' AND item = 'base' AND state IN ('ok', 'failed'))) LIMIT 1`,
  // fix-setup-checks.md sections 5.3 and 6.1: the oldest waiting repair row of a part, and the repair rows that the user started. A row
  // that the loop wrote again for the same click, and a row that a stop cancelled before its run, do not count.
  repair: `SELECT id FROM task_step WHERE part = $part AND kind = 'fix' AND item = 'repair' AND state = 'waiting' AND id > ${MARK}
    ORDER BY id LIMIT 1`,
  repairs: `SELECT COUNT(*) AS n FROM task_step WHERE part = $part AND kind = 'fix' AND item = 'repair' AND id > ${MARK}
    AND json_extract(detail_json, '$.repair.again') IS NOT 1 AND NOT (state = 'cancelled' AND run IS NULL)`,
  lastRepair: `SELECT detail_json FROM task_step WHERE part = $part AND kind = 'fix' AND item = 'repair' AND state = 'ok' AND id > ${MARK}
    ORDER BY id DESC LIMIT 1`,
  // The check row before a fix row of the gate: its failure.md came from that row.
  checkBefore: `SELECT id FROM task_step WHERE part = $part AND kind = 'check' AND item = $item AND id < $id ORDER BY id DESC LIMIT 1`,
  // part-session.md section 2.6: the last gate checks of a part (every check but setup and the baseline), and a Claude step after them.
  lastGate: `SELECT id, state, detail_json FROM task_step WHERE part = $part AND kind = 'check' AND item NOT IN ('setup', 'base')
    ORDER BY id DESC LIMIT 1`,
  claudeAfter: `SELECT 1 FROM task_step WHERE part = $part AND id > $id AND kind IN ('tests', 'implement', 'fix', 'instruct', 'resolve')
    LIMIT 1`,
  // The rerun mark of "Run the checks again" needs a gate row that Q.rerun reads.
  markGate: `SELECT id FROM task_step WHERE part = $part AND kind = 'check' AND item NOT IN ('setup', 'base') AND id > ${MARK}
    ORDER BY id DESC LIMIT 1`,
  setupMade: `SELECT json_extract(detail_json, '$.made') AS made FROM task_step WHERE part = $part AND kind = 'check' AND item = 'setup'
    AND id > ${MARK}`,
  claudeRan: `SELECT 1 FROM task_step WHERE part = $part AND run IS NOT NULL
    AND kind IN ('tests', 'implement', 'fix', 'instruct', 'resolve') AND ${NOT_REPAIR} AND id > ${MARK} LIMIT 1`,
  buildCommit: `SELECT 1 FROM task_step WHERE part = $part AND kind = 'commit' AND item = 'build' AND state = 'ok' AND id > ${MARK}
    LIMIT 1`,
  partCommits: `SELECT id FROM task_step WHERE part = $part AND kind = 'commit' AND state = 'ok' AND item != 'restart' AND id > ${MARK}
    ORDER BY id`,
  // ps4-plan.md section 1 item 4: a critic row is a review row with item critic. It is no own review.
  reviewsAfter: `SELECT run FROM task_step WHERE part = $part AND kind = 'review' AND item = 'review' AND state = 'ok' AND run IS NOT NULL
    AND id > $after`,
  // ps4-plan.md section 2.2, guard critic: a critic row that ended ok or failed after the restart mark. A cancelled critic runs again,
  // and so does a critic that an app restart cut (tasks.ts SQL.failSteps).
  criticRan: `SELECT 1 FROM task_step WHERE part = $part AND kind = 'review' AND item = 'critic' AND state IN ('ok', 'failed')
    AND id > ${MARK} LIMIT 1`,
  // The points of a review run that the user did not discard (an accepted push-back, pushback.md section 6.23.5).
  livePoints: "SELECT id, payload_json FROM review_item WHERE run = $run AND kind = 'finding' AND status <> 'discarded' ORDER BY id",
  item: "SELECT id, run, payload_json FROM review_item WHERE id = $id AND kind = 'finding' AND status <> 'discarded'",
  setPayload: "UPDATE review_item SET payload_json = $payload, revision = revision + 1 WHERE id = $id",
  skipFix:
    "UPDATE review_item SET payload_json = json_set(payload_json, '$.skipFix', json('true')), revision = revision + 1 WHERE id = $id",
  discard: "UPDATE review_item SET status = 'discarded', payload_json = $payload, revision = revision + 1 WHERE id = $id",
  // pushback.md section 6.23.4 item 3: the push-back questions of one judging run share one round.
  round: "SELECT COALESCE(MAX(round), 0) + 1 AS n FROM task_question WHERE task = $task",
  pushback: `INSERT INTO task_question (task, source, round, ord, text, why, kind, options_json, recommended, step, point, asked_at)
    VALUES ($task, 'loop', $round, $ord, $text, $why, 'choice', $options, NULL, $step, $point, $now)`,
  // pushback.md section 6.23.6: the accepted push-backs of a part for context/history.md of its next own review.
  // User decision of 2026-11-14: Start again drops them, so only the reviews after the restart mark count.
  accepted: `SELECT i.id, i.payload_json FROM review_item i JOIN task_step s ON s.run = i.run WHERE s.part = $part AND s.kind = 'review'
    AND s.item = 'review' AND i.kind = 'finding' AND i.status = 'discarded' AND json_extract(i.payload_json, '$.pushback') IS NOT NULL
    AND s.id > ${MARK} ORDER BY i.id`,
  // The last own review of one repository at one head that ended ok (spec.md section 6.7).
  reviewAt: `SELECT s.id, s.run FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.part = $part AND s.kind = 'review'
    AND s.state = 'ok' AND r.idem_key LIKE $key ORDER BY s.id DESC LIMIT 1`,
  // An own review of one changed repository that ended ok, after the work commit at any head, or at the head of at.
  subReviewed: `SELECT 1 FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.part = $part AND s.kind = 'review' AND s.item = 'review'
    AND s.state = 'ok' AND ((s.id > $after AND r.idem_key LIKE $row) OR r.idem_key LIKE $at) LIMIT 1`,
  redBeforeSeen: `SELECT 1 FROM task_step WHERE part = $part AND kind = 'check' AND item = $item
    AND json_extract(detail_json, '$.redBefore') = 1 AND id > ${MARK} LIMIT 1`,
  rerun: `SELECT id FROM task_step WHERE part = $part AND json_extract(detail_json, '$.rerun') = 1 AND id > ${MARK}`,
  ensureSettings: `INSERT INTO repo_task_settings (project, repo, updated_at) VALUES ($project, $repo, $now)
    ON CONFLICT (project, repo) DO NOTHING`,
  // spec.md section 6.7, Spec change: the newest proposal of one step. cancelled: the user rejected it.
  lastSpecChange: `SELECT state, detail_json FROM task_step WHERE part = $part AND kind = 'spec_change' AND item = $item
    ORDER BY id DESC LIMIT 1`,
  // spec.md section 6.18.2: the newest send or update of a task. ps4-plan.md section 2.2, guard follow: the oldest waiting follow-up row
  // of a part, the newest follow-up row of a part, and the newest follow-up row of one item.
  lastBuilt: `SELECT id, kind FROM task_step WHERE task = $task AND kind IN ('instruct', 'update') AND item IS NOT '${RESTART_ITEM}'
    ORDER BY id DESC LIMIT 1`,
  follow: `SELECT id, kind, item FROM task_step WHERE part = $part AND state = 'waiting' AND ${FOLLOW} ORDER BY id LIMIT 1`,
  // spec.md section 6.18.2: the newest "Fix it anyway" of a part, when a Stop ended it before its run.
  stoppedFix: `SELECT id, part FROM task_step WHERE state = 'cancelled' AND run IS NULL AND id = (SELECT MAX(id) FROM task_step
    WHERE part = $part AND kind = 'fix' AND item = 'pushback' AND id > ${MARK})`,
  newestFollow: `SELECT id, item FROM task_step WHERE part = $part AND ${FOLLOW} ORDER BY id DESC LIMIT 1`,
  lastFollow: `SELECT id, part FROM task_step WHERE part = $part AND item = $item AND ${FOLLOW} ORDER BY id DESC LIMIT 1`,
  openFollow: `SELECT MAX(id) AS id FROM task_step WHERE part = $part AND state IN ('waiting', 'running') AND ${FOLLOW}`,
  // ps4-plan.md WP-7: a waiting row that never ran takes the next ID when newer rows of its part exist. The guards read rows by ID order.
  renew: `UPDATE task_step SET id = (SELECT MAX(id) + 1 FROM task_step), ord = (SELECT MAX(ord) + 1 FROM task_step WHERE task = $task),
      started_at = $now
    WHERE id = $id AND state = 'waiting' AND run IS NULL AND EXISTS (SELECT 1 FROM task_step WHERE part = $part AND id > $id)
    RETURNING id`,
  // part-session.md section 9.4 rule 6 and ps4-plan.md section 2.6: held lives in the row of its part only.
  held: "SELECT 1 FROM task_part WHERE id = $id AND json_extract(blocked_json, '$.kind') = 'held'",
  hold: "UPDATE task_part SET blocked_json = $b, updated_at = $now WHERE id = $id AND task = $task AND blocked_json IS NULL",
  unhold: `UPDATE task_part SET blocked_json = NULL, updated_at = $now WHERE id = $id AND task = $task
    AND json_extract(blocked_json, '$.kind') = 'held'`,
  bump: "UPDATE task SET version = version + 1, updated_at = $now WHERE id = $id AND version = $version",
  running: "SELECT 1 FROM task_step WHERE task = $task AND state = 'running'",
  open: "SELECT id, kind, item, state FROM task_step WHERE part = $part AND state IN ('waiting', 'running') ORDER BY id",
  // ps4-plan.md section 2.3: unpushed is task_part.pushed NULL with no pushed task_pr row of the part.
  // A merged PR of an earlier round had a push.
  pushedPr: "SELECT 1 FROM task_pr WHERE part = $part AND (pushed IS NOT NULL OR earlier_json IS NOT NULL) LIMIT 1",
  gotCommits: `SELECT detail_json FROM task_step WHERE part = $part AND kind = 'update' AND state = 'ok'
    AND json_extract(detail_json, '$.updateFrom') = 'branch'`,
  // AC-PRG118: a push of the part got no answer, in any of its repositories.
  lostPush: "SELECT 1 FROM task_step WHERE part = $part AND kind = 'push' AND json_extract(detail_json, '$.lost') = 1 LIMIT 1",
  // Skip and Start again: the reasons and the open loop questions of the part go. Start again also drops the old heads.
  clearPart: "UPDATE task_part SET blocked_json = NULL, updated_at = $now WHERE id = $id",
  dropAsks: `DELETE FROM task_question WHERE task = $task AND source = 'loop' AND answer_json IS NULL
    AND step IN (SELECT id FROM task_step WHERE part = $part)`,
  // task-stops.md section 3.3: Continue after a Stop runs the build step of an open question again, so Claude asks it again. A follow-up
  // that ended with a question does not run again (resumed).
  dropBuildAsks: `DELETE FROM task_question WHERE task = $task AND source = 'loop' AND state = 'open'
    AND step IN (SELECT id FROM task_step WHERE ${FOLLOW} IS NOT 1
      AND part IN (SELECT id FROM task_part WHERE task = $task AND state = 'implementing'))`,
  restartPart: "UPDATE task_part SET head = NULL, lines = NULL, files = NULL, updated_at = $now WHERE id = $id",
  dropStep: "DELETE FROM task_step WHERE id = $id",
  dropPrs: "DELETE FROM task_pr WHERE part = $part AND pushed IS NULL AND pr IS NULL AND remote_pr IS NULL AND earlier_json IS NULL",
  // ps4-plan.md section 1 item 8: the previous Claude run of a part, for the arm of a new usage reason.
  prevRun: `SELECT r.error_kind FROM task_step s JOIN review_run r ON r.id = s.run WHERE s.part = $part AND s.id < $step
    AND s.kind <> 'question' ORDER BY s.id DESC LIMIT 1`,
  // jenkins-logs.md section 2: the branch that a PR merges into, and the builds of the other open PRs of its repository.
  prTarget: "SELECT target_branch, target_head FROM pull_request WHERE id = $id",
  otherBuilds: `SELECT p.pr_id, p.source_head, ${BUILD_COLUMNS} FROM pull_request p JOIN pr_build pb ON pb.pr = p.id
    WHERE p.project = $project AND p.repo = $repo AND p.id <> $pr AND p.state = 'OPEN' ORDER BY p.pr_id DESC`,
  // repo: null for the main repository.
  ciPr: `SELECT NULL AS repo, head, pushed FROM task_part WHERE id = $part AND pr = $pr
    UNION ALL SELECT task_repo, head, pushed FROM task_pr WHERE part = $part AND pr = $pr`,
  newestLook: "SELECT id, state FROM task_step WHERE part = $part AND kind = 'question' ORDER BY id DESC LIMIT 1",
  // The tasks whose first reason is an armed usage reason, for the timers after an app restart.
  armed: `SELECT id FROM task WHERE state IN ('implementing', 'ready') AND json_extract(blocked_json, '$.kind') = 'usage'
    AND json_extract(blocked_json, '$.armed') = 1`,
};

// spec.md section 6.21: the steps that can get the Bash tool. The resolve step never does.
const SHELL_STEPS: ReadonlySet<StepMode> = new Set(["implement", "fix", "instruct"]);
// part-session.md section 2.1: the runs of a part session. Resolve runs join it with the resolve gate (WP-5).
const SESSION_MODES: ReadonlySet<StepMode> = new Set(["implement", "fix", "instruct"]);
const NO_FACTS = Object.fromEntries(PHASE_GUARDS.map((k) => [k, false])) as PhaseContext;
// part-session.md section 2.6 item 5: the subject of the commit of each kind of gate.
type Round = "build" | "checks" | "critic" | "review";
// The item of the check and fix rows, the item and subject of the commit, and the step.md of the fix runs of one gate.
type Gate = { check: string; commit: string; subject: string; step: (attempt: number) => ContextFile };

// The patterns that the user refused for this task (D3). They never show again.
const refusedOf = (db: Database, task: number) =>
  new Set(
    (db.query(Q.allowAsks).all({ task }) as { detail_json: string }[]).flatMap((r) =>
      (stepDetail.parse(JSON.parse(r.detail_json)).allowAsk?.decisions ?? []).filter((d) => d.choice === "refuse").map((d) => d.pattern),
    ),
  );

// part-session.md section 9.3.3, guard review: the own review runs of a part after the newest commit of Claude's work. null: the part
// has no such commit.
function reviewsAfterWork(db: Database, part: number, after = workCommit(db, part)): number[] | null {
  return after ? (db.query(Q.reviewsAfter).all({ part, after }) as { run: number }[]).map((r) => r.run) : null;
}

// One git status of each worktree. path: from the main repository root. file: on the disk.
type Change = { xy: string; path: string; file: string };
async function changes(trees: readonly RepoTree[]): Promise<Change[]> {
  const out: Change[] = [];
  for (const t of trees)
    if (t.wt)
      for (const e of await status(t.wt))
        out.push({ xy: e.xy, path: t.full ? `${t.full}/${e.path}` : e.path, file: join(t.wt.repo, ...e.path.split("/")) });
  return out;
}
const pathsOf = (list: readonly Change[]) => list.map((e) => e.path);
const newOf = (list: readonly Change[]) => pathsOf(list.filter((e) => e.xy === "??"));

// The changed paths of every worktree, from the main repository root.
const dirty = async (trees: readonly RepoTree[]) => pathsOf(await changes(trees));

// The repositories of a part that the task changes.
const editTrees = (trees: readonly RepoTree[]) =>
  trees.filter((t): t is RepoTree & { wt: Worktree } => !!t.wt && (t.row.role === "main" || t.row.access === "edit"));

// ps4-plan.md section 1 item 7 (part-session.md section 2.12): Start again writes refs/rl/task/<task>/backup/part-<ord>-<n> at the head
// of each edit repository, with the first n that no cache of the part holds. The app git helper records the writes for the check of a
// step of another part on the same cache (gap 17). Returns the ref.
export async function backupPart(trees: readonly RepoTree[], task: number, ord: number): Promise<string> {
  const ns = `refs/rl/task/${task}/backup`;
  const edits = editTrees(trees).filter((t, k, all) => all.findIndex((x) => x.wt.cache === t.wt.cache) === k);
  let n = 1;
  for (const t of edits)
    for (const ref of (await git([`--git-dir=${t.wt.cache}`, "for-each-ref", "--format=%(refname)", ns], { env: t.wt.env })).split("\n")) {
      const m = /^refs\/rl\/task\/\d+\/backup\/part-(\d+)-(\d+)$/.exec(ref.trim());
      if (m && Number(m[1]) === ord) n = Math.max(n, Number(m[2]) + 1);
    }
  const ref = `${ns}/part-${ord}-${n}`;
  for (const t of edits) {
    const head = await headOf(t.wt);
    // git-update-ref(1): an empty old value refuses a ref that exists.
    await locked(t.wt.cache, () => git([`--git-dir=${t.wt.cache}`, "update-ref", ref, head, ""], { env: t.wt.env }));
  }
  return ref;
}

// ps4-plan.md section 1 item 6: Start again resets each edit repository to its start, as openRepoTrees made its worktree: the part base
// for main, and for each other repository its commit in starts, by task_repo ID. The shared row is the fallback. Then each submodule with
// access read goes to its gitlink there, its parent first, because a run may not start at another commit. runPart then writes the plan
// commit again.
export async function resetToStart(
  trees: readonly RepoTree[],
  task: number,
  base: string,
  starts: ReadonlyMap<number, string>,
  say: Say = log,
) {
  const heads = editTrees(trees).map((t) => {
    const head = t.row.role === "main" ? base : (starts.get(t.row.id) ?? (t.row.role === "added" ? t.row.base_commit : t.row.pinned));
    if (!head) throw new Error(`The repository ${t.full || "main"} has no start commit.`);
    return { taskRepo: t.row.id, head, baseCommit: null, pinned: null, baseChanged: false };
  });
  await resetToPre(trees, heads, say);
  for (const t of [...trees].sort((a, b) => a.row.depth - b.row.depth)) {
    // The reset of the parent removes the folder of a submodule that the start commit does not have.
    if (t.row.role !== "submodule" || t.row.access !== "read" || !t.wt || !existsSync(t.wt.repo)) continue;
    const wt = t.wt;
    const at = await lockedAt(trees, t, base);
    if ((await headOf(wt)) === at) continue;
    await locked(wt.cache, () => keepHead(wt, task, at));
    await resetWorktree(wt, at, [], say);
  }
}

// The app could not put an update back to its preHeads. step: the update step.
class UpdateStuck extends UpdateAbort {
  constructor(
    readonly step: number,
    why: string,
    readonly restart = false,
  ) {
    super(`The app could not put back ${restart ? "the part whose new start" : "the update that"} stopped. ${why}`);
  }
}
// AC-PRG331: the folder has commits that the app did not make, so the app put nothing back. The text names its click.
class HandStop extends UpdateAbort {
  constructor(
    readonly step: number,
    why: string,
    readonly restart = false,
  ) {
    super(why);
  }
}
// get-commits.md: "branch": the commits of the task branch on the server. undefined: the base branches.
type UpdateFrom = StepDetail["updateFrom"];
const NOTHING_NEW = "The server has no commit of this branch that the task can get";
class BaseUnread extends Error {
  constructor(
    readonly branch: string,
    readonly repo: string,
  ) {
    super(`The app could not read ${branch} of ${repo}.`);
  }
}
// The button of the reason kind update is "Try again".
const TRY_AGAIN = 'Click "Try again".';

type StepRow = { id: number; part: number | null; kind: string; item: string | null; state: string; detail_json: string };

// A Claude step of a part that ran a process, with the end of its run.
type Work = {
  id: number;
  kind: StepMode;
  item: string | null;
  state: string;
  attempt: number;
  run_status: string | null;
  error_kind: string | null;
  error_text: string | null;
  detail: StepDetail;
};

// build-redesign.md section 2.2: the work of a part after its last commit. marks: the rows with a saved patch, oldest first; each one
// is a reset of the worktree. reset: the newest mark. all: the Claude steps, oldest first. kept: the steps after reset, whose changes
// the worktree still holds.
function workOf(db: Database, part: number) {
  const rows = db.query(Q.work).all({ part }) as (Omit<Work, "detail"> & {
    run: number | null;
    patch: string | null;
    detail_json: string | null;
  })[];
  const marks = rows.filter((r): r is (typeof rows)[number] & { patch: string } => r.patch !== null);
  const reset = marks.at(-1) ?? null;
  const all: Work[] = rows.flatMap((r) =>
    r.detail_json !== null && r.run !== null ? [{ ...r, detail: stepDetail.parse(JSON.parse(r.detail_json)) }] : [],
  );
  return { marks, reset, all, kept: all.filter((w) => !reset || w.id > reset.id) };
}

// spec.md section 6.18.2: an earlier run of the same follow-up changed files, and the worktree still holds them with no commit. It does
// not matter why the follow-up runs again.
const keptWork = (db: Database, part: number, kind: StepMode, item: string | null) =>
  workOf(db, part).kept.some((w) => w.kind === kind && w.item === item && !w.detail.same);

// A changed submodule or added repository with access edit: its task branch head differs from its base and the diff is not empty
// (spec.md section 6.16.6, Changed repositories).
type ChangedSub = { tree: RepoTree; base: string; head: string };

// onPhase: each phase event of a build driver (part-session.md section 9.7, loop order). The tests read it.
export type PhaseStep = { task: number; part: number; from: Phase; event: PhaseEvent["type"]; to: Phase };
export type LoopOptions = {
  review: ReviewJobs;
  settings: Settings;
  live: Live;
  now?: () => number;
  onPhase?: (s: PhaseStep) => void;
  platform?: NodeJS.Platform;
  // jenkins-logs.md section 4: the click found another build state than the stored one.
  syncNow?: () => unknown;
  // true while the app opens PRs, pushes, or moves a pointer of the task (PrOpener.locks). load() reads it.
  opening?: (id: number) => boolean;
  // The tests set a shorter END_WAIT_MS.
  endWaitMs?: number;
};
// task-stops.md section 3.5: Abandon waits at most this long for the end of the work.
const END_WAIT_MS = 30_000;
export const STILL_WORKS = "Claude is still working on this task. Stop it first.";
export const STILL_ENDS = "The app still waits for the end of the work on this task. The task stays open. Try again in a moment.";

export function createLoop(opts: LoopOptions) {
  const { review, settings, live } = opts;
  const now = opts.now ?? Date.now;
  const platform = opts.platform ?? process.platform;
  const dataDir = review.dataDir;
  // One driver per task. It awaits each step and ends at the first blocked reason. spec.md section 6.20.6: the driver of a task with
  // sub-tasks builds up to buildsAtOnce parts at the same time, so the aborts of one task are a set.
  const drivers = new Map<number, Promise<void>>();
  const slotWaits = new Map<number, () => void>();
  const aborts = new Map<number, Set<AbortController>>();
  // A kick while the driver builds: the driver asks the scheduler again. part: a part that halted in this driver builds again.
  const pokes = new Map<number, (part?: number) => void>();
  // ps4-plan.md WP-4: the parts that a driver or a Skip or Start again works on now, per task. A part is idle when it is in no set and
  // has no open step row.
  const active = new Map<number, Set<number>>();
  // part-session.md section 9.4, usage rules: the timer of the armed usage reason of a task, with its resumeAt.
  const usageTimers = new Map<number, { at: number; timer: ReturnType<typeof setTimeout> }>();
  const enter = <T>(m: Map<number, Set<T>>, id: number, v: T) => m.set(id, (m.get(id) ?? new Set<T>()).add(v));
  const leave = <T>(m: Map<number, Set<T>>, id: number, v: T) => {
    const s = m.get(id);
    s?.delete(v);
    if (s?.size === 0) m.delete(id);
  };
  const abortChecks = (id: number) => {
    for (const a of aborts.get(id) ?? []) a.abort();
  };
  // spec.md section 6.18: the driver of an instruct step or an update, and its Stop. A Stop of them keeps the task state.
  const modes = new Map<number, Exclude<DriverMode, "build">>();
  const stopping = new Set<number>();
  // The base checks that run in the background, so shutdown() awaits them.
  const checking = new Map<number, Promise<unknown>>();
  // The parts that noteUnsent reads now.
  const noting = new Set<number>();
  // The drivers whose work ended and that run only the base check at their end (spec.md section 6.18.5).
  const ending = new Set<number>();
  // AC-PRG333: the number of clicks that end the task now. The app starts no part of such a task by itself. A newer click still starts it.
  const ends = new Map<number, number>();
  let closing = false;

  const changed = (id: number) => {
    live.broadcast("changed", { tasks: [id] });
    const db = settings.db();
    if (db && noteTaskWaits(db, [id], now(), { me: settings.config()?.userSlug ?? null, on: (t) => drivers.has(t) }))
      live.broadcast("events", { count: 1 });
    if (db) rearm(db, id);
  };
  const dto = (db: Database, id: number) => taskDto(db, taskRow(db, id) as TaskRow);
  const conflict = (db: Database, id: number, error: string): TaskResult => {
    const t = taskRow(db, id);
    return t ? { status: 409, error, task: taskDto(db, t) } : { status: 404, error: "Task not found." };
  };
  const blockedOf = (t: TaskRow): TaskBlocked | null => {
    if (t.blocked_json === null) return null;
    const r = taskBlocked.safeParse(JSON.parse(t.blocked_json));
    return r.success ? r.data : null;
  };
  const parts = (db: Database, id: number) => db.query(Q.parts).all({ task: id }) as PartRow[];
  // docs/plans/review-v2/verdict-talk.md section 4.2: a change of the plan stays as it is when its part merged, was declined, or is gone.
  // AC-PRG193: the same while its PR is merged into the branch of another part.
  const partEnded = (db: Database, id: number, part: number | null) => {
    const p = parts(db, id).find((x) => x.id === part);
    return !p || SESSION_ENDS.has(p.state) || inLower(db, taskRow(db, id) as TaskRow, p) !== null;
  };
  const buildingAll = (db: Database, id: number) => parts(db, id).filter((p) => p.state === "implementing");
  const building = (db: Database, id: number) => buildingAll(db, id)[0] ?? null;
  // spec.md section 6.20.6: a reason holds every part of the task. The legacy pause and a wait for the run slot hold no other part.
  const blocks = (t: TaskRow) => t.blocked_json !== null && !softReason(blockedOf(t));

  // Sets the reason while the task builds, or while an instruct step or an update runs on a built part (spec.md section 6.18). block()
  // also ends the driver. A reason never replaces the reason of another part (tasks.ts holdBlocked). kept: a write that holds only when
  // the reason holds, in the same transaction. Returns true when the task or a part row keeps the reason.
  function reason(db: Database, id: number, b: TaskBlocked | null, kept?: () => void): boolean {
    const set = db.transaction((): boolean => {
      const cur = taskRow(db, id);
      if (cur?.state !== "implementing" && cur?.state !== "ready") return false;
      if (b === null) setBlocked(db, { task: id, version: cur.version }, null, now());
      else if (!holdBlocked(db, cur, b, now())) return false;
      kept?.();
      return true;
    })();
    changed(id);
    return set;
  }
  function block(c: Ctx, b: TaskBlocked, kept?: () => void): never {
    // part-session.md section 9.4, queued reasons: a held part gets no reason. Its step ends as after a Stop.
    if (onHold(c.db, c.part.id)) throw new Halt();
    c.waited = true;
    reason(c.db, c.id, b, kept);
    throw new Halt();
  }

  // part-session.md section 9.3.3: the phase send helper. A refused event is a bug of the loop, so failed() stops the task. A driver with
  // no phase (null) sends nothing.
  function send(c: Ctx, event: PhaseEvent, facts: Partial<PhaseContext> = {}): void {
    if (c.phase === null) return;
    const from = c.phase;
    const snap = phaseMachine.resolveState({ value: from, context: { ...NO_FACTS, ...facts } });
    if (!snap.can(event)) throw new Error(`The phase ${from} of part ${c.part.ord} refuses ${event.type}.`);
    c.phase = transition(phaseMachine, snap, event)[0].value as Phase;
    opts.onPhase?.({ task: c.id, part: c.part.id, from, event: event.type, to: c.phase });
  }
  // The loop goes on only while the task builds with no reason. An instruct step or an update also runs in state ready. A look runs beside
  // the reason of the task and leaves it.
  const isLive = (c: Pick<Ctx, "db" | "id" | "mode">) => {
    const t = taskRow(c.db, c.id);
    const state = t?.state === "implementing" || (c.mode !== "build" && t?.state === "ready");
    return !closing && !stopping.has(c.id) && state && !!t && (c.mode === "look" || !blocks(t));
  };
  const held = (c: Pick<Ctx, "db" | "id">) => {
    const t = taskRow(c.db, c.id);
    return !t || blocks(t);
  };
  // spec.md section 6.25.4: the row of the part of step can keep a reason while the task holds the reason of another part.
  const keeps = (c: Pick<Ctx, "db" | "id">, step: number) => {
    const t = taskRow(c.db, c.id);
    return !!t && waitingPart(c.db, t, { kind: "question", step, text: "" }) !== null;
  };
  // Only the reason of another part halts the build now, so a red result of this part can still wait in its row (spec.md section 6.25.1).
  const heldByOther = (c: Pick<Ctx, "db" | "id">) => {
    const t = taskRow(c.db, c.id);
    return !closing && !stopping.has(c.id) && t?.state === "implementing" && blocks(t);
  };
  // spec.md section 6.25.4: after an action clears its reason, the loop starts only when no other reason moved up.
  const free = (db: Database, id: number) => taskRow(db, id)?.blocked_json === null;
  // spec.md section 6.20.6: a task that builds two or more parts at the same time runs its Claude steps beside the run slot.
  const beside = (c: Pick<Ctx, "db" | "id" | "t">) => buildsAtOnceOf(taskRow(c.db, c.id) ?? c.t) > 1;
  // ps4-plan.md section 2.6: a held part halts alone, at its next step.
  const onHold = (db: Database, part: number) => db.query(Q.held).get({ id: part }) !== null;
  const goes = (c: Ctx) => isLive(c) && !onHold(c.db, c.part.id);
  function guard(c: Ctx) {
    if (!goes(c)) throw new Halt();
  }
  // The claim of a part by a driver or a route. false: another one works on it.
  const claim = (id: number, part: number) => {
    if (active.get(id)?.has(part)) return false;
    enter(active, id, part);
    return true;
  };
  // A waiting message (WP-7) and a waiting repair row do not keep the part busy: Skip and Start again end them (stopSends).
  const partIdle = (db: Database, id: number, part: number) =>
    !active.get(id)?.has(part) &&
    (db.query(Q.open).all({ part }) as { kind: string; item: string | null; state: string }[]).every(
      (o) => (o.kind === "instruct" || isRepair(o)) && o.state === "waiting",
    );
  // task-stops.md section 4: a run, a check, or a driver works on the task. A driver that only runs its end checks does not count.
  const works = (db: Database, id: number) =>
    (drivers.has(id) && !ending.has(id)) || active.has(id) || db.query(Q.works).get({ task: id }) !== null;
  // The version move of a change of a part row only.
  const bump = (db: Database, id: number, version: number) => {
    if (db.query(Q.bump).run({ id, version, now: now() }).changes !== 1) throw new Error(TASK_CHANGED);
  };

  const preflightDeps: PreflightDeps = {
    dataDir,
    provider: () => settings.provider().catch(() => null),
    remote: (project, repo) => review.taskRemote(project, repo),
    now,
  };

  // The branch of the building part, or the name that ensureParts starts from.
  const plannedBranch = (db: Database, t: TaskRow) =>
    building(db, t.id)?.branch ??
    branchName(taskSettingsOf(t).branchPrefix ?? (branchPrefixesOf(settings.config())[0] as string), t.key, {
      kind: "small",
      title: t.title,
    });

  async function changedSubs(c: Ctx): Promise<ChangedSub[]> {
    const out: ChangedSub[] = [];
    for (const tree of c.trees) {
      if (tree.row.role === "main" || tree.row.access !== "edit" || !tree.wt) continue;
      const base = await startOf(c.db, c.part.id, c.trees, tree);
      const head = await headOf(tree.wt);
      if (!base || head === base) continue;
      if ((await wtGit(tree.wt, ["diff", "--numstat", base, head])).trim()) out.push({ tree, base, head });
    }
    return out;
  }

  // spec.md AC-PRG269: false when the commits of the part leave no change in the main repository. A moved submodule pointer is a change.
  async function mainChanged(c: Ctx): Promise<boolean> {
    const [from, to] = (await wtGit(c.wt, ["rev-parse", `${c.base}^{tree}`, "HEAD^{tree}"])).trim().split("\n");
    return from !== to;
  }

  const nextAttempt = (c: Ctx, kind: string, item: string) =>
    (c.db.query(Q.attempt).get({ part: c.part.id, kind, item }) as { n: number }).n;
  // spec.md section 6.20.3: a part of a task with sub-tasks gets the files of its own sub-task keys only.
  const filesFor = (c: Ctx) => (c.t.subtasks === 1 ? { keys: keysOf(c.part) } : {});

  // ---------- Context of a Claude step (spec.md section 6.7) ----------

  // The plan files of the branch, and the card beside repo/: context/spec/<name>.md.
  function planFiles(c: Ctx): ContextFile[] {
    return levelDocs(docsLevel(c.docs)).flatMap((n) => {
      const p = n === "card" ? cardFile(c) : onDisk(c.wt, specPath(c.specDir, n));
      return existsSync(p) ? [{ name: `spec/${n}.md`, text: readFileSync(p, "utf8") }] : [];
    });
  }

  // The plan as the branch holds it, with the ticks of the done tasks.
  function readPlan(c: Ctx): Plan | { error: string } {
    const doc = tickDoc(docsLevel(c.docs));
    const file = tasksPath(c);
    const p = file === null ? cardFile(c) : onDisk(c.wt, file);
    if (!existsSync(p)) return { error: `The branch has no ${file}.` };
    const text = readFileSync(p, "utf8").replaceAll("\r\n", "\n");
    const r = parseDoc(doc, text, c.docs.parsed.parts) as ParsedTasks | ParseError;
    return "error" in r ? { error: r.error } : { ...c.docs.parsed, parts: r.parts };
  }

  // part-session.md section 2.19: the card as of HEAD. git does not hold it, so it is the approved card with the ticks of the commit rows
  // of the part after its newest restart mark (ps5-plan.md D5: a commit row lists the ticks of its body), and the moved marks. A part
  // that continues the branch of an earlier task does not take the ticks of its commits.
  function cardHead(c: Ctx): string {
    let text = (c.docs.card ?? "").replaceAll("\r\n", "\n");
    for (const { id } of c.db.query(Q.partCommits).all({ part: c.part.id }) as { id: number }[])
      for (const t of stepDetailOf(c.db, id).ticked) text = tickTask(text, t) ?? text;
    for (const id of movedTasks(c.db, c.id)) text = moveTask(text, id) ?? text;
    return text;
  }

  // The card of a small plan in the part folder, as the app takes it: the card as of HEAD with only the ticks of its open tasks and the
  // moved marks from disk. A missing card, or one that is no regular file with one link, becomes the card as of HEAD. A write never goes
  // through a link or into a shared file. Every card read goes through here, so a run that ends without a result leaves no other change.
  // dropped: the app removed another change of the card.
  function cardRead(c: Ctx): { path: string; ticks: string[]; dropped: boolean } {
    const p = cardPath(c.wt);
    const head = cardHead(c);
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st?.isFile() || st.nlink !== 1) {
      putCard(p, head);
      return { path: p, ticks: [], dropped: false };
    }
    const disk = readFileSync(p, "utf8").replaceAll("\r\n", "\n");
    const r = tickApply(head, disk, movedTasks(c.db, c.id));
    if (r.text !== disk) putCard(p, r.text);
    return { path: p, ticks: r.ids, dropped: r.text !== disk };
  }
  const cardFile = (c: Ctx) => cardRead(c).path;
  const putCard = (p: string, text: string) => {
    rmSync(p, { recursive: true, force: true });
    writeFileSync(p, text, { flag: "wx" });
  };

  function refreshPlan(c: Ctx) {
    const p = readPlan(c);
    if ("error" in p) block(c, { kind: "error", step: null, text: `Needs you: ${p.error}` });
    c.plan = p;
  }

  // ---------- Steps ----------

  // Waits for a slot of the run pool (design.md B12, spec.md section 6.26). The step row waits too. With the limit 1, the reason says whose
  // run holds the slot. full: the limit of the full pool.
  async function waitSlot(
    c: Ctx,
    s: { kind: StepMode | "review"; item: string; attempt: number },
    { running: holder, full }: { running: { pr: number | null; kind: string; task?: number }; full?: number },
    waiting: number | null,
  ): Promise<number> {
    const step = waiting ?? insertStep(c.db, { task: c.id, part: c.part.id, ...s, state: "waiting" }, now());
    const pr =
      holder.pr === null
        ? null
        : (c.db.query("SELECT pr_id FROM pull_request WHERE id = $id").get({ id: holder.pr }) as { pr_id: number } | null);
    const other = holder.task === undefined ? null : taskRow(c.db, holder.task);
    const NOUN: Record<string, string> = {
      review: "review",
      ask: "question",
      explain: "explanation",
      reply: "reply drafts",
      fix: "fix",
      discuss: "talk",
    };
    const text =
      full !== undefined && full > 1
        ? `Waiting for a free run slot. Claude runs ${full} runs at once, your limit.`
        : pr
          ? `Waiting for your ${NOUN[holder.kind] ?? "run"} of PR ${pr.pr_id} to finish.`
          : other
            ? `Waiting for the build of ${other.key} to free the run slot.`
            : "Waiting for the other run to finish.";
    if (c.mode !== "look") reason(c.db, c.id, { kind: "slot", step, text });
    await new Promise<void>((resolve) => {
      const off = review.onFree(resolve);
      slotWaits.set(c.id, () => {
        off();
        resolve();
      });
    });
    slotWaits.delete(c.id);
    c.db.transaction(() => {
      const cur = taskRow(c.db, c.id);
      if (c.mode !== "look" && (cur?.state === "implementing" || cur?.state === "ready") && blockedOf(cur)?.kind === "slot")
        setBlocked(c.db, { task: c.id, version: cur.version }, null, now());
    })();
    if (!goes(c)) {
      endStep(c.db, step, "cancelled", { notes: ["The build stopped while the step waited for the run slot."] }, now());
      changed(c.id);
      throw new Halt();
    }
    return step;
  }

  // spec.md section 6.7, Spec change: after a Reject, step.md tells Claude that the user rejected the change. step.md is the trusted file
  // of the app; the prompt calls every other context file untrusted data.
  function rejectedLines(c: Ctx, item: string): string[] {
    const r = c.db.query(Q.lastSpecChange).get({ part: c.part.id, item }) as { state: string; detail_json: string } | null;
    if (r?.state !== "cancelled") return [];
    const d = stepDetail.parse(JSON.parse(r.detail_json));
    const why = oneLine(d.notes.filter((n) => n !== REJECTED && n !== AGAIN).join(" "));
    return [
      `The user rejected your change to ${(d.specChange?.paths ?? []).join(", ")}.${why ? ` Your reason was: ${/[.!?]$/.test(why) ? why : `${why}.`}` : ""} Do not change files under ${c.specDir}. Do the task under the current plan. If you cannot, ask in question.`,
    ];
  }

  // The files of the last green setup and the command-made set with the new untracked files of the checks (fix-setup-checks.md section
  // 4.2) are app files. They stay out of StepDetail.dirtyBefore, continue.md, continue-diff.md, the repair step.md, and the guard checks.
  const appFiles = (c: Ctx) => appFileSet(c.db, c.part.id, c.wt);

  // The plan file that Claude ticks (spec.md section 6.4), as a path in the main repository. null: the card beside repo/.
  const tasksPath = (c: Pick<Ctx, "specDir" | "docs">) => {
    const doc = tickDoc(docsLevel(c.docs));
    return doc === "card" ? null : specPath(c.specDir, doc);
  };
  // task-builder-v2.md section 5.4: a task with the [-] mark is outside Claude, so the gate never waits for it.
  const openTasks = (c: Ctx) => c.plan.parts.flatMap((p) => p.tasks.filter((t) => !closedTask(t)));
  const allFiles = (c: Ctx) => c.plan.parts.flatMap((x) => x.tasks.flatMap((t) => t.files));
  async function headsNow(c: Ctx): Promise<SessionHeads> {
    const out: SessionHeads = [];
    for (const t of c.trees) if (t.wt) out.push({ taskRepo: t.row.id, head: await headOf(t.wt) });
    return out;
  }

  // part-session.md section 2.2: the session of the next run of a part. again: a resume that failed before any tool call, so this run
  // starts a new session at once.
  async function sessionOf(c: Ctx, purpose: SessionPurpose, again: boolean): Promise<NonNullable<StepInput["session"]>> {
    const s = partSession(c.db, c.part.id);
    const heads = await headsNow(c);
    const limits = runLimitsOf(settings.config()?.runLimits);
    const why = again ? RESUME_FAILED : resumeProblem(s, heads, limits.sessionContextCap, review.sessionGates);
    return {
      keep: join(taskDir(dataDir, c.db, c.id), "sessions", `part-${c.part.ord}`),
      resume: why === null ? (s?.file ?? null) : null,
      why,
      purpose,
      heads,
      tasksFile: tasksPath(c) === null ? CARD_TICK : `./repo/${tasksPath(c)}`,
      run: (s?.runs ?? 0) + 1,
      turns: limits.sessionTurns,
    };
  }

  // part-session.md section 2.2, Fresh session: context/continue.md and context/continue-diff.md for a new session of a part with
  // earlier runs, and the line of step.md. The diff is the uncommitted work in the worktree, else the patch of the first reset at or after
  // the last Claude run: a later reset saved only what came after it (build-redesign.md section 2.2). null: no earlier run. resumed: the
  // run forks the kept transcript. It gets the files only when that transcript lacks the newest run after the last commit (an app restart
  // cut it, or the app did not keep it), or when a reset came after that run (build-redesign.md section 2.2: the next attempt gets the
  // patch).
  async function freshFiles(c: Ctx, resumed = false): Promise<{ files: ContextFile[]; line: string } | null> {
    if (!c.db.query(Q.claudeRan).get({ part: c.part.id })) return null;
    const { marks, reset: newest, all } = workOf(c.db, c.part.id);
    const prev = all.at(-1);
    const reset = prev ? (marks.find((r) => r.id >= prev.id) ?? null) : newest;
    if (resumed && !reset && (!prev || prev.detail.session?.id === partSession(c.db, c.part.id)?.sessionId)) return null;
    const own = appFiles(c);
    const paths = (await dirty(c.trees)).filter((p) => !own.has(p));
    const parts: string[] = [];
    if (paths.length) {
      // savePatch takes the new files too, which `git diff HEAD` leaves out.
      const tmp = mkdtempSync(join(tmpdir(), "rl-continue-"));
      try {
        for (const t of c.trees) {
          const ps = t.wt ? (await status(t.wt)).map((e) => e.path).filter((p) => !own.has(t.full ? `${t.full}/${p}` : p)) : [];
          const f = t.wt && ps.length ? await savePatch(t.wt, join(tmp, `${t.row.id}.patch`), ps).catch(() => null) : null;
          if (f) parts.push(t.full ? `(repository ${t.full})\n${readFileSync(f, "utf8")}` : readFileSync(f, "utf8"));
        }
      } finally {
        removePathSync(tmp);
      }
    } else if (reset) {
      const file = join(dirname(patchFile(dataDir, c.db, c.id, reset.id)), basename(reset.patch).replace(/-\d+\.patch$/, ".patch"));
      for (const t of c.trees) {
        const f = treePatch(file, t);
        if (!existsSync(f)) continue;
        // fix-setup-checks.md section 4.2: a patch saved before a path joined the command-made set can still hold it.
        const text = dropFiles(readFileSync(f, "utf8"), inTree(t.full, own));
        if (text) parts.push(t.full ? `(repository ${t.full})\n${text}` : text);
      }
    }
    const last = c.db.query(Q.lastClaude).get({ part: c.part.id }) as { detail_json: string } | null;
    const d = last ? stepDetail.parse(JSON.parse(last.detail_json)) : null;
    const log = await wtGit(c.wt, ["log", "--format=%s", `${c.base}..HEAD`]).catch(() => "");
    const stat = await wtGit(c.wt, ["diff", "--shortstat", "--ignore-submodules=all", c.base, "HEAD"]).catch(() => "");
    const tasks = c.plan.parts.flatMap((p) => p.tasks);
    const files = [
      continueFile({
        commits: log.split("\n").filter(Boolean),
        stat: stat.trim(),
        ticked: tasks.filter((t) => t.ticked).map((t) => `${t.id} ${t.title}`),
        open: tasks.filter((t) => !closedTask(t)).map((t) => `${t.id} ${t.title}`),
        summary: d?.summary ?? null,
        notes: d?.notes ?? [],
        paths,
      }),
      continueDiffFile(parts.join("\n"), paths.length > 0),
    ];
    // part-session.md section 2.2, End and deletion: the run that an app restart cut.
    const restart = all.at(-1)?.error_kind === "restart" && paths.length ? [RESTART_LINE] : [];
    const work = paths.length
      ? "The work that is not committed is in the worktree. ./context/continue-diff.md holds its diff. Check it and go on. Do not start again."
      : parts.length
        ? "The app reset the work of the last run. ./context/continue-diff.md holds it as a patch. Reuse what is right."
        : reset
          ? "The app reset the work of the last run to the last commit."
          : "";
    const start = resumed
      ? work
      : `This run starts a new session. ./context/continue.md lists the earlier work on this part. ${work}`.trim();
    const line = [...restart, start].filter(Boolean).join(" ");
    return line ? { files, line } : null;
  }

  // part-session.md section 2.3 item 5: context/baseline.md, the checks that failed on the part base, each with its first error lines
  // (spec.md section 6.7, Baseline). A stale baseline counts as not run.
  function baselineFile(c: Ctx): ContextFile {
    const base = baselineOf(c);
    const red = (base ?? []).filter((b) => b.red);
    const row = base ? null : baseRow(c);
    const lines = !base
      ? [
          row?.old
            ? "The checks on the part base ran with another app version and the same setup commands. The app used them only to ask the user once before the fix runs. They give no mark in failure.md."
            : row
              ? "The checks on the part base ran with another app version or other setup commands. The app does not compare with them."
              : "The app did not run the checks on the part base.",
        ]
      : red.length
        ? [
            ...red.flatMap((b) => [
              `- ${oneLine(b.name)}: \`${oneLine(b.argv.join(" "))}\``,
              ...b.errors.slice(0, 3).map((e) => `  - Error on the part base: \`${oneLine(e)}\``),
            ]),
            "",
            "A failure with other error lines is new.",
          ]
        : ["No check failed on the part base."];
    // skip-check.md section 4.
    const skips = [...partSkips(c.db, c.id, c.part.id).values()].map(
      (s) => `- ${oneLine(s.name)}: \`${oneLine(s.result.argv.join(" "))}\`. Do not change code for this failure.`,
    );
    const skipped = skips.length ? ["", "# Checks whose failure the user skipped", "", ...skips] : [];
    return { name: "baseline.md", text: ["# Checks that fail on the part base", "", ...lines, ...skipped, ""].join("\n") };
  }

  // One Claude run in the run slot (implement.ts), with its outcome. row: the step row that the route wrote (an instruct or a resolve
  // step). A run that did not start (a stop, a reason such as the cost limit) halts. A run of a part session (implement or fix) picks
  // its session by the guard of part-session.md section 2.2. A new session with earlier runs gets context/continue.md. extra: more lines
  // of step.md. again: a new session at once. session: the session that the caller picked (a resolve run), or null for none.
  async function runStep(
    c: Ctx,
    mode: StepMode,
    item: string,
    o: {
      allow: string[];
      step: (attempt: number) => ContextFile;
      failure?: ContextFile;
      row?: number;
      instructions?: string;
      resolveCheck?: StepInput["resolveCheck"];
      purpose?: SessionPurpose;
      extra?: string[];
      again?: boolean;
      session?: StepInput["session"] | null;
      points?: boolean;
      tries?: StepInput["tries"];
      theirs?: true;
    },
  ): Promise<{ r: StepOutcome | null; shell: StepShell | null; unchanged: boolean }> {
    let waiting: number | null = o.row ?? null;
    for (;;) {
      guard(c);
      const attempt =
        o.row === undefined ? nextAttempt(c, mode, item) : (c.db.query(Q.rowAttempt).get({ id: o.row }) as { attempt: number }).attempt;
      const own = appFiles(c);
      const before = (await dirty(c.trees)).filter((p) => !own.has(p));
      const repair = o.purpose === "repair";
      const look = o.purpose === "look";
      let session =
        o.session !== undefined ? o.session : SESSION_MODES.has(mode) ? await sessionOf(c, o.purpose ?? "build", o.again === true) : null;
      // fix-setup-checks.md section 5.2: a repair run joins the part session only when it resumes it. So the first build run of a part
      // never resumes a repair run, and a repair run gets no continue files.
      if (repair && session?.resume == null) session = null;
      // part-session.md section 2.13: a resolve fork gets no continue files. The dirty paths of a conflict stop are the unmerged files.
      const joined = !!session && mode !== "resolve";
      const cont = joined && !repair ? await freshFiles(c, session?.resume != null) : null;
      // check-fix.md item 1: a fix run that changes no file stops the fixes. spec.md section 6.18.2: a send that changes no file commits
      // nothing. A run that continues a cut run finishes kept changes, so it may change none, and so may a follow-up that runs again
      // (keptWork). The command-made set after the run stays out of the compare (fix-setup-checks.md section 4.2).
      const follow = isFollow({ kind: mode, item });
      const finishes = !!o.extra?.length || (follow && keptWork(c.db, c.part.id, mode, item));
      const snap = (mode === "fix" || mode === "instruct") && !repair && !look ? await seen(c.trees) : null;
      const answers = stepAnswers(c.db, c.id, c.part.branch);
      // spec.md section 6.17: the task text and the included files as they are at this step. Section 6.20.3: a part gets the files of the
      // task and of its own sub-tasks only.
      const task = taskFilesOf(c.db, dataDir, c.t, filesFor(c));
      // jenkins-logs.md section 2: a look has only the read tools.
      const shell = look ? null : shellOf(c, mode, item);
      // task-builder-v2.md section 4: the prompt states the tools of this run. A resolve run has no manifest.
      const repoSet = repoSettings(c.db, c.t.project, c.t.repo);
      const caps =
        SHELL_STEPS.has(mode) && !look
          ? manifest(shell, {
              repo: `${c.t.project}/${c.t.repo}`,
              mode: repoSet.shellMode,
              origins: originsOf(settings.config()),
              isolateHome: repoSet.isolateHome,
            })
          : null;
      const refused = SHELL_STEPS.has(mode) && !look ? [...refusedOf(c.db, c.id)].map(refusedLine) : [];
      // task-comments.md section 3.6: the choice of the user holds until the commit of the comment run.
      const kept = mode === "fix" && !repair && c.db.query(Q.undrafted).get({ part: c.part.id }) !== null;
      const extra = [
        ...refused,
        ...(SESSION_MODES.has(mode) && !look ? [...repoAskLines(c.db, c.t, c.part.branch), ...belowLines(c)] : []),
        ...rejectedLines(c, item),
        ...(kept ? [ORDER_KEPT] : []),
        ...(userChanges(c.db, c.id).length ? [planChanged(c.part.kind === "spec")] : []),
        ...(cont ? [cont.line] : []),
        ...(o.extra ?? []),
      ];
      const stepMd = o.step(attempt);
      // spec.md section 6.21.5: a resolve step may make no new file, and a repair step and a look make none.
      const failure = mode === "resolve" || repair || look ? o.failure : bashFailure(o.failure, bashLeft(c));
      let out: StepOutcome | null = null;
      const s = await startStep({
        db: c.db,
        review,
        task: c.id,
        part: { id: c.part.id, ord: c.part.ord, kind: c.part.kind },
        wt: c.wt,
        mode,
        item,
        attempt,
        profile: c.profile,
        untrusted: [
          ...task.files,
          ...(failure ? [failure] : []),
          ...(cont?.files ?? []),
          ...(joined ? [baselineFile(c)] : []),
          // build-record.md section 4: the hidden variant build-record. implement.ts adds RECORD_LINES when the file is there.
          ...(o.purpose === "comments" && c.profile.variants.includes("build-record") ? [buildRecord(c.db, c.part.id)] : []),
        ],
        attachments: task.attachments,
        own: [
          ...(answers ? [answers] : []),
          extra.length ? { ...stepMd, text: `${stepMd.text.trimEnd()}\n\n${extra.join("\n")}\n` } : stepMd,
          ...planFiles(c),
        ],
        allow: o.allow,
        specDir: c.specDir,
        base: c.base,
        onEnd: (x) => {
          out = x;
        },
        step: waiting,
        trees: c.trees,
        instructions: o.instructions,
        resolveCheck: o.resolveCheck,
        live: () => goes(c),
        extra: beside(c),
        ...(shell && { shell }),
        ...(caps && { caps }),
        ...(session && { session }),
        ...(o.points && { points: true }),
        ...(o.tries && { tries: o.tries }),
        ...(o.theirs && { theirs: true as const }),
        ...(repair && { repair: true as const }),
        ...(mayAskRepo(c, mode, repair || look) && { askRepo: true as const }),
        // spec-pr-path.md section 4.5: a follow-up of the spec part is a plan edit. A resolve run takes the merge of the target.
        ...(c.part.kind === "spec" && mode === "instruct" && { only: c.specDir }),
        dirtyBefore: before,
        now,
      });
      if (s.status === 409 && "conflict" in s) {
        waiting = await waitSlot(c, { kind: mode, item, attempt }, s.conflict, waiting);
        continue;
      }
      changed(c.id);
      if (s.status !== 202) {
        if ("blocked" in s) c.waited = true;
        // The words of a reason, without the start that only a reason has.
        if ("blocked" in s && look) failLook(c.db, o.row as number, s.blocked.text.replace(/^Needs you: /, ""));
        throw new Halt();
      }
      await s.done;
      changed(c.id);
      const same = snap !== null && sameSeen(snap, await seen(c.trees), madeSet(c.db, c.part.id, c.wt, { untracked: true }));
      const r = out as StepOutcome | null;
      if (same && follow && r) patchStep(c.db, r.step, { same });
      return { r, shell, unchanged: same && !finishes };
    }
  }

  // spec.md section 6.21.5: the new files that the Bash commands of the last Claude step of the part wrote, while they are on disk. A
  // reset to the last commit removes them.
  function bashLeft(c: Ctx): string[] {
    const r = c.db.query(Q.lastClaude).get({ part: c.part.id }) as { detail_json: string } | null;
    return r ? stepDetail.parse(JSON.parse(r.detail_json)).bashFiles.filter((p) => existsSync(join(c.wt.dir, p))) : [];
  }

  // spec.md section 6.21: the Bash tool of an implement, fix, or instruct step. Bash is on in Most commands and Unrestricted mode, or
  // when the allowlist of the repository or an "Allow once" of the last run of this step holds a pattern, or when "Claude may run the
  // approved checks" gives a check (checkRules). The rules hold the saved patterns in each mode, so a saved pattern can lift the deny rule
  // of a network program (shell.ts). Most commands and Unrestricted list the checks for the prompt only and give no notes. A plan edit of
  // the spec part has no Bash (spec-pr-path.md section 4.5).
  function shellOf(c: Ctx, mode: StepMode, item: string): StepShell | null {
    if (!SHELL_STEPS.has(mode) || c.part.kind === "spec") return null;
    const last = c.db.query(Q.lastRun).get({ part: c.part.id, kind: mode, item }) as { detail_json: string } | null;
    const ask = last ? stepDetail.parse(JSON.parse(last.detail_json)).allowAsk : null;
    const once = (ask?.decisions ?? []).filter((d) => d.choice === "once").map((d) => d.pattern);
    return buildShell(c.db, c.t, originsOf(settings.config()), once);
  }

  // A step that halts before its question, plan change, or allow request is written is no result that the loop took. The next Continue
  // resets its changes with the patch (build-redesign.md section 2.2).
  function halt(c: Ctx, step: number): never {
    patchStep(c.db, step, { checked: false });
    throw new Halt();
  }

  // D3: the requests of a step that ends with allowRequest, or that the runner ended over the refusal cap. The worktree keeps the changes
  // of the step (build-redesign.md section 2.2), and the task waits with kind allow. A request that the app refuses goes to the notes of
  // the step. A run that the runner ended with no request left gives the reason error/run (part-session.md section 9.3.4, Q-SM1).
  async function askAllow(c: Ctx, r: StepOutcome, shell: StepShell | null) {
    const { asks, notes } = allowAsks({
      mode: shell?.mode ?? null,
      requests: r.result?.allowRequest ?? [],
      refused: r.refused,
      killed: r.ask,
      rules: [...(shell?.rules ?? []), ...(shell?.checks ?? []).flatMap((x) => [`${x} *`, x])],
      refusedBefore: refusedOf(c.db, c.id),
      hosts: hostsOf(originsOf(settings.config())),
    });
    if (notes.length) patchStep(c.db, r.step, { notes: [...stepDetailOf(c.db, r.step).notes, ...notes] });
    if (!asks.length) {
      if (r.ask) block(c, runReason(c, r));
      return;
    }
    if (held(c) && !keeps(c, r.step)) halt(c, r.step);
    const n = (c.db.query(Q.allowBlocks).get({ part: c.part.id }) as { n: number }).n;
    if (n >= ALLOW_BLOCKS_MAX) block(c, { kind: "error", step: r.step, text: TOO_MANY_ASKS });
    patchStep(c.db, r.step, { allowAsk: { requests: asks, decisions: [] } });
    block(c, { kind: "allow", step: r.step, text: ASK_TEXT });
  }

  const mayAskRepo = (c: Ctx, mode: StepMode, repair: boolean) =>
    !repair && SESSION_MODES.has(mode) && c.db.query(Q.mayAskRepo).get({ part: c.part.id }) !== null;
  // add-repo.md WAR-6: a stacked part starts in an added repository at its base branch, not at the branch of the part below.
  const belowLines = (c: Ctx) => {
    const names = partNames(c.t.key, parts(c.db, c.id));
    const rows = c.db.query(Q.belowAdded).all({ part: c.part.id }) as { part: number; branch: string; project: string; repo: string }[];
    return rows.map(
      (r) =>
        `${names.get(r.part)?.text ?? "The part below"} also changes ${r.project}/${r.repo}, on the branch ${r.branch}. That change is not in ./${ADDED_ROOT}/${r.project}/${r.repo}. Do not make it again. When this part needs it, say so in summary.`,
    );
  };
  // add-repo.md section 4.1: the repository request of a run end. The worktree keeps the changes of the step, and the task waits with
  // kind repo. A dropped request leaves a Log note, and the run counts as without it. The name and the reason are text of Claude.
  function askRepo(c: Ctx, step: number, ask: NonNullable<ImplementResult["needsRepo"]>, may: boolean) {
    const repo = oneLine(ask.repo) || "a repository";
    const cause = !may
      ? "this run may not ask for a repository"
      : inTask(taskRepos(c.db, c.t), repo)
        ? "it is already in the task"
        : refusedRepo(c.db, c.id, c.part.id, repo)
          ? "you refused it before"
          : repoAskCount(c.db, c.id, c.part.id) >= REPO_ASKS_MAX
            ? `this part asked ${REPO_ASKS_MAX} times`
            : null;
    if (cause) {
      const note = `Claude asked for ${repo}. The app did not ask you, because ${cause}.`;
      patchStep(c.db, step, { notes: [...stepDetailOf(c.db, step).notes, note] });
      return;
    }
    if (held(c) && !keeps(c, step)) halt(c, step);
    patchStep(c.db, step, { repoAsk: { repo, why: oneLine(ask.why), state: initialTransition(repoAskMachine)[0].value as "open" } });
    block(c, { kind: "repo", step, text: repoAskText(repo) });
  }

  // part-session.md section 9.4: the reason of a run that ended with no result, no denied path, and no stop (Q-SM1).
  function runReason(c: Ctx, r: StepOutcome): TaskBlocked {
    const text = oneLine(r.text ?? "The run failed.");
    if (r.cut === "stall" || r.cut === "loop")
      return { kind: "stuck", cause: r.cut, step: r.step, text: `Needs you: ${text} Continue goes on with the kept work.` };
    if (r.kind === "usage_limit") return usageReason(c, r.step, r.resetsAt);
    return { kind: "error", cause: "run", step: r.step, text: `Needs you: the run of ${partText(c)} failed. ${text}` };
  }
  // The spec part has ord 0, so its texts take its name (spec-pr-path.md section 4.7).
  const partText = (c: Ctx) => (c.part.kind === "spec" ? c.label : `part ${c.part.ord}`);

  // part-session.md sections 2.11 and 9.4, ps4-plan.md section 1 items 8 and 9: the reason of a run that hit the usage limit. resetsAt is in
  // seconds (Gate B37 U106). The reason starts armed when the setting is on and the previous Claude run of the part did not
  // end with the usage limit, so the app resumes once per limit.
  function usageReason(c: Ctx, step: number, resetsAt: number | null): TaskBlocked {
    const prev = c.db.query(Q.prevRun).get({ part: c.part.id, step }) as { error_kind: string | null } | null;
    const resumeAt = resetsAt !== null && Number.isSafeInteger(resetsAt * 1000) ? resetsAt * 1000 : undefined;
    return {
      kind: "usage",
      step,
      text: `Needs you: your Claude usage limit is reached. ${resumeAt === undefined ? "Continue runs the step again." : "Continue resumes the step after the limit resets."}`,
      ...(resumeAt !== undefined && { resumeAt }),
      armed: settings.usageResume() && prev?.error_kind !== "usage_limit",
    };
  }

  // part-session.md section 9.3.3, guard firstCut: no earlier run of this kind and item after the last commit reached its turn cap or its
  // process cap.
  const firstCut = (c: Ctx, mode: StepMode, item: string, step: number) =>
    !workOf(c.db, c.part.id).all.some(
      (w) => w.id < step && w.kind === mode && w.item === item && (w.error_kind === "max_turns" || w.error_text === TIME_LIMIT_TEXT),
    );

  // part-session.md section 2.4, the tick check: the ticks of the tasks file on disk against HEAD, or null for any other change.
  async function ticksOf(c: Ctx): Promise<string[] | null> {
    // A commit of the spec part changes the plan and does no task (spec-pr-path.md section 4.5).
    if (c.part.kind === "spec") return null;
    const file = tasksPath(c);
    if (file === null) return cardRead(c).ticks;
    const p = onDisk(c.wt, file);
    if (!existsSync(p)) return null;
    const head = await wtGit(c.wt, ["show", `HEAD:${file}`]).catch(() => null);
    return head === null ? null : tickDiff(head, readFileSync(p, "utf8"), movedTasks(c.db, c.id));
  }

  // Each changed plan file must equal its HEAD text, except the ticks of the tasks file. spec: the plan files with another change.
  // dropped: the card had another change, which the app removed. spec-pr-path.md section 4.5: a plan edit of the spec part changes the
  // plan, and planGate checks it.
  async function planChanges(c: Ctx, changed: string[]): Promise<{ spec: string[]; ticks: string[]; dropped?: boolean }> {
    if (c.part.kind === "spec") return { spec: [], ticks: [] };
    const file = tasksPath(c);
    if (file === null) {
      const { ticks, dropped } = cardRead(c);
      return { spec: changed.filter((p) => inDir(p, c.specDir)), ticks, dropped };
    }
    const spec = changed.filter((p) => inDir(p, c.specDir) && !same(p, file));
    if (!changed.some((p) => same(p, file))) return { spec, ticks: [] };
    const ticks = await ticksOf(c);
    return ticks === null ? { spec: [...spec, file], ticks: [] } : { spec, ticks };
  }

  // One Claude run that returns only with a result: a denied path, a failed or cut run, a question, and a plan change set their reason
  // and halt (part-session.md section 9.3.3, ps4-plan.md section 1 gap 13: a follow-up too). Sections 2.2 and 9.3.3: the turn cap and
  // the process cap continue once by themselves (RUN_CUT), and a resume that failed before any tool call starts one new session. Each
  // more run of a follow-up gets a new row with the same follow-up detail.
  async function claude(
    c: Ctx,
    mode: StepMode,
    item: string,
    o: {
      allow: string[];
      step: (attempt: number) => ContextFile;
      failure?: ContextFile;
      row?: number;
      instructions?: string;
      purpose?: SessionPurpose;
      // failure.md holds review points (pushback.md section 6.23.8).
      points?: boolean;
      tries?: StepInput["tries"];
    },
  ): Promise<StepOutcome & { result: ImplementResult; unchanged: boolean; ticks: string[]; checklist: string[] }> {
    let extra: string[] = [];
    let again = false;
    let row = o.row;
    for (;;) {
      const before = (await ticksOf(c)) ?? [];
      const purpose = mode === "implement" && extra.length ? "continue" : o.purpose;
      const { r, shell, unchanged } = await runStep(c, mode, item, { ...o, row, purpose, extra, again });
      if (r && (r.ask || r.result?.allowRequest.length)) await askAllow(c, r, shell);
      if (r?.result?.needsRepo) askRepo(c, r.step, r.result.needsRepo, mayAskRepo(c, mode, o.purpose === "repair"));
      // No outcome: restart recovery ended the run first.
      if (!r) throw new Halt();
      if (!r.result) {
        // A broken instruct step stops no task (implement.ts, soft), so it needs its own reason. Its changes wait for the Continue rule.
        if (r.broken && mode === "instruct") block(c, runReason(c, { ...r, cut: null, kind: null }));
        // implement.ts set the denied path, or it stopped the task for a worktree that it could not check.
        if (r.problems.length || r.moved.length) {
          c.waited = true;
          throw new Halt();
        }
        if (r.broken) throw new Halt();
        if (r.status === "cancelled") throw new Halt();
        // part-session.md section 2.2: no init, "No conversation found", or a process error. A usage limit also ends a run before any
        // tool call, and a new session hits it too.
        if (r.resumed && r.events === 0 && !again && r.kind !== "usage_limit") {
          patchStep(c.db, r.step, { notes: [...stepDetailOf(c.db, r.step).notes, RESUME_FAILED] });
          again = true;
          if (row !== undefined) row = requeue(c.db, c.id, r.step);
          continue;
        }
        if (r.cut === "turns" || r.cut === "time") {
          const first = firstCut(c, mode, item, r.step);
          send(c, { type: "RUN_CUT" }, { firstCut: first });
          if (first) {
            extra = [cutLine(r.cut)];
            again = false;
            if (row !== undefined) row = requeue(c.db, c.id, r.step);
            continue;
          }
          // spec.md section 1.6, limit hints: only the turns of an implement run come from a setting. The other caps are fixed.
          const hint = r.cut === "turns" && mode === "implement" ? ` ${LIMIT_HINTS.session}` : "";
          block(c, {
            kind: "stuck",
            cause: r.cut,
            step: r.step,
            text: `Needs you: the runs of ${partText(c)} reached their ${r.cut === "turns" ? "turn cap" : "time limit"} twice. Continue gives one more run.${hint}`,
          });
        }
        block(c, runReason(c, r));
      }
      const plan = await planChanges(c, r.changed);
      if (plan.dropped) patchStep(c.db, r.step, { notes: [...stepDetailOf(c.db, r.step).notes, CARD_DROPPED] });
      // task-builder-v2.md section 7.3: the assumptions go on beside the run. A blocking ask waits as a question of Claude. The asks of
      // one run share one round: the blocking asks first, then the assumptions. Other parts can insert rows between the awaits below.
      // Thus the first insert reads the round, and its rows keep that round for this run.
      const asks = asksOf(r.result);
      let round: number | null = null;
      if (asks.assumed.length) {
        round = (c.db.query(Q.round).get({ task: c.id }) as { n: number }).n;
        const at = { task: c.id, source: "loop" as const, round, ord: asks.blocking.length, step: r.step, part: c.part.id };
        c.db.transaction(() => insertAssumed(c.db, at, asks.assumed, now()))();
        changed(c.id);
      }
      // ps5-plan.md D5: the row gets every tick of the tasks file against HEAD. A cut or stopped run keeps its ticks with its work, and
      // the next run row lists them. A run can leave the tasks file out of changed, so the file is read again.
      const all = plan.ticks.length ? plan.ticks : ((await ticksOf(c)) ?? []);
      if (all.length) patchStep(c.db, r.step, { ticked: all });
      const ticked = plan.ticks.filter((id) => !before.includes(id));
      // spec.md sections 6.20.6 and 6.25.4: the reason of another part stays. This part writes its question or plan change row and its
      // reason to its part row, or it halts without them when that row cannot keep the reason.
      if ((plan.spec.length || asks.blocking.length) && held(c) && !keeps(c, r.step)) halt(c, r.step);
      if (plan.spec.length) {
        const attempt = (c.db.query(Q.rowAttempt).get({ id: r.step }) as { attempt: number }).attempt;
        const step = insertStep(c.db, { task: c.id, part: c.part.id, kind: "spec_change", item, attempt, state: "ok" }, now());
        endStep(c.db, step, "ok", { specChange: { paths: plan.spec }, notes: r.result.specChange ? [r.result.specChange] : [] }, now());
        block(c, { kind: "spec_change", step, text: "Needs you: Claude proposes a change to the plan." });
      }
      // part-session.md section 2.4: result.ticked should name the new ticks. A difference gives a Log note only.
      const listed = [...new Set(r.result.ticked)];
      if (mode === "implement" && (listed.length !== ticked.length || listed.some((id) => !ticked.includes(id))))
        patchStep(c.db, r.step, {
          notes: [
            ...stepDetailOf(c.db, r.step).notes,
            `Claude listed the ticks ${listed.join(", ") || "none"}, and ${tasksPath(c) === null ? "the card" : "the plan file"} holds the new ticks ${ticked.join(", ") || "none"}.`,
          ],
        });
      const moved = moveOutside(c, r.step, r.result.outside);
      if (moved.blocking.length) {
        if (held(c) && !keeps(c, r.step)) halt(c, r.step);
        const it = moved.blocking.length === 1 ? "it" : "them";
        const text = `Needs you: Claude cannot do ${moved.blocking.join(", ")} in its sandbox. The app moved ${it} to your checklist. Do ${it}, then click Continue.`;
        block(c, { kind: "unfinished", step: r.step, text });
      }
      const first = asks.blocking[0];
      if (first) {
        c.db.transaction(() => {
          const at = round ?? (c.db.query(Q.round).get({ task: c.id }) as { n: number }).n;
          for (const [ord, q] of asks.blocking.entries())
            c.db.query(Q.question).run({
              task: c.id,
              round: at,
              ord,
              text: q.text,
              why: q.why,
              kind: q.options.length >= 2 ? "choice" : "text",
              options: JSON.stringify(q.options.length >= 2 ? q.options : []),
              recommended: q.options.length >= 2 && q.recommended !== null && q.recommended < q.options.length ? q.recommended : null,
              step: r.step,
              now: now(),
            });
        })();
        block(c, { kind: "question", step: r.step, text: askText(asks.blocking) });
      }
      // spec.md section 6.18.2: needsBase runs the base check at once.
      if (r.result.needsBase) await refreshBases(c.db, c.id);
      return { ...r, result: r.result, unchanged, ticks: plan.ticks, checklist: moved.ids };
    }
  }

  // task-builder-v2.md section 5.4 (D10): the [-] mark in the plan file on disk and one checklist row per moved task. The next app commit
  // takes the mark. An entry that names no open task of the plan gets a Log note only.
  function moveOutside(c: Ctx, step: number, outside: ImplementResult["outside"]): { ids: string[]; blocking: string[] } {
    const out = { ids: [] as string[], blocking: [] as string[] };
    if (!outside.length) return out;
    const file = tasksPath(c);
    const p = file === null ? cardFile(c) : onDisk(c.wt, file);
    let text = existsSync(p) ? readFileSync(p, "utf8") : "";
    const notes: string[] = [];
    const rows: NewExternal[] = [];
    for (const o of outside) {
      const part = c.plan.parts.find((x) => x.tasks.some((t) => t.id === o.task));
      const task = part?.tasks.find((t) => t.id === o.task);
      const next = task ? moveTask(text, o.task) : null;
      if (!part || !task || next === null) {
        notes.push(`Claude named ${oneLine(o.task)} as a step outside its sandbox, but the plan has no open task with this ID.`);
        continue;
      }
      text = next;
      out.ids.push(o.task);
      if (o.blocking) out.blocking.push(o.task);
      rows.push({ part: part.n, kind: o.kind, title: task.title, why: o.why, host: "", planTask: o.task });
    }
    if (out.ids.length) {
      if (file === null) putCard(p, text);
      else writeFileSync(p, text);
      c.db.transaction(() => addExternal(c.db, c.id, rows, now()))();
      notes.push(`The app moved ${out.ids.join(", ")} to your checklist.`);
      refreshPlan(c);
      changed(c.id);
    }
    patchStep(c.db, step, { notes: [...stepDetailOf(c.db, step).notes, ...notes] });
    return out;
  }

  // The approved checks with their step row. A stop kills the commands (AC-B19). baseline: the checks on the part base. made: the tracked
  // paths that the commands changed (fix-setup-checks.md section 4.1), also in StepDetail.made. StepDetail.madeNew gets the new untracked
  // paths of a run that is not setup. The setup mark holds those of setup.
  async function checks(c: Ctx, item: string, kinds = CHECK_KINDS, baseline = false) {
    guard(c);
    const ac = new AbortController();
    enter(aborts, c.id, ac);
    try {
      changed(c.id);
      // spec.md AC-PRG51: the commits that the commands see.
      const heads = new Map<number, string>();
      for (const t of editTrees(c.trees)) heads.set(t.row.id, await headOf(t.wt));
      // One git status before the commands and one after them.
      const start = await changes(c.trees);
      const head = cleanOf(c, start) ? await headOf(c.wt) : null;
      const before = new Set(pathsOf(start));
      const own = appFiles(c);
      const newFiles = newOf(start).filter((p) => !own.has(p));
      const rewritten = rewrittenFiles(c, seenOf(start));
      const gate = item !== "setup" && !baseline;
      // Only a skip of an output that the app cannot compare needs the files. git writes the new content into its object store.
      const content = () => contentOf(c.trees).catch(() => null);
      const loose = !baseline && [...partSkips(c.db, c.id, c.part.id).values()].some((s) => noCompare(s.result));
      const from = loose ? await content() : null;
      const skip = gate ? skipCheck(c.db, c.id, c.part.id, from) : null;
      const br = gate ? baseRow(c) : null;
      const base = br && !br.stale ? br.detail.commands.filter((x) => !x.skipped) : [];
      const ended: string[] = [];
      const r = await checkStep({
        db: c.db,
        dataDir,
        project: c.t.project,
        repo: c.t.repo,
        wt: c.wt,
        kinds,
        signal: ac.signal,
        task: c.id,
        part: c.part.id,
        item,
        attempt: nextAttempt(c, "check", item),
        baseline,
        now,
        onChange: () => changed(c.id),
        passes: (x) => {
          if (!gate) return null;
          const v = skip?.(x);
          if (x.exit === 0) {
            if (v) ended.push(SKIP_PASSED(x.name));
            return v ? { before: "passed" } : null;
          }
          const was = onBase(x, base);
          return {
            base: againstBase(x, was?.same ? was : null),
            noCompare: noCompare(x),
            ...(v && { before: v.same ? "same" : "other", ...(v.same && { userSkip: true }), ...(v.unsure && { unsure: true }) }),
          };
        },
      });
      const end = r.status === "ran" ? await changes(c.trees) : [];
      const made = madeOf(before, seenOf(end.filter((e) => e.xy !== "??")));
      const madeNew = item !== "setup" ? newOf(end).filter((p) => !before.has(p)) : [];
      if (r.status === "ran")
        patchStep(c.db, r.step, {
          head,
          commandsHash: checksHash(c, kinds),
          made,
          madeNew,
          newFiles,
          ...((loose || r.commands.some((x) => "noCompare" in x && x.noCompare)) && { content: { start: from, end: await content() } }),
          ...(ended.length > 0 && { notes: [...stepDetailOf(c.db, r.step).notes, ...ended] }),
          ...(baseline && { setupHash: checksHash(c, ["setup"]), app: APP_BUILD }),
        });
      if (r.status === "ran") markMade(c, rewritten, seenOf(end));
      changed(c.id);
      if (r.status === "refused") block(c, { kind: "error", cause: "app", step: r.step, text: `Needs you: ${r.reason}` });
      if (r.commands.some((x) => x.stopped)) throw new Halt();
      if (r.green || !heldByOther(c)) guard(c);
      return { ...r, made, heads };
    } finally {
      leave(aborts, c.id, ac);
    }
  }

  // spec.md AC-PRG47: the command-made files that something changed after the commands, such as a Claude run with Bash. They stay out of the
  // commit (fix-setup-checks.md section 4.2), so the commit misses that change.
  function rewrittenFiles(c: Ctx, was: Seen): string[] {
    const { at, changed } = readMadeMark(c.wt);
    return [...was].filter(([p, v]) => changed.includes(p) || (at[p] !== undefined && at[p] !== v.h)).map(([p]) => p);
  }
  // The copy of the work that an update, its end, or its Undo drops. The app files get their own patch, because an edit of the user can be
  // among them, and moved is empty, because aside names those folders. aside: the sentences of the Task view. cut: the worktrees whose patch also holds
  // files that a merge or a rebase staged, so the page names no command for it.
  async function saveForUpdate(
    db: Database,
    part: number,
    trees: RepoTree[],
    file: string,
    entries: (wt: Worktree) => Promise<StatusEntry[]> = workEntries,
    cut: ReadonlySet<Worktree> = new Set(),
  ) {
    const app = appFileSet(db, part, trees[0]?.wt as Worktree);
    const c = await saveWork(trees, file, app, entries, true);
    const made = await saveWork(trees, file, { has: (p) => !app.has(p) }, entries, true).catch((e) => {
      throw withCopies(e, c.moved);
    });
    const own = made.files.map((f) => madeNote(f.patch));
    const aside = [...c.files.filter((f) => !cut.has(f.wt)).map((f) => backNote(f.wt, f.patch)), ...own, ...c.moved, ...made.moved];
    return { patch: c.patch, work: c.work, moved: [] as string[], aside, notes: [...copyNotes(c), ...own, ...made.moved] };
  }
  // The end of the commands. changed: rewrittenFiles from before them.
  function markMade(c: Ctx, changed: readonly string[], now: Seen) {
    const own = appFiles(c);
    const at = new Map([...now].flatMap(([p, v]) => (own.has(p) ? [[p, v.h] as const] : [])));
    writeMadeMark(c.wt, { at: Object.fromEntries(at), changed: changed.filter((p) => at.has(p)) });
  }

  // No worktree of the part has a change but the command-made set and, as new files, the app files.
  function cleanOf(c: Ctx, list: readonly Change[]) {
    const own = appFiles(c);
    const made = madeSet(c.db, c.part.id, c.wt);
    return list.every((e) => (e.xy === "??" ? own : made).has(e.path));
  }

  const checksHash = (c: Ctx, kinds: readonly CommandKind[]) => setupHash(taskCommands(c.db, c.id).filter((x) => kinds.includes(x.kind)));

  // part-session.md section 9.3.3, guard checks (spec.md section 6.7, Final checks): the newest gate checks ended green at this head with
  // this command list, and the worktree holds no work of a Claude run after them. Files that a run left after its commit, such as new
  // files of Bash, count only with a later run, so the guard ends.
  async function gateDone(c: Ctx) {
    // task-commands.md section 3.3: a rerun mark ("Run the checks again") runs the gate once more.
    if (c.db.query(Q.rerun).get({ part: c.part.id })) return false;
    // AC-PRG45: a commit that no row holds, such as one by hand in a submodule, goes the way of a commit of a run.
    if ((await unrecorded(c.db, c.part.id, c.trees)).length) return false;
    const r = c.db.query(Q.lastGate).get({ part: c.part.id }) as { id: number; state: string; detail_json: string } | null;
    if (r?.state !== "ok") return false;
    const d = stepDetail.parse(JSON.parse(r.detail_json));
    // skip-check.md S6: "Start this part again" and Undo end a skip, so its row no longer counts as green.
    if (d.commands.some((x) => x.userSkip)) {
      const skips = partSkips(c.db, c.id, c.part.id);
      if (d.commands.some((x) => x.userSkip && !skips.has(x.id ?? ""))) return false;
    }
    if (d.head !== (await headOf(c.wt)) || d.commandsHash !== checksHash(c, CHECK_KINDS)) return false;
    if (!c.db.query(Q.claudeAfter).get({ part: c.part.id, id: r.id })) return true;
    const own = appFiles(c);
    return !(await dirty(c.trees)).some((p) => !own.has(p));
  }

  // part-session.md section 9.3.3, guard review: a commit of Claude's work has no own review yet, or an own review after it holds a
  // confirmed blocker or major point. Each changed submodule and added repository needs its own review too. An unchanged head keeps its
  // stored review and writes no row, so a review at the current head also counts.
  async function reviewDue(c: Ctx) {
    const part = c.part.id;
    const after = workCommit(c.db, part);
    const runs = reviewsAfterWork(c.db, part, after);
    if (runs === null) return false;
    if (runs.some((run) => mustFix(pointsOf(c, run)).length > 0)) return true;
    // A repository whose review failed too often at this commit goes on without one (tasks.ts reviewGivenUp).
    const due = (repo: number | null, head: string) => reviewGivenUp(c.db, part, ownReviewKey(c.id, part, repo, head)) === null;
    // A commit in an added repository moves no main head, and the review of an unchanged head writes no row.
    const head = await headOf(c.wt);
    const main = runs.length
      ? null
      : (c.db.query(Q.reviewAt).get({ part, key: `${ownReviewKey(c.id, part, null, head)}%` }) as { run: number } | null);
    if (main ? mustFix(pointsOf(c, main.run)).length > 0 : !runs.length && due(null, head) && (await mainChanged(c))) return true;
    return (await changedSubs(c)).some((s) => {
      const row = `task:${c.id}:part:${part}:review:${s.tree.row.id}:`;
      return c.db.query(Q.subReviewed).get({ part, after, row: `${row}%`, at: `${row}${s.head}:%` }) === null && due(s.tree.row.id, s.head);
    });
  }

  // spec.md section 6.7, Line endings, Repair (AC-B171): a part with line-ending-only changes from before the line end rule gets one
  // forward commit. Each file that changed since the part base takes the line ends of its base blob. The check runs once per set of
  // heads, and a repair that changes nothing commits nothing, so it never loops. A part with work that waits for its commit and an
  // adopted part get none. A file whose line ends came with the commits of another branch stays as it is (AC-PRG203).
  const baseMatched = new Set<string>();
  async function matchBase(c: Ctx) {
    if (c.part.adopted || !c.who || stepAfterCommit(c.db, c.part.id)) return;
    // The repair commit starts no own review, so it records no commit that the checks did not see.
    if ((await unrecorded(c.db, c.part.id, c.trees)).length) return;
    const trees = [
      { id: c.trees.find((x) => x.row.role === "main")?.row.id as number, wt: c.wt, full: "", base: c.base, head: await headOf(c.wt) },
      ...(await changedSubs(c)).map((s) => ({
        id: s.tree.row.id,
        wt: s.tree.wt as Worktree,
        full: s.tree.full,
        base: s.base,
        head: s.head,
      })),
    ];
    const key = `${c.part.id}:${trees.map((x) => x.head).join(",")}`;
    if (baseMatched.has(key)) return;
    const off: typeof trees = [];
    for (const x of trees)
      if ((await changedLines(x.wt, x.base, x.head, [], true)).lines !== (await changedLines(x.wt, x.base, x.head, [])).lines) off.push(x);
    // The repair commit takes every tracked change, so each worktree must equal its HEAD first. A later check at these heads tries again.
    // The command-made set does not count: the repair leaves it on disk and out of the commit (fix-setup-checks.md section 4.2).
    const made = madeSet(c.db, c.part.id, c.wt);
    for (const t of off.length ? c.trees : [])
      if (t.wt && (t.row.role === "main" || t.row.access === "edit")) {
        const kept = new Set(inTree(t.full, made));
        const diff = (await wtGit(t.wt, ["diff", "--name-only", "-z", "--ignore-submodules=all", "HEAD"])).split("\0");
        if (diff.some((p) => p && !kept.has(p))) return;
      }
    baseMatched.add(key);
    if (!off.length) return;
    for (const x of off) await matchEol(x.wt, [], undefined, x.base, [...inTree(x.full, made), ...(await theirEnds(c, x))]);
    const message = `${c.label}: Match the line endings of the base`;
    await commitTask({
      db: c.db,
      task: c.id,
      part: c.part.id,
      wt: c.wt,
      item: "eol",
      message,
      who: c.who,
      allow: [],
      trees: c.trees,
      asIs: true,
      keepOut: (await dirty(c.trees)).filter((p) => made.has(p)),
      now,
    });
    changed(c.id);
  }

  // AC-PRG203: the files of base..head whose line ends came with a merge into the task branch, or with "Get their commits". A get without a
  // merge commit is in its update row only.
  async function theirEnds(c: Ctx, x: { id: number; wt: Worktree; base: string; head: string }): Promise<string[]> {
    const spans: [from: string, to: string][] = [];
    const joins = await wtGit(x.wt, ["rev-list", "--merges", "--first-parent", "--parents", x.head, `^${x.base}`]);
    for (const m of joins.split("\n").filter(Boolean)) {
      const [, own, ...others] = m.split(" ") as [string, string, ...string[]];
      for (const to of others) {
        const from = await mergeBase(dataDir, x.wt.cache, own, to);
        if (from && !(await holds(x.wt, to, x.base))) spans.push([from, to]);
      }
    }
    for (const r of c.db.query(Q.gotCommits).all({ part: c.part.id }) as { detail_json: string }[]) {
      const u = stepDetail.parse(JSON.parse(r.detail_json)).update;
      const from = u?.preHeads.find((h) => h.taskRepo === x.id)?.pushed;
      const to = u?.repos.find((p) => p.taskRepo === x.id)?.newBaseHead;
      if (from && to && (await holds(x.wt, to, x.head))) spans.push([from, to]);
    }
    const own = spans.length ? await endsChanged(x.wt, x.base, x.head) : [];
    const out: string[] = [];
    for (const [from, to] of own.length ? spans : []) out.push(...(await endsChanged(x.wt, from, to, own)));
    return out;
  }

  // part-session.md section 2.6 item 7 (build-redesign.md Q1): the line-end repair, then the changed lines of the part against the line
  // budget. Over it, the commit row gets a note. The part never stops for it. step: the commit row; null counts only. spec-pr-path.md
  // section 4.2: the plan of a spec part gets no note.
  async function sizeNote(c: Ctx, step: number | null) {
    await matchBase(c);
    const n = await countLines(c);
    if (n.lines <= c.budget || c.keep || step === null || c.part.kind === "spec") return;
    const note = `This PR has ${n.lines} changed lines, over your ${c.budget} limit.`;
    patchStep(c.db, step, { notes: [...stepDetailOf(c.db, step).notes, note] });
  }

  // The changed lines and files of the part and of each changed repository, stored in task_part and task_pr (spec.md section 6.16.8:
  // the dialog row names both).
  async function countLines(c: Ctx): Promise<LineCount> {
    const n = await changedLines(c.wt, c.base, await headOf(c.wt), c.exclude);
    c.db.query(Q.lines).run({ id: c.part.id, lines: n.lines, files: n.files, now: now() });
    // spec.md section 6.16.6, Line budget: the sum over the changed repositories.
    for (const s of await changedSubs(c)) {
      const m = await changedLines(s.tree.wt as Worktree, s.base, s.head, c.exclude);
      c.db.query(Q.subLines).run({ part: c.part.id, repo: s.tree.row.id, lines: m.lines, files: m.files });
      n.files += m.files;
      n.added += m.added;
      n.removed += m.removed;
      n.lines += m.lines;
    }
    return n;
  }

  const deniedText = (p: PathProblem[]) =>
    `Needs you: the checks left ${p
      .slice(0, 3)
      .map((x) => x.path)
      .join(", ")}${p.length > 3 ? ` and ${p.length - 3} more` : ""}, which the app does not commit.`;

  // spec.md section 6.7, Commit, and part-session.md section 2.6 item 5: one commit per green gate with the user's name and email. The
  // body names the tasks that the commit ticks. Then the size note, and the session heads move (section 2.2). own: the files that the
  // app wrote for this commit, by absolute path. Returns the commit row, or null when nothing was to commit, and the tips of commitTask.
  async function commit(c: Ctx, item: string, message: string, allow: string[], own: string[] = []) {
    guard(c);
    if (!c.who) block(c, { kind: "error", cause: "app", step: null, text: "Needs you: set user.name and user.email in your git config." });
    // fix-setup-checks.md section 4.2: the paths that only the setup or check commands changed stay on disk and out of the commit.
    const made = madeSet(c.db, c.part.id, c.wt);
    const keepOut = (await dirty(c.trees)).filter((p) => made.has(p));
    const ticks = await ticksOf(c);
    const r = await commitTask({
      db: c.db,
      task: c.id,
      part: c.part.id,
      wt: c.wt,
      item,
      message: ticks?.length ? `${message}\n\nTasks done: ${ticks.join(", ")}` : message,
      who: c.who,
      allow,
      own,
      trees: c.trees,
      keepOut,
      onBase: (tree, x) => headOnBase(c.id, tree, x),
      now,
    }).catch((e) => {
      if (e instanceof PointerBack) blockBack(c, e);
      throw e;
    });
    if (r.status === "refused") block(c, { kind: "denied_path", cause: "commit", step: null, text: deniedText(r.problems) });
    if (r.status === "committed") draftFixes(c, r.commits);
    changed(c.id);
    const step = r.status === "committed" ? r.step : null;
    // ps5-plan.md D5: the ticks of the commit body.
    if (step !== null && ticks?.length) patchStep(c.db, step, { ticked: ticks });
    if (step !== null && stepDetailOf(c.db, step).foreign.length) await followBase(c);
    await sizeNote(c, step);
    if (step !== null) moveHeads(c.db, c.part.id, await headsNow(c), now());
    return { step, tips: r.tips };
  }
  // AC-PRG179: a merge by hand can bring a newer base, as "Get their commits" can (AC-PRG106).
  async function followBase(c: Ctx) {
    const part = parts(c.db, c.id).find((p) => p.id === c.part.id) as PartRow;
    const t = taskRow(c.db, c.id) as TaskRow;
    for (const r of updateRepos(c.db, t, updateBase(c.db, t, part))) {
      const wt = c.trees.find((x) => x.row.id === r.row.id)?.wt;
      const base = wt && (await baseAfter(wt, r.baseCommit, r.head, await fetchedBase(dataDir, c.id, r)));
      if (!base || base === r.baseCommit) continue;
      await keepStarts(c.db, c.id);
      c.db.transaction(() => {
        keepStart(c.db, part.id, r);
        setBase(c.db, c.id, part, r, base, r.head);
      })();
      if (r.row.role === "main") c.base = base;
    }
  }
  function setBase(db: Database, id: number, part: PartRow, r: UpdateRepo, base: string, head: string) {
    if (r.row.role !== "main") {
      db.query(Q.repoBase).run({ id: r.row.id, base });
      db.query(Q.prBase).run({ part: part.id, repo: r.row.id, base, head });
    } else if (part.base_commit !== null) db.query(Q.partBase).run({ id: part.id, base, now: now() });
    else {
      db.query(Q.baseCommit).run({ id, base });
      if (r.row.id) db.query(Q.repoBase).run({ id: r.row.id, base });
    }
  }
  const blockBack = (c: Ctx, e: PointerBack) =>
    block(c, { kind: "error", cause: "app", step: null, part: c.part.id, text: `Needs you: ${e.message}` });
  // spec.md AC-PRG55: the fetched base branch of the submodule holds the commit. An unknown answer keeps the row, so its PR still opens.
  // first: the commit is one that the base branch itself had, and not a commit that a merge brought in.
  async function headOnBase(id: number, tree: RepoTree, commit: string, first = false): Promise<boolean> {
    const { row } = tree;
    if (!row.project || !row.repo || !row.base_branch) return false;
    const at = {
      row,
      project: row.project,
      repo: row.repo,
      base: row.base_branch,
      baseCommit: commit,
      head: commit,
      published: false,
      theirs: null,
      picked: false,
    };
    try {
      const base = await fetchBase(dataDir, id, at, await review.taskRemote(row.project, row.repo));
      if (first && !(await wtGit(tree.wt as Worktree, ["rev-list", "--first-parent", base, "--not", `${commit}^@`])).includes(commit))
        return false;
      return await baseIn(dataDir, { ...at, head: base }, commit);
    } catch (e) {
      log(`Task ${id}: could not read the base branch of ${row.project}/${row.repo}: ${noUrl((e as Error).message)}`);
      return false;
    }
  }

  // ---------- PR comments of a task part (docs/plans/review-v2/ps6-ps7-plan.md section 4, PS6-B) ----------

  // AC-B392: the first commit after a comment run writes "Fixed in <short>: <reason>" for each thread that Claude fixed. After red checks
  // that is the commit after Continue. The reply run that sorted the comments owns the drafts. fix.commit is the full hash, because the
  // outbox matches pr_commit.hash. build-record.md section 15.4: a draft names the commit of the repository of its PR. commits: as in
  // CommitResult.
  function draftFixes(c: Ctx, commits: { repo: number | null; commit: string }[]) {
    const rows = c.db.query(Q.undrafted).all({ part: c.part.id }) as { id: number }[];
    if (!rows.length) return;
    const me = settings.config()?.userSlug ?? null;
    c.db.transaction(() => {
      for (const { id } of rows) {
        const info = stepDetailOf(c.db, id).instruct;
        const k = info?.comments;
        if (!info || !k?.verdicts || k.drafted) continue;
        for (const { pr, run } of runsOf(k)) {
          const drafts = currentDrafts(c.db, pr);
          const fix = fixOf(c, commits, pr);
          for (const v of k.verdicts)
            if (fix && v.verdict === "fixed" && (v.pr ?? k.pr) === pr)
              writeThreadDraft(c.db, drafts, me, {
                pr,
                run,
                thread: v.thread,
                line: `Fixed in ${shortHash(fix.commit)}${fix.of}: ${v.reason}`,
                reason: "The task committed the fix.",
                origin: "fix",
                fix: { id: null, commit: fix.commit, ...(fix.pr === undefined ? {} : { pr: fix.pr }) },
                resolveEvidence: null,
                read: readOf(k, pr, v.thread),
              });
        }
        patchStep(c.db, id, { instruct: { ...info, comments: { ...k, drafted: true } } });
      }
    })();
  }

  // The source of a plan change, as each file and the Questions tab name it. Only facts of the app: the comment text is untrusted.
  const changeAt = (p: PartPr, many: boolean, thread: number, place: string) =>
    `PR #${p.prId}${many ? ` of ${p.project}/${p.repo}` : ""}, thread ${thread}, ${oneLine(place).slice(0, 300)}`;

  // The sorted runs of a comment run, one per PR (build-record.md section 15).
  const runsOf = (k: InstructComments) => [{ pr: k.pr, run: k.run }, ...(k.more ?? [])];
  // The newest message of a sent thread at the send.
  const readOf = (k: InstructComments, pr: number, thread: number) =>
    k.threads.find((t) => t.thread === thread && (t.pr ?? k.pr) === pr)?.replyTo;

  type PrRow = { id: number; project: string; repo: string; pr_id: number };
  const prRowOf = (db: Database, id: number) => db.query(Q.prHeads).get({ id }) as (PrRow & Parameters<typeof contextThreads>[1]) | null;

  // The PR of a repository of the part. repo: as in CommitResult.commits.
  const prOf = (c: Ctx, repo: number | null) =>
    (
      (repo === null ? c.db.query(Q.partPr).get({ id: c.part.id }) : c.db.query(Q.repoPr).get({ part: c.part.id, repo })) as {
        pr: number | null;
      } | null
    )?.pr ?? null;
  const repoIn = (t: RepoTree) => (t.row.role === "main" ? null : t.row.id);
  // The worktree of the repository of a PR of the part.
  const treeOf = (c: Ctx, pr: number) => c.trees.find((t) => prOf(c, repoIn(t)) === pr);

  // build-record.md section 15.4: the commit that a "Fixed in" draft on a PR names. Without a commit in the repository of the PR, it is
  // the commit of another repository, main first, and pr is the PR that must show it. of: its repository for the text.
  function fixOf(
    c: Ctx,
    commits: { repo: number | null; commit: string }[],
    pr: number,
  ): { commit: string; of: string; pr?: number } | null {
    const own = commits.find((x) => prOf(c, x.repo) === pr);
    if (own) return { commit: own.commit, of: "" };
    const other = commits.at(-1);
    if (!other) return null;
    const at = c.trees.find((t) => repoIn(t) === other.repo)?.row;
    const holder = prOf(c, other.repo);
    return { commit: other.commit, of: at ? ` of ${at.project}/${at.repo}` : "", ...(holder ? { pr: holder } : {}) };
  }

  // AC-B392: a reset of the uncommitted work removed the fixes of each comment run of the part that waits for its commit, so no later
  // commit may claim them. step: a step row of the part.
  function closeComments(db: Database, step: number) {
    const part = (db.query(Q.stepPart).get({ id: step }) as { part: number | null } | null)?.part ?? null;
    if (part === null) return;
    db.transaction(() => {
      for (const { id } of db.query(Q.undrafted).all({ part }) as { id: number }[]) {
        const d = stepDetailOf(db, id);
        const info = d.instruct as InstructDetail;
        if (!info.comments) continue;
        patchStep(db, id, { instruct: { ...info, comments: { ...info.comments, drafted: true } }, notes: [...d.notes, RESET_COMMENTS] });
      }
    })();
  }

  // context/comments.md of a comment run: the sent threads as they are now, by group. A thread with no live message is left out. With
  // several PRs in the part, a heading names the PR of the groups and the folder of its files (build-record.md section 15.7).
  function commentsOf(c: Ctx, k: InstructComments): ContextFile {
    const me = settings.config()?.userSlug ?? null;
    const named = runsOf(k).length > 1 || partPrs(c.db, c.part.id).length > 1;
    const ended = sentRuns(c.db, c.part.id).filter((x) => x.k.verdicts);
    const groups = runsOf(k).flatMap((r) => {
      const pr = prRowOf(c.db, r.pr);
      if (!pr) return [];
      const now = new Map(contextThreads(c.db, pr, me, dataDir).map((t) => [t.id, t]));
      const drafts = currentDrafts(c.db, r.pr);
      const sortOf = (thread: number) => {
        const d = drafts.get(thread);
        const p = d ? (JSON.parse(d.payload_json) as ReplyPayload) : null;
        const old = ended.map((x) => verdictOf(x.k, r.pr, thread)).find((v) => v);
        const told = old?.verdict === "cannot" || old?.verdict === "objection" ? old.reason : "";
        const said = d?.body.trim();
        const saw = [
          ...(p?.reason.trim() ? [`- Reason of the sort: ${oneLine(p.reason)}`] : []),
          ...(p?.proof ? [`- Proof: ${oneLine(p.proof.path)}:${p.proof.line} “${oneLine(p.proof.quote)}”`] : []),
          ...(p?.basis ? [`- Basis (${p.basis.source}): “${oneLine(p.basis.quote)}”`] : []),
          ...(told ? [`- Reason of your last run: ${oneLine(told)}`] : []),
          ...(said ? ["- Reply draft:", "", indentBlock(said)] : []),
        ];
        return { sort: p && replyVerdict(p), saw };
      };
      const head = named
        ? { pr: `# PR #${pr.pr_id} in ${pr.project}/${pr.repo}\n\nThe files of this PR are in ${folderOf(c, r.pr)}.` }
        : {};
      return groupsOf(k.threads.filter((t) => (t.pr ?? k.pr) === r.pr)).map((g) => ({
        n: g.n,
        threads: g.threads.flatMap((t) => {
          const x = now.get(t.thread);
          return x ? [{ ...x, id: t.shown ?? x.id, ...sortOf(t.thread) }] : [];
        }),
        ...head,
      }));
    });
    return commentsFile(groups.filter((g) => g.threads.length > 0));
  }

  // The folder of the repository of a PR as a run sees it. RepoTree.full starts at the main repository root.
  const folderOf = (c: Ctx, pr: number) => {
    const full = treeOf(c, pr)?.full ?? "";
    return full.startsWith("../") ? `./${full.slice(3)}` : full ? `./repo/${full}` : "./repo";
  };

  // task-comments.md section 3.7: the proof of an objection is a line of a repository file or of the task text. The plan and an answer
  // prove nothing against the choice of the user, so a quote of them does not count as found.
  function objectionHolds(c: Ctx, cite: string, quote: string, root = ""): boolean {
    const path = (cite.trim().split(/[:#]/)[0] ?? "").replace(/^\.\//, "").replace(/^context[\\/]/, "");
    const issue = taskFilesOf(c.db, dataDir, c.t, filesFor(c)).files.find((f) => f.name === path);
    if (issue) return quoteHolds(quote, issue.text);
    const names = levelDocs(docsLevel(c.docs));
    const plan = names.map((n) => onDisk(c.wt, specPath(c.specDir, n)));
    if (names.some((n) => path === `spec/${n}.md`)) return false;
    return citePaths(c, path, root).some((f) => !plan.includes(f) && statSync(f).isFile() && quoteHolds(quote, readFileSync(f, "utf8")));
  }

  // AC-B390 and AC-B391: one verdict per sent thread, kept in the run row. The user chose Fix, so a push-back is a cannot: it writes no
  // reply, and the thread comes back with the reason (task-comments.md section 3.6). So is an objection after Fix anyway (section 3.7).
  // build-record.md section 5: the verdict keeps why and cite with the path check.
  function judgeComments(c: Ctx, r: { step: number; result: ImplementResult }, k: InstructComments) {
    // build-record.md section 15.7: Claude answers with the number of comments.md. A thread of another PR has its PR in the note.
    const sent = new Map(k.threads.map((t) => [t.shown ?? t.thread, t]));
    const name = (t: InstructComments["threads"][number]) => {
      const pr = t.pr === undefined ? null : prRowOf(c.db, t.pr);
      return `thread ${t.thread}${pr ? ` of PR #${pr.pr_id} in ${pr.project}/${pr.repo}` : ""}`;
    };
    const seen = new Set<number>();
    const verdicts: NonNullable<InstructComments["verdicts"]> = [];
    const notes: string[] = [];
    for (const p of r.result.points) {
      const t = sent.get(p.id);
      if (!t) notes.push(`Claude gave a verdict for thread ${p.id}, which the run did not send. The app dropped it.`);
      else if (seen.has(p.id)) notes.push(`Claude gave ${name(t)} a second verdict. The app kept the first.`);
      else {
        seen.add(p.id);
        const verdict = p.verdict === "fixed" || (p.verdict === "objection" && !t.anyway) ? p.verdict : "cannot";
        const root = treeOf(c, t.pr ?? k.pr)?.full;
        const quote = p.quote?.trim() ?? "";
        verdicts.push({
          thread: t.thread,
          ...(t.pr === undefined ? {} : { pr: t.pr }),
          verdict,
          reason: p.reason.trim(),
          why: p.why,
          cite: p.cite.trim(),
          ...(verdict === "objection"
            ? { citeFound: objectionHolds(c, p.cite, quote, root), quote }
            : { citeFound: citeFound(c, p.cite, root) }),
        });
      }
    }
    for (const [shown, t] of sent) if (!seen.has(shown)) notes.push(`No verdict for ${name(t)}.`);
    c.db.transaction(() => {
      const d = stepDetailOf(c.db, r.step);
      const info = d.instruct as InstructDetail;
      patchStep(c.db, r.step, { instruct: { ...info, comments: { ...k, verdicts } }, notes: [...d.notes, ...notes] });
      const ask = r.result.descriptionAsk.trim();
      // The answer of the run names no PR, so each PR of the run gets the request.
      if (ask) for (const { pr } of runsOf(k)) storeDescriptionAsk(c.db, pr, ask);
    })();
    if (r.result.descriptionAsk.trim()) live.broadcast("changed", { prs: runsOf(k).map((x) => x.pr) });
  }

  // ---------- A look at a red build (jenkins-logs.md sections 2 to 4) ----------

  const ciLogPath = (db: Database, id: number, name: string) => join(taskDir(dataDir, db, id), "ci", name);

  // context/ci-log.md of a look or of the fix of its finding.
  async function lookFile(c: Ctx, look: CiLook): Promise<ContextFile> {
    const path = ciLogPath(c.db, c.id, look.log);
    const at = c.db.query(Q.ciPr).get({ part: c.part.id, pr: look.pr }) as { repo: number | null } | null;
    const tree = at ? c.trees.find((x) => (at.repo === null ? x.row.role === "main" : x.row.id === at.repo)) : undefined;
    const base = !tree?.wt ? null : tree.row.role === "main" ? c.base : await startOf(c.db, c.part.id, c.trees, tree);
    const names = tree?.wt && base ? await wtGit(tree.wt, ["diff", "--name-only", "-z", "--ignore-submodules=none", base, "HEAD"]) : "";
    return ciLogFile({
      ...{ build: look.build, head: look.head, facts: look.facts, finding: look.result, read: look.read },
      text: existsSync(path) ? readFileSync(path, "utf8") : null,
      files: names.split("\0").filter(Boolean),
    });
  }

  function failLook(db: Database, row: number, text: string) {
    const d = stepDetailOf(db, row);
    endStep(db, row, "failed", { ...d, look: { ...(d.look as CiLook), error: text } }, now());
  }

  // One look. "This PR broke it" and "something else" count only with a line that the log holds. A resume that failed before any tool call
  // runs once more with a new session. A cap or a limit ends the look, and the user asks again.
  async function lookRun(c: Ctx, first: number) {
    const plan = readPlan(c);
    if (!("error" in plan)) c.plan = plan;
    let row = first;
    for (let again = false; ; again = true) {
      const look = stepDetailOf(c.db, row).look as CiLook;
      const failure = await lookFile(c, look);
      const step = (a: number) => partStepFile(c.plan, c.plan.parts, "look", a);
      const { r } = await runStep(c, "instruct", LOOK.item, { allow: [], step, failure, row, purpose: "look", again });
      if (!r || r.status === "cancelled") throw new Halt();
      const d = stepDetailOf(c.db, row);
      if (!r.result) {
        if (r.resumed && r.events === 0 && !again && r.kind !== "usage_limit") {
          patchStep(c.db, row, { notes: [...d.notes, RESUME_FAILED] });
          row = requeue(c.db, c.id, row);
          continue;
        }
        return failLook(
          c.db,
          row,
          r.moved.length ? "The git state of the part changed during the run." : oneLine(r.text ?? "The run failed."),
        );
      }
      const got = r.result.ci;
      const body = ciLogBody(readFileSync(ciLogPath(c.db, c.id, look.log), "utf8"));
      const said = [...new Set(got?.lines)].filter((l) => l.trim());
      const lines = said.filter((l) => quoteFound(l, [{ tail: body }])).slice(0, CI_LINES_MAX);
      patchStep(c.db, row, {
        look: {
          ...look,
          result: {
            caused: got && lines.length ? got.caused : "unclear",
            why: oneLine(got?.why ?? "") || CI_NO_CAUSE,
            lines: lines.map(oneLine),
          },
        },
        notes: [...d.notes, ...(lines.length < said.length ? [CI_QUOTE_LOST] : [])],
      });
      return;
    }
  }

  // The driver of one look. It never writes the state, the reason, or a commit of the part, so nothing of the task needs a restore.
  async function driveLook(db: Database, id: number, partId: number, row: number) {
    let c: Ctx | null = null;
    const mine = claim(id, partId);
    try {
      if (!mine) throw new Error(WORKING);
      const part = parts(db, id).find((p) => p.id === partId) as PartRow;
      c = await context(db, taskRow(db, id) as TaskRow, part, "look");
      c.phase = "idle";
      send(c, { type: "GO" }, { look: true });
      await lookRun(c, row);
      send(c, { type: "RUN_DONE" }, { unchanged: true });
    } catch (e) {
      if (c && c.phase === "following") send(c, { type: "STOPPED" });
      if (!(e instanceof Halt)) log(`Task ${id}: the look at the red build failed: ${noUrl((e as Error).message)}`);
      const last = db.query(Q.newestLook).get({ part: partId }) as { id: number; state: string };
      const open = last.state === "waiting" || last.state === "running";
      // The app stop cancels the run too. Only a Stop of the user ends the look with no answer.
      if (stopping.has(id)) {
        if (open) endStep(db, last.id, "cancelled", stepDetailOf(db, last.id), now());
      } else if (closing && (open || last.state === "cancelled")) failLook(db, last.id, LOOK_RESTART);
      else if (open) failLook(db, last.id, e instanceof Halt ? "The run did not start." : noUrl((e as Error).message));
    } finally {
      if (mine) leave(active, id, partId);
    }
  }

  // The checks of both ci routes: an open PR of the part whose pushed commit has a red build, and a part that takes a follow-up now.
  function redBuild(
    db: Database,
    t: TaskRow,
    partId: number,
    pr: number,
  ): { part: PartRow; on: PartPr; build: BuildDto } | { error: string } {
    const part = parts(db, t.id).find((p) => p.id === partId);
    const on = partPrs(db, partId, true).find((x) => x.pr === pr);
    if (!part || !on) return { error: NO_TASK_PR };
    if (part.kind === "spec") return { error: SPEC_CI };
    const row = db.query(Q.ciPr).get({ part: partId, pr }) as { head: string | null; pushed: string | null } | null;
    if (!row?.pushed || row.head !== row.pushed) return { error: CI_PUSH_FIRST };
    const build = buildOf(db, pr);
    if (!build || build.head !== row.pushed || build.counts.failed === 0) return { error: CI_NOT_FAILED };
    const target = instructTarget(db, t, partId);
    if ("error" in target) return { error: target.error };
    if (drivers.has(t.id)) return { error: WORKING };
    return { part, on, build };
  }

  // jenkins-logs.md section 3: each click reads the builds of the commit again. The stored list stands in when Bitbucket does not answer.
  async function buildsNow(head: string | null): Promise<BuildStatus[] | null> {
    if (head === null) return null;
    const forge = await settings.provider().catch(() => null);
    return forge ? forge.buildStatuses(head).catch(() => null) : null;
  }
  function stillRed(list: readonly BuildStatus[] | null, key: string | null): { status: BuildStatus } | { error: string } {
    if (!list) return { error: CI_NO_LIST };
    const status =
      key === null ? list.find((b) => b.state === "FAILED") : (list.find((b) => b.key === key) ?? list.find((b) => b.name === key));
    if (status?.state === "FAILED") return { status };
    opts.syncNow?.();
    const name = oneLine(status?.name ?? "");
    return { error: status?.state === "SUCCESSFUL" ? CI_GREEN(name) : status?.state === "INPROGRESS" ? CI_RUNS(name) : CI_NOT_FAILED };
  }

  // jenkins-logs.md section 2, Facts: the builds of the commit, of the target branch, and of the other open PRs. target: null without an
  // answer of Bitbucket.
  function ciFacts(db: Database, on: PartPr, builds: string, branch: string, target: readonly BuildStatus[] | null) {
    const others = (
      db.query(Q.otherBuilds).all({ project: on.project, repo: on.repo, pr: on.pr }) as (RawBuild & {
        pr_id: number;
        source_head: string | null;
      })[]
    ).flatMap((r) => {
      const b = toBuild(r, r.source_head);
      const red = b?.builds?.filter((x) => x.state === "FAILED").map((x) => oneLine(x.name)) ?? [];
      return b?.state === "failed" ? [`PR #${r.pr_id}: ${red.join(", ") || "names not known"}`] : [];
    });
    const rest = others.length > OTHER_PRS_MAX ? `; and ${others.length - OTHER_PRS_MAX} more PRs` : "";
    const line = target && `On ${oneLine(branch)}: ${buildList(target)}`;
    return {
      target: line,
      facts: [
        `Builds of this commit: ${builds}`,
        `Builds of the target branch: ${line ?? "Bitbucket did not answer."}`,
        `Red builds of the other open PRs of this repository that the app follows: ${others.length ? `${others.slice(0, OTHER_PRS_MAX).join("; ")}${rest}.` : "none."}`,
      ],
    };
  }

  // The newest baseline row of the part (spec.md section 6.7, Baseline). stale: another app build or setup list ran it. changed: stale,
  // or another check list ran it. A changed check command is compared by its argv (onBase), so the rest of the row still counts. old:
  // stale only by another app build, so only the red_before ask uses it. A row with no setupHash is not old. null: no baseline ran.
  function baseRow(c: Ctx): { detail: StepDetail; stale: boolean; changed: boolean; old: boolean } | null {
    const r = c.db.query(Q.baseline).get({ part: c.part.id }) as { detail_json: string } | null;
    if (!r) return null;
    const detail = stepDetail.parse(JSON.parse(r.detail_json));
    const sameSetup = detail.setupHash === checksHash(c, ["setup"]);
    const stale = detail.app !== APP_BUILD || !sameSetup;
    return {
      detail,
      stale,
      changed: stale || detail.commandsHash !== checksHash(c, CHECK_KINDS),
      old: detail.app !== APP_BUILD && sameSetup,
    };
  }

  // The checks on the part base (spec.md section 6.7, Baseline), or null before they ran. A stale run counts as not run.
  function baselineOf(c: Ctx): BaseRun[] | null {
    const r = baseRow(c);
    return r && !r.stale ? baseRuns(r.detail.commands) : null;
  }

  // spec.md section 6.7, Baseline: a changed baseline runs again only on the tree that it ran on: its HEAD with no change but the app
  // files. The new row records the current values, so the fact ends.
  async function baseAgain(c: Ctx): Promise<boolean> {
    const r = baseRow(c);
    return !!r?.changed && r.detail.head !== null && r.detail.head === (await headOf(c.wt)) && cleanOf(c, await changes(c.trees));
  }

  // task-builder-v2.md section 6.3 (app facts only): a check that did not start is a fault of this computer. spec.md section 6.7: a check
  // that reached its time limit stops for "Change the time limit". The part waits on each pass and starts no fix run.
  function envStop(c: Ctx, k: { step: number }, failed: StepDetail["commands"], base: readonly BaseRun[] | null) {
    const lost = failed.filter(envFault);
    const late = failed.filter((x) => x.timedOut);
    if (!lost.length && !late.length) return;
    send(c, { type: "CHECKS_RED" });
    if (lost.length)
      block(c, {
        kind: "red",
        cause: "check_env",
        step: k.step,
        text: `Needs you: ${checkList(lost)} of part ${c.part.ord} cannot run on this computer: ${lost.map((x) => x.notRun).join("; ")}. Change ${lost.length === 1 ? "it" : "them"} in More, Commands of this task, then run the checks again.`,
      });
    const limit = late.length === 1 ? `its time limit of ${limitText(late[0]?.timeoutSec ?? 0)}` : "their time limits";
    const also = late.every((x) => onBase(x, base)?.timedOut === true) ? ", also on the part base" : "";
    block(c, {
      kind: "red",
      cause: "check_time",
      step: k.step,
      text: `Needs you: ${checkList(late)} of part ${c.part.ord} reached ${limit}${also}. Change the time limit, then run the checks again.`,
    });
  }

  // part-session.md section 2.6 items 3 and 4: the gate. Red checks start at most "Test-fix tries" fix runs (AC-B11). The value is read
  // when the checks first go red. check-fix.md items 1 and 3: red checks that all failed on the part base too, with the same failure
  // (sameFailure), stop once per item, and a fix run that changes no file stops too. The same error lines do not prove the same
  // cause. So Continue lets the fixes run. With no fresh base, the same failure on an old base row (baseRow) asks once too,
  // and all other uses keep the fresh base only. The phase is checking at the start and at the end. Returns the green check row.
  async function greenOrFix(
    c: Ctx,
    item: string,
    allow: string[],
    step: (attempt: number) => ContextFile,
    purpose: SessionPurpose = "checks",
  ) {
    const base = baselineOf(c);
    const row = base ? null : baseRow(c);
    const prior = row?.old ? baseRuns(row.detail.commands) : null;
    let k = await checks(c, item);
    const marks = c.db.query(Q.rerun).all({ part: c.part.id }) as { id: number }[];
    for (const m of marks) patchStep(c.db, m.id, { rerun: false });
    const fixTries = runLimitsOf(settings.config()?.runLimits).testFixTries;
    for (let tries = 0; !k.green; tries++) {
      const failed = redOf(k.commands);
      envStop(c, k, failed, base);
      if (marks.length) {
        send(c, { type: "CHECKS_RED" });
        block(c, {
          kind: "red",
          cause: "checks",
          step: k.step,
          text: `Needs you: ${checkList(failed)} of part ${c.part.ord} ${failed.length === 1 ? "is" : "are"} still red after the checks ran again. Continue starts the fix runs.${fileLockHint(failed, platform, "Continue")}`,
        });
      }
      const allSame = (b: readonly BaseRun[] | null) => failed.length > 0 && failed.every((x) => sameFailure(x, b));
      const allOld = allSame(base);
      if ((allOld || allSame(prior)) && !c.db.query(Q.redBeforeSeen).get({ part: c.part.id, item })) {
        patchStep(c.db, k.step, { redBefore: true });
        send(c, { type: "CHECKS_RED" }, { redBefore: true });
        const why = allOld
          ? "also failed on the part base."
          : "failed with the same errors on the part base, when another app version ran it. The app did not run the part base again.";
        block(c, {
          kind: "question",
          cause: "red_before",
          step: k.step,
          text: `Needs you: ${checkList(failed)} of part ${c.part.ord} ${why} See why.${fileLockHint(failed, platform, "Continue")}`,
        });
      }
      if (tries >= fixTries) {
        send(c, { type: "CHECKS_RED" });
        block(c, {
          kind: "red",
          cause: "checks",
          step: k.step,
          text: `Needs you: the checks of part ${c.part.ord} stay red after ${fixTries} ${fixTries === 1 ? "try" : "tries"}.${fileLockHint(failed, platform, "Continue")}`,
        });
      }
      send(c, { type: "CHECKS_RED" }, { triesLeft: true });
      const r = await claude(c, "fix", item, {
        allow,
        step,
        failure: checkFailure(k, base, skipCheck(c.db, c.id, c.part.id)),
        purpose,
        tries: { n: tries + 1, of: fixTries },
      });
      // task-builder-v2.md section 6.3: an env cause with a quote that the output holds stops the tries. An env report changes no file.
      const cause = r.result.checkCause;
      const found = cause !== null && quoteFound(cause.quote, failed);
      const lock = fileLockHint(failed, platform, "Run the checks again");
      if (cause?.cause === "env") {
        if (found)
          block(c, {
            kind: "red",
            cause: "check_env",
            step: r.step,
            text: `Needs you: Claude says that the checks of part ${c.part.ord} fail outside the code: "${oneLine(cause.quote)}". Fix the computer or the command, then run the checks again.${lock}`,
          });
        const goesOn = !r.unchanged && tries + 1 < fixTries;
        patchStep(c.db, r.step, { notes: [...stepDetailOf(c.db, r.step).notes, goesOn ? QUOTE_LOST : QUOTE_LOST_END] });
      }
      if (r.unchanged) {
        send(c, { type: "RUN_DONE" }, { unchanged: true });
        // Each failure is the failure of the part base, so no code change of this part fixes it.
        const says = found && cause ? ` Claude says: "${oneLine(cause.quote)}".` : "";
        block(
          c,
          allOld
            ? {
                kind: "red",
                cause: "check_env",
                step: r.step,
                text: `Needs you: the checks of part ${c.part.ord} also fail on the part base, and Claude changed no file.${says} Fix the computer or the command, then run the checks again.${lock}`,
              }
            : {
                kind: "question",
                cause: "no_change",
                step: r.step,
                text: `Needs you: the fix run of part ${c.part.ord} changed no file. See why.`,
              },
        );
      }
      send(c, { type: "RUN_DONE" });
      k = await checks(c, item);
    }
    return { ...k, rerun: marks.length > 0 };
  }

  const roundGate = (c: Ctx, round: Round): Gate => ({
    check: "checks",
    commit: round,
    subject: {
      build: `${c.label}: ${oneLine(c.title)}`,
      checks: `${c.label}: Fix the checks of part ${c.part.ord}`,
      critic: `${c.label}: Fix the critic points of part ${c.part.ord}`,
      review: `${c.label}: Fix the review points of part ${c.part.ord}`,
    }[round],
    step: (a) => partStepFile(c.plan, c.plan.parts, "checks", a),
  });

  // part-session.md section 2.6 items 5 and 6: the gate, then one commit. The gate stays green at the new HEAD, so GO goes on to the
  // review. ps4-plan.md section 1 gap 16 (AC-B347): a green gate at an unchanged HEAD runs no command. The phase is checking at the start
  // and idle at the end. Returns the commit row, or null when nothing committed. spec.md AC-PRG51: when a commit of someone else came after
  // the start of the checks, the gate row holds no head and the checks run again, once. A second such commit waits for the user, because a
  // check command that commits would never end.
  async function checkGate(c: Ctx, g: Gate): Promise<number | null> {
    if (await gateDone(c)) {
      send(c, { type: "CHECKS_GREEN" });
      return null;
    }
    const allow = allFiles(c);
    let step: number | null = null;
    for (let again = false; ; again = true) {
      const back = await pointerBack(c.db, c.part.id, c.trees);
      if (back) blockBack(c, back);
      const k = await greenOrFix(c, g.check, allow, g.step);
      const r = await commit(c, g.commit, g.subject, allow);
      step ??= r.step;
      const late = editTrees(c.trees).filter((t) => r.tips.get(t.row.id) !== k.heads.get(t.row.id));
      patchStep(c.db, k.step, late.length ? { head: null, rerun: k.rerun } : { head: partHeadOf(c.db, c.part.id) ?? (await headOf(c.wt)) });
      if (!late.length) break;
      if (again)
        block(c, {
          kind: "error",
          cause: "app",
          step: k.step,
          text: `Needs you: the commits of ${late.map((t) => repoLabel(t.row)).join(" and ")} changed during the checks, two times. The checks did not see the newest commit. Make sure that no check command commits, then click Continue.`,
        });
    }
    send(c, { type: "CHECKS_GREEN" });
    return step;
  }

  // spec-pr-path.md section 4.5: the gate of a plan edit of the spec part, in place of checkGate. No command runs. Each plan file of the
  // task level must parse as PUT /docs parses it, and the parts and the Outside Claude list must stay (Q5). Else the edit goes to the
  // patch of row, the run, and the part waits. Then one commit, and docs_json follows it. The phase is checking at the start and idle at
  // the end. Returns the commit row, or null when nothing committed.
  async function planGate(c: Ctx, row: number, item: string, subject: string): Promise<number | null> {
    const docs = docsOf(taskRow(c.db, c.id) as TaskRow) as Docs;
    const texts: Partial<Record<TaskDoc, string>> = {};
    let problem: string | null = null;
    for (const n of levelDocs(docsLevel(docs)))
      if (n !== "card") {
        const p = onDisk(c.wt, specPath(c.specDir, n));
        if (existsSync(p)) texts[n] = readFileSync(p, "utf8");
        else if (docs[n] !== undefined) problem ??= `Needs you: the plan edit deletes ${n}.md. A spec PR keeps every plan file.`;
      }
    const next = problem ? null : editDocs(docs, texts);
    if (next && "error" in next) problem = `Needs you: the plan edit breaks the plan. ${next.error}`;
    else if (next) {
      const doc = tickDoc(docsLevel(docs));
      if (moved(docs, doc, next[doc] ?? "")) problem = PLAN_PARTS;
    }
    if (problem) {
      await undo(c.trees, c.db, c.id, row);
      block(c, { kind: "denied_path", cause: "commit", step: row, text: problem });
    }
    const { step } = await commit(c, item, subject, allFiles(c));
    await syncPlan(c);
    send(c, { type: "CHECKS_GREEN" });
    return step;
  }

  // spec-pr-path.md section 4.5 and section 8 item 7: docs_json takes the plan files as HEAD of the spec part holds them. HEAD is the only
  // source, so a lost sync after an earlier commit comes back with the next one. Commits that others push to the spec branch are not in
  // HEAD, and the push of the part refuses them (push.ts staleText), until "Get their commits" merges them. merged: an update merged the
  // target or those commits into HEAD. A merge that changes the parts or the Outside Claude list (Q5) leaves docs_json as it is, because
  // the code parts follow the stored parts. Then it returns false.
  // rev: SP-5 reads the fetched target head after a merge of the spec PR.
  async function syncPlan(c: Pick<Ctx, "db" | "id" | "wt" | "specDir" | "docs">, merged = false, rev = "HEAD"): Promise<boolean> {
    const docs = docsOf(taskRow(c.db, c.id) as TaskRow) as Docs;
    const texts: Partial<Record<TaskDoc, string>> = {};
    for (const n of levelDocs(docsLevel(docs))) {
      if (n === "card") continue;
      const head = await wtGit(c.wt, ["show", `${rev}:${specPath(c.specDir, n)}`]).catch(() => null);
      const text = head?.replaceAll("\r\n", "\n");
      if (text !== undefined && text !== docs[n]) texts[n] = text;
    }
    const doc = tickDoc(docsLevel(docs));
    const next = texts[doc];
    if (merged && next !== undefined && moved(docs, doc, next)) return false;
    if (Object.keys(texts).length && syncDocs(c.db, c.id, texts, now())) c.docs = docsOf(taskRow(c.db, c.id) as TaskRow) as Docs;
    return true;
  }

  // spec-pr-path.md SP-4: the reason of a built spec part whose HEAD holds other parts or another Outside Claude list than docs_json. A
  // Stop clears the reason, so the build driver checks again at its start. Only an update brings such a HEAD, because planGate refuses
  // every plan edit that changes the parts. null: no such spec part, or no worktree. The pre-flight and the build then report a git fault.
  // SP-5 (user answer 2026-12-12): after a merge of the spec PR, code part 1 branches from the target (startPart). So before that start,
  // docs_json takes the plan files of the fetched target head, or the spec part waits when they hold other parts. A failed fetch skips
  // this, and startPart then reports it.
  async function planMoved(db: Database, t: TaskRow): Promise<TaskBlocked | null> {
    const all = parts(db, t.id);
    const part = all.find((p) => p.kind === "spec" && (BUILT_PARTS.has(p.state) || p.state === "merged"));
    const docs = docsOf(t);
    const base = part && baseOf(t, part);
    if (!part || !docs || !base) return null;
    if (part.state === "merged" && !all.some((p) => p.after_part === part.id && p.state === "planned")) return null;
    const wt = await openWorktree({
      dataDir,
      db,
      project: t.project,
      repo: t.repo,
      task: t.id,
      ord: part.ord,
      branch: part.branch,
      base,
    }).catch(() => null);
    if (!wt) return null;
    const specDir = part.spec_dir ?? t.spec_dir;
    const text = (part.state === "merged" ? planMergedText : planMovedText)(t.target_branch, t.key);
    const blocked: TaskBlocked = { kind: "error", cause: "plan_parts", step: null, part: part.id, text };
    if (part.state === "merged") {
      const main = taskRepos(db, t).find((r) => r.role === "main") as TaskRepoRow;
      const at = { row: main, project: t.project, repo: t.repo, base: t.target_branch } as UpdateRepo;
      const rev = await review
        .taskRemote(t.project, t.repo)
        .then((remote) => fetchBase(dataDir, t.id, at, remote))
        .catch(() => null);
      if (!rev) return null;
      return (await syncPlan({ db, id: t.id, wt, specDir, docs }, true, rev)) ? null : blocked;
    }
    const doc = tickDoc(docsLevel(docs));
    const head = await wtGit(wt, ["show", `HEAD:${specPath(specDir, doc)}`]).catch(() => null);
    if (head === null || !moved(docs, doc, head.replaceAll("\r\n", "\n"))) return null;
    return blocked;
  }

  // The sentence of a copy goes to the Log and to the Task view.
  const sayOn = (db: Database, step: number) => (n: string) => {
    const d = stepDetailOf(db, step);
    patchStep(db, step, { notes: [...d.notes, n], aside: [...d.aside, n] });
  };

  // Saves the uncommitted changes as a patch, then returns the worktree to its last commit (spec.md section 6.7, Continue). Several
  // repositories: a patch per changed worktree, then the reset deepest first (section 6.16.6). The row of step names the first saved
  // patch, or PATCH_LOST: it marks the reset for the Continue rule (workOf). A second reset with the same step never replaces a patch, and
  // it keeps a mark that names a saved patch, because continue.md reads the work of the step from it. fix-setup-checks.md section 4.2: the
  // patch leaves out the app files (appFileSet), so no later step gets those paths back as work. When only those paths changed, the reset
  // still runs, because an update and a plan change need the last commit, but the step gets no mark. A patch that fails throws, and
  // nothing changes (spec.md section 6.8, Copy). PATCH_LOST then marks only a reset with no file to save, such as a link. update: the step
  // of the update that starts. It gets the notes, and the patch also holds each app file that can hold an edit of the user.
  async function undo(trees: RepoTree[], db: Database, id: number, step: number, update: number | null = null): Promise<string | null> {
    const main = trees[0]?.wt as Worktree;
    const say = sayOn(db, update ?? step);
    let links = false;
    for (const t of trees) {
      if (!t.wt) continue;
      await showEdits(t.wt);
      links = (await dropLinks(t.wt, say)) || links;
    }
    if (!links && !(await dirty(trees)).length && trees.every((t) => t.wt || !noneDirty(trees, t))) return null;
    const part = (db.query(Q.stepPart).get({ id: step }) as { part: number | null } | null)?.part ?? null;
    const file = patchFile(dataDir, db, id, step);
    const made = part === null ? new Set<string>() : appFileSet(db, part, main);
    const a = update !== null && part !== null ? await saveForUpdate(db, part, trees, file) : null;
    const { patch: saved, moved, work } = a ?? (await saveWork(trees, file, made));
    if (work && !saved) log(`Task ${id}: the reset of step ${step} saved no patch.`);
    if (a && update !== null)
      patchStep(db, update, {
        notes: [...stepDetailOf(db, update).notes, ...a.aside],
        aside: [...stepDetailOf(db, update).aside, ...a.aside],
      });
    for (const n of moved) sayOn(db, step)(n);
    const refs = await keepLocked(trees, await headOf(main));
    if (refs.length) patchStep(db, step, { notes: [...stepDetailOf(db, step).notes, ...refs] });
    if (trees.length === 1) await resetWorktree(main, await headOf(main), [], say);
    else await resetTrees(trees, await headOf(main), undefined, say);
    if (!work) return null;
    const had = stepDetailOf(db, step).patch;
    if (had === null || had === PATCH_LOST) patchStep(db, step, { patch: saved ? basename(saved) : PATCH_LOST });
    closeComments(db, step);
    return saved && basename(saved);
  }

  // The own review run (kind review, task set, pr NULL) on a snapshot of the part head. sub: a changed submodule instead of the main
  // repository; its run reads that repository's base..head (spec.md section 6.16.5, Snapshots). critic: the critic run of
  // part-session.md section 2.7. A failed or cut critic gives a note and no point. step null: the main repository has no change, so no
  // run started.
  async function reviewRun(c: Ctx, sub?: ChangedSub, critic = false): Promise<{ step: number | null; points: Point[] }> {
    const item = critic ? "critic" : "review";
    let waiting: number | null = null;
    for (;;) {
      guard(c);
      // spec.md section 6.17: the task text and the included files as they are at this step.
      const task = taskFilesOf(c.db, dataDir, c.t, filesFor(c));
      const issue = task.files.map((f) => f.text).join("\n\n");
      const head = sub ? sub.head : await headOf(c.wt);
      const prefix = `task:${c.id}:part:${c.part.id}:${item}:${sub ? `${sub.tree.row.id}:` : ""}${head}:`;
      // spec.md section 6.7, own review: a review of this repository at this head that ended ok gives its points again.
      const done = critic
        ? null
        : (c.db.query(Q.reviewAt).get({ part: c.part.id, key: `${prefix}%` }) as { id: number; run: number } | null);
      if (done) return { step: done.id, points: pointsOf(c, done.run) };
      const given = critic ? null : reviewGivenUp(c.db, c.part.id, prefix);
      if (given !== null) return { step: given, points: [] };
      if (!sub && !critic && !(await mainChanged(c))) return { step: null, points: [] };
      const attempt = nextAttempt(c, "review", item);
      // pushback.md section 6.23.6 (AC-B111): the accepted push-backs of the part, so the own review does not raise them again.
      const history = critic
        ? null
        : pushbackHistory(
            (c.db.query(Q.accepted).all({ part: c.part.id }) as { id: number; payload_json: string }[]).map((x) => ({
              id: x.id,
              payload: JSON.parse(x.payload_json) as FindingPayload,
            })),
          );
      const src = sub
        ? sourceOf(
            c.trees.map((x) => x.row),
            sub.tree.row,
          )
        : null;
      const plans = planFiles(c).map((f) => `## ${f.name.slice("spec/".length)}\n\n${f.text}`);
      // verdict-talk.md section 3: without the changes, the review reports a fix that the user chose as a break of the plan.
      const changes = changesText(userChanges(c.db, c.id));
      if (changes) plans.unshift(changes);
      // add-repo.md section 5.5: without the lines, the review reports the change of an added repository as outside the plan.
      const asks = repoAskLines(c.db, c.t, c.part.branch);
      if (asks.length) plans.unshift(`## Repositories\n\n${asks.map((l) => `- ${l}`).join("\n")}`);
      const goals = c.plan.parts.map((x) => `- Part ${x.n}: ${oneLine(x.title)}. ${oneLine(x.goal)}`);
      type Ended = {
        step: number;
        run: number;
        ok: boolean;
        cancelled: boolean;
        text: string | null;
        usage: boolean;
        resetsAt: number | null;
      };
      let ended: Ended | null = null;
      let step = 0;
      const start: TaskReviewStart = {
        task: c.id,
        kind: "review",
        key: `${prefix}${attempt}`,
        // spec.md section 6.19.2: the critic keeps its fixed prompt, and it gets the always-use skills of the task profile.
        profile: critic ? { ...CRITIC_PROFILE, skills: c.profile.alwaysSkills, alwaysSkills: c.profile.alwaysSkills } : c.profile,
        ...(critic && { critic: true as const }),
        project: src?.project ?? c.t.project,
        repo: src?.repo ?? c.t.repo,
        base: sub ? sub.base : c.base,
        head,
        taskKey: c.key,
        files: [
          { name: "task.md", text: `${issue || "(no task text)"}\n\n# The plan of the task\n\n${plans.join("\n\n")}\n` },
          {
            name: "pr.md",
            text: `# ${c.label}: ${oneLine(c.title)}\n\nThis change has no pull request yet. The app builds it for task ${c.key} on the branch ${c.part.branch}.${sub ? ` This review covers the ${sub.tree.row.role === "added" ? "repository" : "submodule"} at ${oneLine(sub.tree.full)} only.` : ""}\n\n## Goal\n\n${goals.join("\n")}\n`,
          },
          ...(history ? [history] : []),
        ],
        attachments: task.attachments,
        started: (d, run) => {
          step = runningStep(d, { task: c.id, part: c.part.id, kind: "review", run, item, attempt }, waiting, now());
        },
        finish: (d, run, e: Ending) => {
          const ok = e.status === "completed" || e.status === "incomplete";
          const ids = (d.query(Q.points).all({ run: run.id }) as { id: number }[]).map((x) => x.id);
          endStep(
            d,
            step,
            ok ? "ok" : e.status === "cancelled" ? "cancelled" : "failed",
            { findings: ids, notes: ok ? [] : [e.text ?? "The review failed."] },
            now(),
          );
          ended = {
            step,
            run: run.id,
            ok,
            cancelled: e.status === "cancelled",
            text: e.text ?? null,
            usage: e.kind === "usage_limit",
            resetsAt: e.outcome?.resetsAt ?? null,
          };
          return undefined;
        },
      };
      // headOf() awaited: a Stop can come before the run starts.
      guard(c);
      const s = review.taskRun(c.db, start, beside(c));
      if (s.status === 409) {
        waiting = await waitSlot(c, { kind: "review", item, attempt }, s.conflict, waiting);
        continue;
      }
      changed(c.id);
      await s.done;
      changed(c.id);
      const r = ended as Ended | null;
      // part-session.md section 9.3.4 (Q-SM1): a failed review of the build, of a follow-up, or of an update gives the reason error/run.
      // ps4-plan.md section 1 item 20: a review that hit the usage limit gives usage. The phase critic has no WAIT edge.
      if (!r || r.cancelled) throw new Halt();
      if (!r.ok && critic) {
        patchStep(c.db, r.step, { notes: [...stepDetailOf(c.db, r.step).notes, CRITIC_FAILED] });
        return { step: r.step, points: [] };
      }
      if (!r.ok && r.usage) block(c, usageReason(c, r.step, r.resetsAt));
      if (!r.ok) {
        const why = oneLine(r.text ?? "The review failed.");
        const name = `${start.project}/${start.repo}`;
        const last = reviewGivenUp(c.db, c.part.id, prefix) !== null;
        if (last) patchStep(c.db, r.step, { notes: [...stepDetailOf(c.db, r.step).notes, `${name} has no complete own review.`] });
        block(c, {
          kind: "error",
          cause: "run",
          step: r.step,
          text: last
            ? `Needs you: the own review of part ${c.part.ord} failed again at the same commit. ${why} Continue goes on without a complete own review of ${name}.`
            : `Needs you: the own review of part ${c.part.ord} failed. ${why}`,
        });
      }
      return { step: r.step, points: pointsOf(c, r.run) };
    }
  }

  const pointsOf = (c: Ctx, run: number): Point[] =>
    (c.db.query(Q.livePoints).all({ run }) as { id: number; payload_json: string }[]).map((x) => ({
      id: x.id,
      payload: JSON.parse(x.payload_json) as FindingPayload,
    }));

  // part-session.md sections 2.8 and 9.3.3: one round of the own review. Confirmed blocker and major points start a judging run, the
  // gate, and a commit, at most REVIEW_FIX_TRIES rounds (AC-B12). The other points stay listed in the review run. The phase is reviewing
  // at the start and idle at the end. Returns true after a judging round.
  async function reviewRound(c: Ctx): Promise<boolean> {
    const rv = await reviewRun(c);
    const must = mustFix(rv.points);
    let { step: from } = rv;
    // spec.md section 6.16.5: the own review runs once per changed repository. A submodule point names its path from the main root.
    for (const s of await changedSubs(c)) {
      const sr = await reviewRun(c, s);
      from ??= sr.step;
      for (const x of mustFix(sr.points)) must.push({ ...x, payload: { ...x.payload, path: `${s.tree.full}/${x.payload.path}` } });
    }
    if (!must.length) {
      send(c, { type: "CLEAN" });
      return false;
    }
    const left = c.rounds < REVIEW_FIX_TRIES;
    send(c, { type: "POINTS" }, { roundsLeft: left });
    if (!left) {
      const n = must.length;
      block(c, {
        kind: "blocker",
        step: from,
        text: `Needs you: Claude's review of part ${c.part.ord} still finds ${n} ${n === 1 ? "point" : "points"} to fix after ${REVIEW_FIX_TRIES} fixes.`,
      });
    }
    c.rounds++;
    const step = (a: number) => partStepFile(c.plan, c.plan.parts, "review", a);
    const r = await claude(c, "fix", "review", {
      allow: allFiles(c),
      step,
      failure: reviewFailure(must),
      purpose: "review",
      points: true,
      tries: { n: c.rounds, of: REVIEW_FIX_TRIES },
    });
    const back = judgePoints(c, r, must);
    send(c, { type: "RUN_DONE" });
    await checkGate(c, roundGate(c, "review"));
    askPushbacks(c, r.step, back, must);
    return true;
  }

  // part-session.md section 2.7 (AC-B359, AC-B360): the critic once after the first build commit. A failed or cut critic gave a note
  // and no point. Kept points start one judging run, then the gate and one commit. A push-back gives a Log line only. The phase is critic
  // at the start and idle at the end.
  async function criticRun(c: Ctx) {
    const { points } = await reviewRun(c, undefined, true);
    if (!points.length) {
      send(c, { type: "CLEAN" });
      return;
    }
    send(c, { type: "POINTS" });
    const step = (a: number) => partStepFile(c.plan, c.plan.parts, "review", a);
    const failure = reviewFailure(points, CRITIC_HEAD);
    const r = await claude(c, "fix", "critic", { allow: allFiles(c), step, failure, purpose: "critic", points: true });
    const back = judgePoints(c, r, points);
    if (back.length)
      patchStep(c.db, r.step, {
        notes: [
          ...stepDetailOf(c.db, r.step).notes,
          ...back.map((b) => `Claude pushes back on critic point ${b.id}: ${oneLine(b.reason)} Proof: ${oneLine(b.cite) || "none"}.`),
        ],
      });
    send(c, { type: "RUN_DONE" });
    await checkGate(c, roundGate(c, "critic"));
  }

  // pushback.md section 6.23.4 item 4: the path before ":" or "#" of a cite is a file of the part worktree, a plan file, or answers.md.
  // A cite is model output, so a path outside the worktree never counts. The run works in the part folder, so a cite can start with
  // repo/ (implement.ts). A repository can also hold its own repo/ folder, so the path as written counts too. root: the folder of the
  // repository of the comment, as in RepoTree.full. An added repository is at repos/ of the part folder, beside repo/.
  function citeFound(c: Ctx, cite: string, root = ""): boolean {
    const path = (cite.trim().split(/[:#]/)[0] ?? "").replace(/^\.\//, "");
    if (path === "answers.md" || levelDocs(docsLevel(c.docs)).some((n) => path === `spec/${n}.md`)) return true;
    return citePaths(c, path, root).length > 0;
  }
  // The files on disk that the path of a cite can name.
  function citePaths(c: Ctx, path: string, root: string): string[] {
    if (path === "" || isAbsolute(path) || path.split(/[\\/]/).includes("..")) return [];
    const short = path.replace(/^repo[\\/]/, "");
    return [path, short, ...(root ? [`${root}/${path}`] : []), ...(root.startsWith("../") ? [`../${path}`] : [])]
      .filter((p) => p !== "")
      .map((p) => onDisk(c.wt, p))
      .filter((f) => existsSync(f));
  }

  type Pushback = { id: number; why: FindingPushback["why"]; reason: string; cite: string; citeFound: boolean };
  // pushback.md section 6.23.4 items 1 and 4 (AC-B361): the verdicts of a judging run on the points of its failure.md. An unknown ID
  // drops with a note. A missing entry gives "No verdict for point N" and counts as fixed. forced: the user chose "Fix it anyway" for
  // each point, so a push-back drops with a note (section 6.23.6). Each other push-back gets payload.pushback. Returns them.
  function judgePoints(c: Ctx, r: { step: number; result: ImplementResult }, points: Point[], forced = false): Pushback[] {
    const ids = new Set(points.map((p) => p.id));
    const seen = new Set<number>();
    const notes: string[] = [];
    const back: Pushback[] = [];
    for (const v of r.result.points) {
      if (!ids.has(v.id)) {
        notes.push(`Claude gave a verdict on point ${v.id}, which failure.md does not hold. The app dropped it.`);
        continue;
      }
      if (seen.has(v.id)) {
        notes.push(`Claude gave more than one verdict on point ${v.id}. The app used the first one.`);
        continue;
      }
      seen.add(v.id);
      if (v.verdict !== "pushback") continue;
      if (forced) {
        notes.push(`The user decided to fix point ${v.id}.`);
        continue;
      }
      back.push({ id: v.id, why: v.why, reason: v.reason, cite: v.cite, citeFound: citeFound(c, v.cite) });
    }
    for (const id of ids) if (!seen.has(id)) notes.push(`No verdict for point ${id}.`);
    const kept: Pushback[] = [];
    c.db.transaction(() => {
      if (notes.length) patchStep(c.db, r.step, { notes: [...stepDetailOf(c.db, r.step).notes, ...notes] });
      for (const { id, ...b } of back) {
        const row = c.db.query(Q.item).get({ id }) as { payload_json: string } | null;
        if (!row) continue;
        const payload: FindingPayload = { ...JSON.parse(row.payload_json), pushback: { step: r.step, ...b, fixedBy: null } };
        c.db.query(Q.setPayload).run({ id, payload: JSON.stringify(payload) });
        kept.push({ id, ...b });
      }
    })();
    return kept;
  }

  // pushback.md section 6.23.4 item 3 (AC-B361): after the gate, one question per push-back with point set and no recommended answer,
  // then the reason question/claude at idle. step: the judging row. Its part halts as claude() does when its row cannot keep the reason.
  function askPushbacks(c: Ctx, step: number, back: Pushback[], points: Point[]) {
    if (!back.length) return;
    if (onHold(c.db, c.part.id)) throw new Halt();
    if (held(c) && !keeps(c, step)) halt(c, step);
    c.db.transaction(() => {
      const round = (c.db.query(Q.round).get({ task: c.id }) as { n: number }).n;
      for (const [ord, b] of back.entries()) {
        const f = (points.find((x) => x.id === b.id) as Point).payload;
        c.db.query(Q.pushback).run({
          task: c.id,
          round,
          ord,
          text: `Review point ${b.id} (${f.severity}, ${oneLine(f.path)}:${f.line}): ${oneLine(f.title || f.body).slice(0, 200)}`,
          why: `Claude: ${oneLine(b.reason)} Proof: ${oneLine(b.cite) || "none"}`,
          options: JSON.stringify(PUSHBACK_OPTIONS),
          step,
          point: b.id,
          now: now(),
        });
      }
    })();
    block(c, { kind: "question", cause: "claude", step, text: pushbackText(back.length, c.part.ord) });
  }

  // The own review after an update with a resolve run (part-session.md section 9.3.3, Q57): GO with the guard review, round by round,
  // while the review is due. GO picks no other phase here, so the update adds no setup or baseline step.
  async function ownReview(c: Ctx) {
    while (await reviewDue(c)) {
      send(c, { type: "GO" }, { review: true });
      // A stored review at an unchanged head writes no row, so CLEAN ends the rounds.
      if (!(await reviewRound(c))) return;
    }
  }

  // ---------- The driver ----------

  // The branch of a part from its planned name (spec.md section 6.16.4). A name that exists on the server: Continue builds on its remote
  // head and leases the first push on it. New takes the first free suffix. from: the start commit in the main repository. label: its
  // branch, for the error text. tips: the fetched base heads of the added repositories. The part starts there, and the shared rows stay.
  async function branchOf(
    db: Database,
    t: TaskRow,
    name: string,
    existing: "continue" | "new" | undefined,
    from: string,
    label: string,
    tips: ReadonlyMap<number, string> = new Map(),
  ) {
    const id = t.id;
    const remote = await review.taskRemote(t.project, t.repo);
    const cache = cachePath(longPath(dataDir), { project: t.project, repo: t.repo, id });
    let branch = name;
    let lease: string | null = null;
    let base = from;
    // spec.md section 6.16.4 with several repositories: Continue takes the remote branch where it exists; New takes the first suffix that
    // is free in every repository with access edit. A submodule starts at its gitlink in the base commit of the part, an added repository
    // at its base commit.
    const rows = taskRepos(db, t);
    const deps = { dataDir, remote: review.taskRemote };
    let pins: ReadonlyMap<number, string> = new Map();
    const startOf = (r: TaskRepoRow) => tips.get(r.id) ?? pins.get(r.id) ?? r.pinned ?? r.base_commit;
    const subs = editRows(rows).filter((r) => r.role !== "main" && startOf(r));
    const subRemotes = await Promise.all(subs.map((r) => review.taskRemote(r.project as string, r.repo as string)));
    const subHeads = await Promise.all(subRemotes.map((r) => remoteBranches(dataDir, r, name)));
    const subLeases: { row: TaskRepoRow; lease: string; base: string; pinned: string | null }[] = [];
    const mainHeads = await remoteBranches(dataDir, remote, name);
    const own = { dataDir, db, task: id };
    const onBranch = (mainHeads.has(name) || subHeads.some((h) => h.has(name))) && existing !== "new";
    if (onBranch) {
      if (mainHeads.has(name)) {
        lease = await takeRemoteBranch(own, cache, remote, name);
        const mb = await mergeBase(dataDir, cache, from, lease);
        if (!mb) throw new Error(`${name} on the server shares no commit with ${label}. Start a new branch.`);
        base = mb;
      }
      pins = await pinsAt(deps, t, rows, base);
      for (const [k, row] of subs.entries()) {
        if (!subHeads[k]?.has(name)) continue;
        const subCache = cachePath(longPath(dataDir), { project: row.project as string, repo: row.repo as string, id });
        const l = await takeRemoteBranch(own, subCache, subRemotes[k] as BranchRemote, name);
        const mb = await mergeBase(dataDir, subCache, startOf(row) as string, l);
        if (!mb) throw new Error(`${name} in ${row.project}/${row.repo} shares no commit with its start commit. Start a new branch.`);
        subLeases.push({ row, lease: l, base: mb, pinned: pins.get(row.id) ?? row.pinned });
      }
    } else if (!subs.length) branch = await freeBranch(dataDir, cache, remote, name);
    else {
      const taken = await takenBranches(dataDir, cache, remote, name);
      for (const [k, row] of subs.entries()) {
        const subCache = cachePath(longPath(dataDir), { project: row.project as string, repo: row.repo as string, id });
        for (const b of await takenBranches(dataDir, subCache, subRemotes[k] as BranchRemote, name)) taken.add(b);
      }
      branch = firstFree(name, taken);
    }
    // add-repo.md WAR-5, Start commits: `git add -u` in the main repository takes the commit of each submodule worktree. So a submodule
    // without a branch of its own starts at the gitlink of the commit that the main worktree opens.
    const heads = new Map(subLeases.map((x) => [x.row.id, x.lease]));
    const starts = new Map<number, { pinned: string | null; base: string }>();
    pins = await pinsAt(deps, t, rows, lease ?? base, heads);
    for (const [r, pin] of pins) starts.set(r, { pinned: pin, base: pin });
    for (const x of subLeases) starts.set(x.row.id, { pinned: x.pinned, base: x.base });
    if (onBranch) {
      if (lease === null) await takeLocalBranch(own, cache, name, base);
      for (const row of subs.filter((r) => !heads.has(r.id))) {
        const subCache = cachePath(longPath(dataDir), { project: row.project as string, repo: row.repo as string, id });
        await takeLocalBranch(own, subCache, name, tips.get(row.id) ?? starts.get(row.id)?.base ?? (startOf(row) as string));
      }
    }
    const moved = rows.flatMap((row) => {
      const to = starts.get(row.id);
      return to && !tips.has(row.id) && (to.pinned !== row.pinned || to.base !== row.base_commit) ? [{ row, ...to }] : [];
    });
    const added = [...tips].map(([repo, tip]) => ({ repo, commit: starts.get(repo)?.base ?? tip }));
    return { branch, lease, base, subLeases, rows, moved, added };
  }

  // The new start commits of the task_repo rows, and the lease of each repository that continues a remote branch (spec.md section 6.16.4).
  // The start commits of the added repositories are of this part only (add-repo.md WAR-6). In the transaction of the part start.
  function saveStarts(db: Database, part: number, b: Awaited<ReturnType<typeof branchOf>>) {
    for (const x of b.moved) db.query(Q.repoPin).run({ id: x.row.id, pinned: x.pinned, base: x.base });
    for (const x of b.added) savePartStart(db, part, x.repo, x.commit);
    db.query(Q.startMarks).run({ part });
    for (const x of b.subLeases) {
      db.query(Q.subLease).run({ part, repo: x.row.id, branch: b.branch, base: x.row.base_branch ?? "", commit: x.base, lease: x.lease });
    }
  }

  // A small or medium task gets one part (spec.md section 6.16.4; self-approved-plans.md section 6).
  async function ensureParts(db: Database, id: number) {
    const t = taskRow(db, id);
    if (t?.state !== "implementing" || parts(db, id).length) return;
    if (t.size !== "small" && t.size !== "medium")
      throw new Error(`The app builds a ${t.size ?? "task without a size"} task only after its spec PR.`);
    if (!t.base_commit) throw new Error("The task has no approved plan.");
    const s = taskSettingsOf(t);
    const prefix = s.branchPrefix ?? (branchPrefixesOf(settings.config())[0] as string);
    const name = branchName(prefix, t.key, { kind: "small", title: t.title });
    const b = await branchOf(db, t, name, s.existing, t.base_commit, t.target_branch);
    db.transaction(() => {
      const cur = taskRow(db, id);
      if (cur?.state !== "implementing" || parts(db, id).length) return;
      const at = now();
      // The line budget and the own review count the whole PR diff from here (spec.md section 6.16.4).
      db.query(Q.setBase).run({ id, base: b.base });
      const row = db.query(Q.insertPart).get({
        task: id,
        ord: 1,
        kind: "single",
        title: cur.title,
        branch: b.branch,
        base: cur.target_branch,
        pushed: b.lease,
        state: String(initialTransition(partMachine)[0].value),
        now: at,
      }) as { id: number };
      saveStarts(db, row.id, b);
      const r = advancePart(db, { task: id, version: cur.version, part: row.id }, { type: "START" }, {}, at);
      if (r.status !== 200) throw new Error(r.error);
    })();
    changed(id);
  }

  // spec.md section 6.20.6, Start of a part: the part that the scheduler picks. A part on top of another part branches from the pushed
  // head of the lower part, or from the fetched head of a tracked lower branch. Else it branches from the fetched head of the task base.
  // In each added repository it branches from the fetched head of the base branch there (add-repo.md WAR-6). A failed fetch starts nothing.
  // Its branch continues the found branch of its key that the plan approval took (Continue), else it takes the first free suffix.
  // Returns the part in state implementing, or null when no part starts.
  async function startPart(db: Database, id: number): Promise<PartRow | null> {
    const t = taskRow(db, id);
    if (t?.state !== "implementing" || t.blocked_json !== null) return null;
    const all = parts(db, id);
    const pick = scheduleOf(db, t, all)?.starts[0];
    const part = pick ? all.find((p) => p.id === pick.id) : undefined;
    if (!pick || !part) return null;
    const lower = pick.on === null ? null : (all.find((p) => p.id === pick.on) ?? null);
    const names = partNames(t.key, all);
    const name = (p: PartRow) => names.get(p.id)?.text ?? t.key;
    const baseBranch = lower ? lower.branch : t.target_branch;
    // The start commit in a repository, or null after a reason of the task. The pre-flight names a lost access and a base branch that is
    // gone, with their ways out. It does not read the branch of the lower part.
    const fetchStart = async (at: UpdateRepo): Promise<string | null> => {
      try {
        return await fetchBase(dataDir, id, at, await review.taskRemote(at.project, at.repo));
      } catch (e) {
        const gone = e instanceof BranchGone && lower?.branch === at.base;
        const text = `Needs you: ${at.base} no longer exists in ${repoName(at)}, and ${name(part)} builds on it. Create ${at.base} on the server again, then click "Try again".`;
        const pf: TaskBlocked | null = gone
          ? { kind: "preflight", step: null, text }
          : await preflight(db, preflightDeps, t, part.branch, null);
        if (!pf) throw new Error(`Cannot fetch ${repoName(at)}. ${(e as Error).message}`);
        reason(db, id, pf);
        return null;
      }
    };
    const main = taskRepos(db, t).find((r) => r.role === "main") as TaskRepoRow;
    const from =
      lower?.adopted === 0 && lower.pushed
        ? lower.pushed
        : await fetchStart({ row: main, project: t.project, repo: t.repo, base: baseBranch } as UpdateRepo);
    if (from === null) return null;
    const found = db.query(Q.found).get({ task: id, key: keysOf(part)[0] ?? t.key }) as { found_json: string } | null;
    const picked = !!found && foundOf(found.found_json).some((f) => f.kind === "branch" && f.error === null && f.name === part.branch);
    const tips = new Map<number, string>();
    for (const row of editRows(taskRepos(db, t))) {
      if (row.role !== "added" || !row.base_branch) continue;
      const tip = await fetchStart({ row, project: row.project, repo: row.repo, base: row.base_branch } as UpdateRepo);
      if (tip === null) return null;
      tips.set(row.id, tip);
    }
    const b = await branchOf(db, t, part.branch, picked ? "continue" : "new", from, baseBranch, tips);
    // add-repo.md WAR-5, Start commits: a part that works on the old commits keeps them, so this part waits in the scheduler. A reason of
    // the task would stop that part too. The next call skips this part, so the calls end.
    const live = all.filter((p) => p.adopted === 0 && liveState(p.state));
    for (const { row } of live.length ? b.moved : []) {
      const users: number[] = [];
      for (const p of live)
        if (
          await usesRow(
            dataDir,
            t,
            b.rows,
            row,
            [baseOf(t, p), p.head].filter((c) => c !== null),
          )
        )
          users.push(p.id);
      if (!users.length) continue;
      const wait: PinWait = {
        repo: row.id,
        path: fullPath(b.rows, row),
        pinned: row.pinned,
        base: row.base_commit,
        parts: users,
        on: lower?.id ?? null,
        head: lower?.pushed ?? null,
      };
      db.query(Q.pinWait).run({ id: part.id, wait: JSON.stringify(wait) });
      changed(id);
      return startPart(db, id);
    }
    // spec.md section 6.16.7: the pre-flight passes before any Claude step of the part.
    const pf = await preflight(db, preflightDeps, t, b.branch, null);
    if (pf) {
      reason(db, id, pf);
      return null;
    }
    const started = db.transaction((): boolean => {
      const cur = taskRow(db, id);
      if (cur?.state !== "implementing" || cur.blocked_json !== null) return false;
      // The awaits above let other parts move: the part starts only when the scheduler still starts it.
      if (!scheduleOf(db, cur, parts(db, id))?.starts.some((s) => s.id === part.id)) return false;
      const at = now();
      const row = { id: part.id, branch: b.branch, base: baseBranch, commit: b.base, pushed: b.lease, now: at };
      if (db.query(Q.partStart).run(row).changes !== 1) return false;
      saveStarts(db, part.id, b);
      const r = advancePart(db, { task: id, version: cur.version, part: part.id }, { type: "START" }, {}, at);
      if (r.status !== 200) throw new Error(r.error);
      return true;
    })();
    changed(id);
    return started ? (buildingAll(db, id).find((p) => p.id === part.id) ?? null) : null;
  }

  // The worktrees of every repository of a part (spec.md section 6.16.5). One repository: the main worktree only.
  async function trees(db: Database, t: TaskRow, part: PartRow, wt: Worktree, look = false): Promise<RepoTree[]> {
    const rows = taskRepos(db, t);
    if (rows.length === 1) return [{ row: rows[0] as TaskRepoRow, full: "", wt }];
    return openRepoTrees({
      dataDir,
      db,
      task: t.id,
      ord: part.ord,
      branch: part.branch,
      main: wt,
      rows,
      look: look ? recordGo(db, t.id) : undefined,
    });
  }

  // look: spec.md AC-PRG54, the worktrees stay as they are (WorktreeInput.look).
  async function context(db: Database, t: TaskRow, part: PartRow, mode: DriverMode = "build", look = false): Promise<Ctx> {
    // spec.md section 6.20.6: a part of a parts plan has its own plan, base commit, and plan folder.
    const docs = partDocsOf(db, t, part);
    const base = baseOf(t, part);
    if (!docs || !base || !t.size) throw new Error("The task has no approved plan.");
    const repo = repoSettings(db, t.project, t.repo);
    const wt = await openWorktree({
      dataDir,
      db,
      project: t.project,
      repo: t.repo,
      task: t.id,
      ord: part.ord,
      branch: part.branch,
      base,
      look,
    });
    const clone = db.query(Q.clone).get({ project: t.project, repo: t.repo }) as { path: string } | null;
    const p = taskProfile(settings.profiles(), t);
    const many = partsPlan(t);
    const name = many ? partNames(t.key, parts(db, t.id)).get(part.id) : undefined;
    return {
      db,
      id: t.id,
      t,
      part,
      wt,
      trees: await trees(db, t, part, wt, look),
      base,
      key: name?.key ?? t.key,
      label: name?.commit ?? t.key,
      title: name ? part.title : t.title,
      specDir: part.spec_dir ?? t.spec_dir,
      // self-approved-plans.md section 7: each part of a parts plan ticks the card of its own slice. The level follows docs.
      docs,
      plan: docs.parsed,
      budget: budgetOf(db, t),
      keep: taskSettingsOf(t).keepOnePr === true,
      exclude: repo.excludeGlobs ?? LOCK_GLOBS,
      testGlobs: repo.testGlobs,
      who: await identity(clone?.path ?? null),
      // AC-B12: the own review runs the finder and the verify phase.
      profile: { ...p, verifier: { ...p.verifier, mode: "on" } },
      mode,
      phase: null,
      rounds: 0,
      continues: 0,
      waited: false,
      follow: null,
    };
  }

  // spec.md section 6.7: the setup commands run before the first step in a worktree, and again when the mark of the worktree does not
  // hold the hash of the current list. A reset that removed a file of the green setup drops the mark (resetWorktree), and so does a
  // reset after a setup that changed a tracked path, and "Run setup again". A failed or stopped run leaves a mark with no hash, so the
  // next build runs setup again. fix-setup-checks.md section 4.2: the mark keeps the new untracked files of each setup run while they
  // exist. A run again finds the files of the run before it in git status at its start, so only the old mark names them. Before the
  // first Claude step of the part, only a setup run can have made the other untracked paths that the run keeps, so the mark names them
  // too, but not the command-made set and the plan files. After a Claude step such a path can be Claude's work, and its records can be
  // incomplete (BASH_FILES_MAX, a cut run). So the mark leaves it out and is not complete, and the next reset that removes a path drops
  // the mark (resetWorktree).
  async function setup(c: Ctx) {
    const list = taskCommands(c.db, c.id).filter((x) => x.kind === "setup");
    const hash = setupHash(list);
    const mark = readSetupMark(c.wt);
    if (mark?.hash === hash) return;
    const old = new Set(mark?.files ?? []);
    const fresh = c.db.query(Q.claudeAfter).get({ part: c.part.id, id: 0 }) === null;
    const known = fresh ? madeSet(c.db, c.part.id, c.wt, { untracked: true }) : new Set<string>();
    const plan = `${c.specDir.replace(/\/+$/, "")}/`;
    dropSetupMark(c.wt);
    const untracked = async () => (await status(c.wt)).filter((e) => e.xy === "??").map((e) => e.path);
    const before = new Set(await untracked());
    const kept = (p: string) => !before.has(p) || old.has(p) || (fresh && !known.has(p) && !p.startsWith(plan));
    const files = async () => (await untracked()).filter(kept);
    let green = false;
    try {
      if (list.length) {
        const r = await checks(c, "setup", ["setup"]);
        // The Task view offers "Change the time limit" for a red setup step with a command that reached its time limit.
        const late = r.status === "ran" ? r.commands.find((x) => x.timedOut) : undefined;
        if (late)
          block(c, {
            kind: "red",
            cause: "setup_time",
            step: r.step,
            text: `Needs you: the setup command "${oneLine(late.name)}" of part ${c.part.ord} reached its time limit of ${limitText(late.timeoutSec ?? 0)}.`,
          });
        if (!r.green)
          block(c, {
            kind: "red",
            cause: "setup",
            step: r.step,
            text: `Needs you: the setup commands of part ${c.part.ord} failed. See why.${fileLockHint(
              redOf(r.commands),
              platform,
              "Run setup again",
            )}`,
          });
      }
      // A run again without a reset can write the same bytes, so its own made is empty. The setup rows after the restart mark still name
      // the tracked paths that a reset would restore.
      const dirtyNow = new Set(await dirty(c.trees));
      const setupMade = (c.db.query(Q.setupMade).all({ part: c.part.id }) as { made: string | null }[]).flatMap((x) =>
        x.made ? (JSON.parse(x.made) as string[]) : [],
      );
      const tracked = [...new Set(setupMade)].filter((p) => dirtyNow.has(p)).sort();
      const after = await untracked();
      writeSetupMark(c.wt, { hash, files: after.filter(kept), changed: tracked, complete: fresh || after.every(kept) });
      green = true;
      // Only the setup mark names the new files of setup.
      markMade(c, readMadeMark(c.wt).changed, await seen(c.trees));
    } finally {
      if (!green) writeSetupMark(c.wt, { hash: "", files: await files().catch(() => [...old]) });
    }
  }

  // part-session.md sections 2.3 and 2.6: the build run of the open tasks. Done true with every open task ticked goes to the gate. Else
  // the part waits with the reason unfinished. Section 9.3.3, RUN_OPEN: a run that left open tasks goes back to GO up to AUTO_CONTINUES
  // times while the part is under its cost limit. claude() returns only for a run that ended normally. The phase is building at the start
  // and idle at the end.
  async function buildRun(c: Ctx) {
    const step = (a: number) => partStepFile(c.plan, c.plan.parts, "build", a);
    const r = await claude(c, "implement", "build", { allow: allFiles(c), step, purpose: "build" });
    refreshPlan(c);
    const open = openTasks(c).length;
    // task-builder-v2.md section 5.4: a run that moved tasks to the checklist and left no open task goes to the gate.
    if (open || (!r.result.done && !r.checklist.length)) {
      const left = open > 0 && c.continues < AUTO_CONTINUES && partBudget(c.db, c.id, c.part).over === null;
      if (open) send(c, { type: "RUN_OPEN" }, { continuesLeft: left });
      if (!left)
        block(c, {
          kind: "unfinished",
          step: r.step,
          text: `Needs you: Claude ended the run before part ${c.part.ord} was done: ${oneLine(r.result.summary)} Continue goes on with the open tasks.`,
        });
      c.continues++;
      patchStep(c.db, r.step, {
        notes: [...stepDetailOf(c.db, r.step).notes, `Continued by the app (${c.continues} of ${AUTO_CONTINUES}).`],
      });
      return;
    }
    send(c, { type: "RUN_DONE" });
    await checkGate(c, roundGate(c, "build"));
  }

  // part-session.md section 2.6 item 10: a part that changed no path of the test globs gets a note on its last commit row.
  async function testNote(c: Ctx) {
    // spec-pr-path.md section 4.2: a commit of the spec part changes the plan only, also after a plan edit (section 4.5).
    if (c.part.kind === "spec") return;
    const last = (c.db.query(WORK_COMMIT).get({ part: c.part.id }) as { id: number | null }).id;
    if (last === null) return;
    const globs = c.testGlobs ?? DEFAULT_TEST_GLOBS;
    const paths = (await wtGit(c.wt, ["diff", "--name-only", "-z", "--ignore-submodules=all", c.base, "HEAD"])).split("\0");
    if (paths.some((p) => p && globs.some((g) => globMatch(g, p)))) return;
    patchStep(c.db, last, { notes: [...stepDetailOf(c.db, last).notes, NO_TEST_FILE] });
  }

  // add-repo.md section 4.4: the newest run asked for a repository, and the user decided. Claude runs again, also when every task has its
  // tick, or the checks would commit the part without the change that it asked for. After a refusal, a fix run needs no new run.
  const repoDecided = (c: Ctx) => {
    const w = workOf(c.db, c.part.id).all.at(-1);
    const state = w?.detail.repoAsk?.state;
    return state === "added" || (state === "refused" && w?.kind === "implement");
  };

  // part-session.md section 9.3.3, Context: the facts of GO from the rows and the worktree. ps4-plan.md section 2.2: follow is a waiting
  // follow-up row. run needs an implementing part.
  async function factsOf(c: Ctx): Promise<PhaseContext> {
    const follow = c.db.query(Q.follow).get({ part: c.part.id }) !== null;
    // spec-pr-path.md section 3.4: a spec part has follow-ups only. It never reaches setup, baseline, a build, the checks, or a review.
    if (c.part.kind === "spec") return { ...NO_FACTS, follow };
    const setups = taskCommands(c.db, c.id).filter((x) => x.kind === "setup");
    return {
      ...NO_FACTS,
      repair: c.db.query(Q.repair).get({ part: c.part.id }) !== null,
      setup: readSetupMark(c.wt)?.hash !== setupHash(setups),
      baseline: !c.db.query(Q.started).get({ part: c.part.id }) || (await baseAgain(c)),
      follow,
      run: c.part.state === "implementing" && (openTasks(c).length > 0 || repoDecided(c)),
      checks: !(await gateDone(c)),
      // ps4-plan.md section 2.2, guard critic: once per build, after the restart mark.
      critic:
        c.part.state === "implementing" &&
        c.db.query(Q.buildCommit).get({ part: c.part.id }) !== null &&
        c.db.query(Q.criticRan).get({ part: c.part.id }) === null &&
        (await mainChanged(c)),
      review: await reviewDue(c),
    };
  }

  // part-session.md section 9.3.3: the GO loop of one part. GO picks the next phase from the facts until no guard holds. once: the loop
  // ends after the first follow-up, so buildParts builds the part on. A follow-up driver also ends after a follow-up that changed no file
  // (spec.md section 6.18.2, step 2). The phase is idle at the start and at the end.
  async function phases(c: Ctx, once = false) {
    try {
      for (;;) {
        guard(c);
        refreshPlan(c);
        const facts = await factsOf(c);
        if (!phaseMachine.resolveState({ value: "idle", context: facts }).can({ type: "GO" })) return;
        send(c, { type: "GO" }, facts);
        const at = c.phase as Phase;
        if (at === "setup") {
          await setup(c);
          send(c, { type: "CLEAN" });
        } else if (at === "baseline") {
          await checks(c, "base", CHECK_KINDS, true);
          send(c, { type: "CLEAN" });
        } else if (at === "following") {
          // fix-setup-checks.md section 6.1: the repair guard comes first, and a repair run always ends with a reason.
          if (facts.repair) await repairRun(c);
          if (!(await followRun(c)) && c.mode !== "build") return;
          if (once) return;
        } else if (at === "building") await buildRun(c);
        else if (at === "checking")
          await checkGate(c, roundGate(c, c.db.query(Q.buildCommit).get({ part: c.part.id }) ? "checks" : "build"));
        else if (at === "critic") await criticRun(c);
        else if (at === "reviewing") await reviewRound(c);
        else throw new Error(`GO picked the phase ${at}, which the loop does not run.`);
      }
    } catch (e) {
      // WAIT: the step ended with a reason of this part. STOPPED: a Stop, the app stop, or the reason of another part ended it.
      if (e instanceof Halt && c.phase !== "idle") send(c, { type: c.waited ? "WAIT" : "STOPPED" });
      throw e;
    }
  }

  // docs/plans/review-v2/verdict-talk.md section 4.3: the plan files of the branch take the plan changes of the user, one commit for each
  // change. A git fault never stops the run: the file gets its old text back, and the next comment run tries again. Returns the note for
  // the run, or null.
  async function correctPlan(c: Ctx): Promise<string | null> {
    const names = c.part.kind === "spec" ? [] : levelDocs(docsLevel(c.docs)).filter((n) => n !== "card");
    const list = names.length ? untried(c.db, c.id, c.part.id) : [];
    const lease = (c.db.query(Q.pushedHead).get({ id: c.part.id }) as { pushed: string | null }).pushed;
    const blob = (rev: string, n: TaskDoc) => wtGit(c.wt, ["show", `${rev}:${specPath(c.specDir, n)}`]).catch(() => null);
    for (const x of list) {
      if (!x.talk) {
        setPlanFile(c.db, x.id, { path: null, why: "no-text", lease });
        continue;
      }
      let back: (() => Promise<void>) | null = null;
      try {
        const head = await headOf(c.wt);
        const files: PlanText[] = [];
        for (const doc of names) {
          const text = await blob(head, doc);
          if (text !== null) files.push({ doc, text });
        }
        const r = replacePlan(files, x.old, x.now, c.docs.parsed.parts);
        if ("why" in r) {
          const done = r.why === "missing" ? await committedChange(c, names, blob, x) : null;
          setPlanFile(c.db, x.id, { path: done, why: done === null ? r.why : null, lease });
          continue;
        }
        const path = specPath(c.specDir, r.doc);
        const p = onDisk(c.wt, path);
        const old = files.find((f) => f.doc === r.doc)?.text as string;
        const disk = lstatSync(p, { throwIfNoEntry: false })?.isFile() ? readFileSync(p) : null;
        // An app stop after the write leaves exactly this text.
        const mine = disk?.equals(Buffer.from(r.text)) === true;
        const made = madeSet(c.db, c.part.id, c.wt);
        const list = await changes(c.trees);
        const paths = pathsOf(list);
        const fresh = new Set(newOf(list));
        // A new file that a Claude step wrote. A new file of a shell command or of the setup never goes into a commit, so it holds nothing up.
        const written = new Set(
          workOf(c.db, c.part.id).all.flatMap((w) => w.detail.written.flatMap((f) => mainPath(c.wt, f)?.toLowerCase() ?? [])),
        );
        const waits = paths.some((f) => !(mine && f === path) && (fresh.has(f) ? written.has(f.toLowerCase()) : !made.has(f)));
        if (waits || (!mine && !disk?.equals(Buffer.from(old)))) return PLAN_LATER("the worktree has work that waits for its commit.");
        if (!c.who) return PLAN_LATER("set user.name and user.email in your git config.");
        const s = partSession(c.db, c.part.id);
        const current = !!s && JSON.stringify(s.heads) === JSON.stringify(await headsNow(c));
        back = async () => {
          if ((await headOf(c.wt)) !== head) return;
          writeFileSync(p, old);
          await wtGit(c.wt, ["reset", "-q", "--", path]);
        };
        writeFileSync(p, r.text);
        const done = await commitTask({
          ...{ db: c.db, task: c.id, part: c.part.id, wt: c.wt, item: "spec", message: PLAN_CHANGE(c.label), who: c.who },
          ...{ allow: allFiles(c), trees: c.trees, keepOut: paths.filter((f) => made.has(f)), now },
          onBase: (tree, x) => headOnBase(c.id, tree, x),
        });
        if (done.status !== "committed") throw new Error(done.status === "refused" ? deniedText(done.problems) : "Git made no commit.");
        setPlanFile(c.db, x.id, { path, why: null, lease });
        // part-session.md section 2.2: the session goes on, because step.md and answers.md name the change.
        if (current) moveHeads(c.db, c.part.id, await headsNow(c), now());
      } catch (e) {
        await back?.().catch((err) => log(`Task ${c.id}: could not put the plan file back: ${noUrl((err as Error).message)}`));
        return PLAN_LATER(noUrl((e as Error).message));
      } finally {
        changed(c.id);
      }
    }
    return null;
  }

  // An app stop between the commit and its rows: the last commit of a plan file is exactly the change x. Returns the path of the file.
  // AC-PRG63: a stop before the mark leaves no ownCommit. The commit is the app's when it is the first one after the recorded head, has the
  // exact message, and changes that file only.
  async function committedChange(
    c: Ctx,
    names: readonly TaskDoc[],
    blob: (rev: string, n: TaskDoc) => Promise<string | null>,
    x: { old: string; now: string },
  ): Promise<string | null> {
    for (const doc of names) {
      const path = specPath(c.specDir, doc);
      const last = (await wtGit(c.wt, ["log", "-1", "--format=%H", `${c.base}..HEAD`, "--", path])).trim();
      const before = last && (await blob(`${last}^`, doc));
      const r = before ? replacePlan([{ doc, text: before }], x.old, x.now, c.docs.parsed.parts) : null;
      if (!r || "why" in r || r.text !== (await blob(last, doc))) continue;
      // AC-PRG50: with another commit on top, the next commitTask records HEAD and names the repository.
      const made = async () => {
        const [up, ...text] = (await wtGit(c.wt, ["log", "-1", "--format=%P%n%B", last])).trimEnd().split("\n");
        const paths = await wtGit(c.wt, ["diff-tree", "-r", "--no-commit-id", "--name-only", "-z", last]);
        return up === partHeadOf(c.db, c.part.id) && text.join("\n") === PLAN_CHANGE(c.label) && paths === `${path}\0`;
      };
      if ((await headOf(c.wt)) === last && (ownCommit(c.db, c.part.id, last) || (await made())))
        c.db.query(Q.partHead).run({ id: c.part.id, head: last, now: now() });
      return path;
    }
    return null;
  }

  // ps4-plan.md WP-3, phase following: one follow-up run of the part session on the oldest waiting follow-up row. An instruct row runs
  // "Your instructions" (spec.md section 6.18.2). A fix row with item points runs "Fix these too" with the open points. A fix row with
  // item pushback runs "Fix it anyway" with the points in its findings (pushback.md section 6.23.6). A run that changes no file gives
  // back the reason before the follow-up and returns false. Else the gate and one commit follow. The push-backs of a fix row get their
  // questions at the end (AC-B363). An instruct row with purpose comments runs the sent PR threads in context/comments.md (ps6-ps7-plan.md
  // section 4, PS6-B). An instruct row with purpose ci runs the build log in context/ci-log.md (section 5, PS7a). The phase is following
  // at the start and idle at the end.
  async function followRun(c: Ctx): Promise<boolean> {
    const q = c.db.query(Q.follow).get({ part: c.part.id }) as { id: number; kind: StepMode; item: string };
    // Before Q.renew: a commit row after the row of the run would drop the claim of the new files of the run (implement.ts claimedFiles).
    const planNote = stepDetailOf(c.db, q.id).instruct?.purpose === "comments" ? await correctPlan(c) : null;
    const moved = c.db.query(Q.renew).get({ id: q.id, part: c.part.id, task: c.id, now: now() }) as { id: number } | null;
    const f = moved ? { ...q, id: moved.id } : q;
    c.follow ??= f.id;
    const info = stepDetailOf(c.db, f.id).instruct;
    const k = info?.purpose === "comments" ? info.comments : null;
    const ci = info?.purpose === "ci" ? info.ci : null;
    // The finding that the user chose to fix. null: a row from before jenkins-logs.md JL-1.
    const found = ci?.look == null ? null : stepDetailOf(c.db, ci.look).look;
    const allow = allFiles(c);
    const final = k?.threads.filter((t) => t.anyway).map((t) => t.shown ?? t.thread) ?? [];
    const step = (a: number) => {
      const f = partStepFile(c.plan, c.plan.parts, k ? "comments" : ci ? "ci" : info ? "instruct" : "review", a);
      return final.length ? { ...f, text: f.text + fixAnyway(final) } : f;
    };
    const forced = f.item === "pushback";
    const points: Point[] = info
      ? []
      : forced
        ? stepDetailOf(c.db, f.id).findings.flatMap((id) => {
            const row = c.db.query(Q.item).get({ id }) as { run: number; payload_json: string } | null;
            return row ? [{ id, payload: fromRoot(c.db, row.run, JSON.parse(row.payload_json) as FindingPayload) }] : [];
          })
        : picked(openPoints(c.db, c.part.id), stepDetailOf(c.db, f.id).findings);
    if (!info && !points.length) {
      endStep(c.db, f.id, "cancelled", { notes: [NO_POINTS] }, now());
      send(c, { type: "RUN_DONE" }, { unchanged: true });
      return false;
    }
    const r = await claude(
      c,
      f.kind,
      f.item,
      k
        ? { allow, step, row: f.id, failure: commentsOf(c, k), purpose: "comments" }
        : ci
          ? { allow, step, row: f.id, failure: found ? await lookFile(c, found) : ciLogFile(ci), purpose: "ci" }
          : info
            ? { allow, step, row: f.id, instructions: info.text, purpose: "message" }
            : { allow, step, row: f.id, failure: reviewFailure(points), purpose: forced ? "review" : "points", points: true },
    );
    if (planNote) patchStep(c.db, r.step, { notes: [...stepDetailOf(c.db, r.step).notes, planNote] });
    const back = info ? [] : judgePoints(c, r, points, forced);
    if (k) judgeComments(c, r, k);
    // The run row holds the verdicts now, so each patch reads it again.
    const ran = () => stepDetailOf(c.db, r.step).instruct ?? (info as InstructDetail);
    if (!r.changed.length || r.unchanged) {
      // spec.md section 6.18.2, step 2: no check, commit, or review runs, and the task waits as before the follow-up.
      send(c, { type: "RUN_DONE" }, { unchanged: true });
      if (info) {
        // A run with no change has no commit, so its "fixed" verdicts get no draft.
        const x = ran();
        patchStep(c.db, r.step, { instruct: { ...x, result: "no_change", comments: x.comments && { ...x.comments, drafted: true } } });
        // A message of the build driver (WP-7) has no reason before it. A null here would clear the reason of another part.
        if (info.blockedBefore) reason(c.db, c.id, info.blockedBefore);
      }
      askPushbacks(c, r.step, back, points);
      return false;
    }
    send(c, { type: "RUN_DONE" });
    const subject = k
      ? `Address the PR comments${c.part.kind === "spec" ? "" : ` of part ${c.part.ord}`}`
      : ci
        ? `Fix the build of part ${c.part.ord}`
        : info
          ? firstLine(info.text)
          : forced
            ? `Fix the chosen review points of part ${c.part.ord}`
            : `Fix the small review points of part ${c.part.ord}`;
    // ps4-plan.md section 2.5: a fix row of the gate maps to fixing, so its item is no follow-up item.
    const done =
      c.part.kind === "spec"
        ? await planGate(c, r.step, f.item, `${c.label}: ${subject}`)
        : await checkGate(c, { check: info ? f.item : "checks", commit: f.item, subject: `${c.label}: ${subject}`, step });
    if (info) patchStep(c.db, r.step, { instruct: { ...ran(), result: "done", committed: true } });
    // pushback.md section 6.23.6: the commit of "Fix it anyway" sets fixedBy.
    if (forced && done !== null)
      c.db.transaction(() => {
        for (const p of points) {
          const row = c.db.query(Q.item).get({ id: p.id }) as { payload_json: string } | null;
          const payload = row ? (JSON.parse(row.payload_json) as FindingPayload) : null;
          if (payload?.pushback)
            c.db
              .query(Q.setPayload)
              .run({ id: p.id, payload: JSON.stringify({ ...payload, pushback: { ...payload.pushback, fixedBy: done } }) });
        }
      })();
    askPushbacks(c, r.step, back, points);
    return true;
  }

  // fix-setup-checks.md section 5.2: the repair run of the oldest waiting repair row. A read-only run finds why the failed commands of
  // the check row of the reason fail. It always ends with a reason, in the order of the 5.2 table: claude() sets the reason of a denied
  // path, a git state change, an allow request, a cut, and a failed run. Then an env cause, a code cause, and nothing usable. A cause
  // counts only when the output of a failed command holds its quote. The phase is following at the start.
  async function repairRun(c: Ctx): Promise<never> {
    const q = c.db.query(Q.repair).get({ part: c.part.id }) as { id: number };
    const row = (c.db.query(Q.renew).get({ id: q.id, part: c.part.id, task: c.id, now: now() }) as { id: number } | null)?.id ?? q.id;
    const rep = stepDetailOf(c.db, row).repair as NonNullable<StepDetail["repair"]>;
    const check = c.db.query(Q.step).get({ id: rep.step, task: c.id }) as StepRow;
    const commands = stepDetail.parse(JSON.parse(check.detail_json)).commands;
    const failed = redOf(commands);
    const setup = check.item === "setup";
    const base = setup ? null : baselineOf(c);
    // spec.md section 6.7, Fix stops: the red_before stop of an old base row. Only step.md gets that row, marked as such.
    const aged = base || setup || rep.from !== "question/red_before" ? null : baseRow(c);
    const text = await repairFile(c, rep, failed, base, aged?.old ? baseRuns(aged.detail.commands) : null);
    const r = await claude(c, "fix", "repair", {
      allow: allFiles(c),
      step: () => text,
      failure: checkFailure({ commands }, base, setup ? null : skipCheck(c.db, c.id, c.part.id)),
      row,
      purpose: "repair",
    });
    const cause = r.result.checkCause;
    const found = cause !== null && quoteFound(cause.quote, failed);
    const quote = found ? oneLine(cause.quote) : "";
    // fix-setup-checks.md section 5.4: the app checks of each command change, before any reason. task-commands.md R4: on the task list.
    const state = async (p: string): Promise<FileState> => {
      if (!(await wtGit(c.wt, ["ls-files", "-z", "--", p]))) return "untracked";
      return (await wtGit(c.wt, ["diff", "--name-only", "-z", "--ignore-submodules=all", c.base, "--", p])) ? "changed" : "clean";
    };
    const { proposals, notes } = await checkChanges({
      changes: r.result.commandChange,
      commands: taskCommands(c.db, c.id),
      repo: c.wt.repo,
      task: taskDir(dataDir, c.db, c.id),
      state,
    });
    const next: TaskBlocked = proposals.length
      ? { kind: "command", step: r.step, text: COMMAND_TEXT }
      : found && cause.cause === "env"
        ? setup
          ? {
              kind: "red",
              cause: "setup",
              step: rep.step,
              text: `Needs you: Claude says that the setup commands of part ${c.part.ord} fail outside the code: "${quote}". Fix the computer or the command, then click Continue.`,
            }
          : {
              kind: "red",
              cause: "check_env",
              step: rep.step,
              text: `Needs you: Claude says that the checks of part ${c.part.ord} fail outside the code: "${quote}". Fix the computer or the command, then run the checks again.`,
            }
        : found
          ? {
              ...rep.before,
              text: `${rep.before.text} Claude says the change of this part breaks ${setup ? "the setup commands" : checkList(failed)}.${setup || rep.before.cause === "check_time" || rep.before.cause === "check_env" ? "" : " Continue runs the fixes."}`,
            }
          : { ...rep.before, text: `${rep.before.text} ${NO_FIX}` };
    const d = stepDetailOf(c.db, r.step);
    const usable = found || proposals.length > 0;
    patchStep(c.db, r.step, {
      repair: { ...(d.repair ?? rep), cause: found ? cause.cause : null, quote: found ? cause.quote : null, set: next },
      notes: [...d.notes, ...notes, ...(cause && !found ? [REPAIR_QUOTE_LOST] : []), ...(usable ? [] : [NO_FIX])],
    });
    if (!proposals.length) block(c, next);
    // fix-setup-checks.md section 6.3: the changes are open only together with the reason command, on the task or on the part row. A
    // Stop or a hold in the meantime drops them.
    let kept = false;
    try {
      block(c, next, () => {
        patchStep(c.db, r.step, { proposals });
        kept = true;
      });
    } catch (e) {
      if (!kept)
        patchStep(c.db, r.step, {
          proposals: proposals.map((p) => ({ ...p, decision: decide(p.decision, "DROP") ?? p.decision })),
          notes: [...stepDetailOf(c.db, r.step).notes, PROPOSALS_DROPPED],
        });
      throw e;
    }
  }

  // fix-setup-checks.md section 5.2, Inputs: context/step.md of a repair run. The reason, each failed command with its result and its
  // run on the part base, the paths that the part changed since its base, every approved command, and the facts of the part repo. old:
  // the runs of an old base row (baseRow), used only when base is null.
  async function repairFile(
    c: Ctx,
    rep: NonNullable<StepDetail["repair"]>,
    failed: StepDetail["commands"],
    base: readonly BaseRun[] | null,
    old: readonly BaseRun[] | null = null,
  ): Promise<ContextFile> {
    const repo = repoSettings(c.db, c.t.project, c.t.repo);
    const commands = taskCommands(c.db, c.id);
    const kindOf = new Map(commands.map((x) => [x.id, x.kind]));
    const own = appFiles(c);
    const diff = (await wtGit(c.wt, ["diff", "--name-only", "-z", "--ignore-submodules=all", c.base])).split("\0");
    const paths = [...new Set([...diff, ...(await dirty(c.trees))])].filter((p) => p && !own.has(p)).sort();
    const result = (x: StepDetail["commands"][number]) =>
      x.notRun
        ? `did not start: ${oneLine(x.notRun)}`
        : x.timedOut
          ? `reached its time limit of ${limitText(x.timeoutSec ?? 0)}`
          : `${x.exit === null ? "no exit code" : `exit ${x.exit}`} after ${x.ms} ms`;
    const runs = base ?? old;
    const onBaseText = (x: StepDetail["commands"][number]) => {
      const b = kindOf.get(x.id ?? "") === "setup" ? null : onBase(x, runs);
      if (!b) return "not run";
      const text = !b.red
        ? "green"
        : !b.same
          ? `red with \`${JSON.stringify(b.argv)}\``
          : sameFailure(x, runs)
            ? "red with the same argument list and the same errors"
            : "red with the same argument list, but not with the same errors";
      return base ? text : `${text}, when another app version ran it with the same setup commands`;
    };
    const lines = [
      "# Find why a command fails",
      "",
      `- Part: ${c.part.ord}`,
      // step.md is trusted. A reason text can hold a quote from command output, so only the reason key goes in.
      `- Reason: ${rep.from}`,
      "",
      "## Failed commands",
      "",
      ...failed.flatMap((x) => [
        `### ${oneLine(x.name)} (ID ${x.id ?? "none"}, kind ${kindOf.get(x.id ?? "") ?? "unknown"})`,
        "",
        // The JSON list, so that an argument with a space stays one item (tasks.ts commandsFile).
        `- Command: \`${JSON.stringify(x.argv)}\``,
        `- Result: ${result(x)}`,
        `- On the part base: ${onBaseText(x)}`,
        "",
      ]),
      "## Paths that this part changed since its base",
      "",
      ...(paths.length
        ? [
            ...paths.slice(0, REPAIR_PATHS).map((p) => `- ${oneLine(p)}`),
            ...(paths.length > REPAIR_PATHS ? [`- and ${paths.length - REPAIR_PATHS} more`] : []),
          ]
        : ["None."]),
      "",
      "## Approved commands",
      "",
      ...commands.map(
        (x) =>
          `- ${x.id} (${x.kind}) ${oneLine(x.name)}: \`${JSON.stringify(x.argv)}\`, time limit ${x.timeoutSec} s (${limitText(x.timeoutSec)})`,
      ),
      "",
      "## The part repo",
      "",
      ...partRepoLines({ commands: shellOf(c, "fix", "repair") !== null, isolateHome: repo.isolateHome }).map((l) => `- ${l}`),
      "",
    ];
    return { name: "step.md", text: lines.join("\n") };
  }

  // part-session.md section 9.3.3: the build of one part. When no guard of GO holds, the part has no work: REVIEWED and PART_READY.
  // spec-pr-path.md section 4.2: a spec part commits the plan files only. It needs no test command, and no Claude run or command runs.
  async function runPart(db: Database, t: TaskRow, part: PartRow) {
    const spec = part.kind === "spec";
    if (!spec && !taskCommands(db, t.id).some((x) => x.kind === "test")) {
      reason(db, t.id, { kind: "error", cause: "app", step: null, text: NO_TEST });
      throw new Halt();
    }
    const c = await context(db, t, part);
    c.phase = "idle";
    guard(c);
    // spec.md section 6.4: the plan files go into the part branch first. part-session.md section 2.19: the card never does. A spec part
    // writes every plan file of the task level, so its branch holds the approved text.
    const missing = levelDocs(docsLevel(c.docs)).filter(
      (n) => n !== "card" && (spec || !existsSync(onDisk(c.wt, specPath(c.specDir, n)))) && c.docs[n] !== undefined,
    );
    for (const n of missing) {
      const p = onDisk(c.wt, specPath(c.specDir, n));
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, c.docs[n] as string);
    }
    const plan = missing.map((n) => onDisk(c.wt, specPath(c.specDir, n)));
    if (missing.length) await commit(c, "plan", `${c.label}: Add the plan`, [], plan);
    // A spec PR needs a change. The base holds the same plan files, so the user decides: Skip builds on the base (section 4.4).
    if (spec && (await headOf(c.wt)) === c.base)
      block(c, { kind: "error", cause: "app", step: null, part: part.id, text: specEmpty(c.label, c.t.target_branch) });
    await sizeNote(c, null);
    await phases(c);
    await testNote(c);
    const reviewed = db.transaction(() => {
      const cur = taskRow(db, t.id);
      if (cur?.state !== "implementing" || blocks(cur)) return false;
      const p = advancePart(db, { task: t.id, version: cur.version, part: part.id }, { type: "REVIEWED" }, {}, now());
      if (p.status === 200) advance(db, { task: t.id, version: p.version }, { type: "PART_READY" }, {}, now());
      return p.status === 200;
    })();
    changed(t.id);
    // pr-texts-per-repo.md section 2.4: a side effect of REVIEWED. It sends no event and moves no state.
    if (reviewed && !spec) await startPrTexts(db, { review, settings }, t.id, part.id);
  }

  // build-redesign.md section 2.2, the Continue rule: a part keeps its uncommitted work when the newest Claude step after its last commit
  // has checked. Else the work goes to the patch of that step, and the worktree goes back to the last commit (spec.md section 6.7,
  // Continue). A reset after that step already saved its work. given: the trees of a driver that opened them.
  async function settle(db: Database, t: TaskRow, part: PartRow, given?: RepoTree[]) {
    const { reset, all } = workOf(db, part.id);
    const w = all.at(-1);
    if (!w || w.detail.checked || (reset && reset.id >= w.id)) return;
    if (given) return undo(given, db, t.id, w.id);
    const base = baseOf(t, part);
    if (!base) return;
    const wt = await openWorktree({ dataDir, db, project: t.project, repo: t.repo, task: t.id, ord: part.ord, branch: part.branch, base });
    await undo(await trees(db, t, part, wt), db, t.id, w.id);
  }

  // The parts that wait for their build. A task with sub-tasks builds at most buildsAtOnce parts at the same time, each in its own
  // worktree (spec.md section 6.20.6). It asks the scheduler again after each start, each end of a part, and each kick, and it ends when
  // no part builds. The first reason holds every part: each one halts at its next step, and the driver ends. A part halts at most once per
  // driver. A part that another driver left in its build gets the Continue rule first (settle). keep: Continue of the legacy reason
  // question/paused (part-session.md section 9.4) builds with no reset, so each part keeps its changes.
  async function buildParts(db: Database, id: number, keep = false) {
    const running = new Map<number, Promise<void>>();
    const ended = new Set<number>();
    let again = false;
    let wake: (() => void) | null = null;
    // A part that a poke names while its run still ends builds again after that end.
    const rerun = new Set<number>();
    pokes.set(id, (part) => {
      if (part !== undefined) {
        ended.delete(part);
        rerun.add(part);
      }
      again = true;
      wake?.();
    });
    // The part stays claimed until its run end and path check are done, so Skip and Start again wait for it (ps4-plan.md WP-4).
    const go = (part: PartRow, resumed: boolean) => {
      rerun.delete(part.id);
      const p = (async () => {
        const t = taskRow(db, id) as TaskRow;
        if (resumed && partsPlan(t)) await settle(db, t, part);
        await runPart(db, taskRow(db, id) as TaskRow, part);
      })()
        .catch((e) => failed(db, id, e))
        .finally(() => {
          leave(active, id, part.id);
          running.delete(part.id);
          if (!rerun.delete(part.id)) ended.add(part.id);
        });
      running.set(part.id, p);
    };
    try {
      for (;;) {
        again = false;
        const t = taskRow(db, id);
        if (closing || stopping.has(id) || t?.state !== "implementing" || blocks(t)) {
          // The parts that wait for the run slot see the reason or the stop and halt.
          slotWaits.get(id)?.();
        } else {
          // ps4-plan.md section 2.6: a held part does not build.
          for (const p of buildingAll(db, id))
            if (!running.has(p.id) && !ended.has(p.id) && !onHold(db, p.id) && claim(id, p.id)) go(p, !keep);
          if (partsPlan(t))
            for (let p = await startPart(db, id); p; p = await startPart(db, id)) {
              if (claim(id, p.id)) go(p, false);
              if (closing) break;
            }
        }
        // A poke during the await of startPart sets again with no part running.
        if (!running.size && !again) return;
        if (!again)
          await new Promise<void>((resolve) => {
            wake = resolve;
            void Promise.race(running.values()).then(() => resolve());
          });
        wake = null;
      }
    } finally {
      pokes.delete(id);
    }
  }

  // reset: the Continue rule for each part that builds.
  async function drive(db: Database, id: number, reset: Reset, keep = false) {
    try {
      await recoverUpdates(db, id);
      const t = taskRow(db, id);
      // A held part keeps its work until Continue with its part. A part that a route works on is not this driver's.
      if (reset && t)
        for (const part of buildingAll(db, id))
          if (!onHold(db, part.id) && claim(id, part.id))
            try {
              await settle(db, t, part);
            } finally {
              leave(active, id, part.id);
            }
      // spec.md section 6.16.7: the pre-flight passes before any Claude step of the build. A part of a parts plan runs it at its start
      // (startPart), and again for each part that builds when a driver starts.
      const t0 = taskRow(db, id);
      if (t0?.state === "implementing" && t0.blocked_json === null) {
        const plan = await planMoved(db, t0);
        if (plan) {
          reason(db, id, plan);
          return;
        }
        const branches = partsPlan(t0) ? buildingAll(db, id).map((p) => p.branch) : [plannedBranch(db, t0)];
        for (const branch of branches) {
          const b = await preflight(db, preflightDeps, t0, branch, null);
          if (b) {
            reason(db, id, b);
            return;
          }
        }
      }
      await ensureParts(db, id);
      await buildParts(db, id, keep);
    } catch (e) {
      failed(db, id, e);
    }
  }

  // Continue on the reason update starts an update, so a new start of a part gets another reason.
  const stuckReason = (db: Database, id: number, e: UpdateStuck | HandStop) => {
    const then = e instanceof HandStop ? "" : e.restart ? " Continue tries again." : ` ${TRY_AGAIN}`;
    setReason(db, id, {
      ...(e.restart ? { kind: "error", cause: "restart" } : { kind: "update" }),
      step: e.step,
      text: `${noUrl(e.message)}${then}`,
    });
  };

  // An error that no reason covers stops the task. Resume starts the step again.
  function failed(db: Database, id: number, e: unknown) {
    if (e instanceof Halt) return;
    if (e instanceof HandStop) {
      stuckReason(db, id, e);
      changed(id);
      return;
    }
    const text = `The build stopped: ${noUrl((e as Error).message)}`;
    log(`Task ${id}: ${text}`);
    try {
      db.transaction(() => {
        const cur = taskRow(db, id);
        if (cur) stopForRun(db, { task: id, version: cur.version }, null, { status: "failed", text }, now());
      })();
      changed(id);
    } catch (e2) {
      log(`Task ${id}: could not stop the build: ${(e2 as Error).message}`);
    }
  }

  // One driver per task. mode: an instruct step or an update, whose Stop keeps the task state. spec.md section 6.18.5: a driver ends at a
  // waiting state, so the base check runs before the driver leaves. The change notice comes after it, so a page reads working false.
  function start(db: Database, id: number, f: () => Promise<void>, mode?: Exclude<DriverMode, "build">) {
    if (drivers.has(id) || closing) {
      // spec.md section 6.20.6: a driver that builds parts asks the scheduler again, so a part that can start now starts beside them.
      if (!mode) pokes.get(id)?.();
      return false;
    }
    if (mode) modes.set(id, mode);
    let ended = false;
    const p = f()
      .then(async () => {
        if (closing || stopping.has(id)) return;
        ending.add(id);
        ended = await endParts(db, id, await nextRounds(db, id));
        await refreshBases(db, id);
      })
      .catch((e) => log(`Task ${id}: the driver end failed: ${noUrl((e as Error).message)}`))
      .finally(() => {
        ending.delete(id);
        if (drivers.get(id) !== p) return;
        drivers.delete(id);
        modes.delete(id);
        stopping.delete(id);
        changed(id);
        if (ended) goNext(db, id);
      });
    drivers.set(id, p);
    return true;
  }

  function kick(db: Database, id: number, reset: Reset = false) {
    start(db, id, () => drive(db, id, reset));
  }
  // ps4-plan.md WP-3: the follow-up driver of one part. Its Stop keeps the task state (spec.md section 6.18.1). before: the reason that
  // Continue cleared, which a Stop gives back when no follow-up row ran.
  const goPart = (db: Database, id: number, partId: number, before: TaskBlocked | null = null) =>
    start(db, id, () => driveFollow(db, id, partId, before), "instruct");
  // ps4-plan.md section 1 gap 15: after Continue or the form exit of a reason, a part with a waiting follow-up row or a built part runs on
  // in its follow-up driver. Else the build goes on with reset.
  function goOn(db: Database, id: number, partId: number | null, reset: Reset, before: TaskBlocked | null = null) {
    const part = partId === null ? undefined : parts(db, id).find((p) => p.id === partId);
    const queued = !!part && db.query(Q.follow).get({ part: part.id }) !== null;
    if (part && (queued || (BUILT_PARTS.has(part.state) && !part.adopted && !partEnded(db, id, part.id)))) goPart(db, id, part.id, before);
    else if (taskRow(db, id)?.state === "implementing") kick(db, id, reset);
    if (part) noteEnded(db, id, part);
  }
  const noteEnded = (db: Database, id: number, part: PartRow) => {
    if (partEnded(db, id, part.id)) void partWork(db, id, part.id, () => noteLeft(db, id, part)).then(() => changed(id));
  };

  // ---------- Tell Claude and Update from the base branch (spec.md section 6.18) ----------

  const itemOf = (db: Database, row: number) =>
    (db.query("SELECT item FROM task_step WHERE id = $id").get({ id: row }) as { item: string }).item;
  // spec.md section 6.18.2 and ps4-plan.md section 1 gap 14: a follow-up runs again as a new waiting row of the same kind and item, with
  // the same text and the same earlier reason. The caller starts the driver of its part.
  const requeue = (db: Database, id: number, row: number, at = now()) => {
    const r = db.query(Q.step).get({ id: row, task: id }) as { part: number; kind: StepMode; item: string };
    const attempt = (db.query(Q.attempt).get({ part: r.part, kind: r.kind, item: r.item }) as { n: number }).n;
    const next = insertStep(db, { task: id, part: r.part, kind: r.kind, item: r.item, attempt, state: "waiting" }, at);
    const { instruct: info, findings, repair, asks, look } = stepDetailOf(db, row);
    if (look) patchStep(db, next, { look: { ...look, result: null, error: null } });
    if (asks.length) patchStep(db, next, { asks });
    // fix-setup-checks.md section 5.3: one more run of the same click does not count against REPAIR_MAX.
    if (repair) patchStep(db, next, { repair: { from: repair.from, step: repair.step, before: repair.before, again: true } });
    if (info)
      patchStep(db, next, {
        instruct: {
          ...info,
          result: null,
          committed: false,
          comments: info.comments && { ...info.comments, verdicts: null, drafted: false },
          ci: info.ci && { ...info.ci, result: null },
        },
      });
    // pushback.md section 6.23.6: the points of "Fix it anyway". The points of "Fix selected" stay too.
    if (r.item === "pushback" || r.item === "points") patchStep(db, next, { findings });
    return next;
  };
  // The user acted on the reason that stopped a follow-up. The sync can store a merge or a decline while the reason waits, and no run
  // starts on such a part. goOn then calls noteLeft. Call it also while another reason waits (free is false): the waiting row runs at the
  // next GO of its part, and nothing else starts the follow-up again.
  const runAgain = (db: Database, id: number, row: Pick<StepRow, "id" | "part">, at = now()) => {
    if (!partEnded(db, id, row.part)) requeue(db, id, row.id, at);
  };
  // The folder of an ended part can hold work that no commit has. The check changes nothing on disk.
  async function noteLeft(db: Database, id: number, part: PartRow) {
    const row = db.query(Q.newestFollow).get({ part: part.id }) as { id: number } | null;
    if (!row || stepDetailOf(db, row.id).notes.includes(LEFT_CHANGES)) return;
    try {
      const c = await context(db, taskRow(db, id) as TaskRow, part, "instruct", true);
      const own = appFiles(c);
      if ((await dirty(c.trees)).some((p) => !own.has(p)))
        patchStep(db, row.id, { notes: [...stepDetailOf(db, row.id).notes, LEFT_CHANGES] });
    } catch (e) {
      log(`Task ${id}: could not read the folder of part ${part.ord}: ${noUrl((e as Error).message)}`);
    }
  }
  const lastBefore = (db: Database, part: number, row: number) =>
    (db.query("SELECT MAX(id) AS id FROM task_step WHERE part = $part AND id < $row").get({ part, row }) as { id: number | null }).id ??
    row;
  // The newest waiting or running follow-up row of a part.
  const openFollow = (db: Database, part: number) => (db.query(Q.openFollow).get({ part }) as { id: number | null }).id;
  const isOpen = (db: Database, row: number) => {
    const s = (db.query(Q.stepState).get({ id: row }) as { state: string } | null)?.state;
    return s === "waiting" || s === "running";
  };
  const firstLine = (text: string) => (text.trim().split(/\r?\n/)[0] ?? "").slice(0, 72).trimEnd();
  // spec.md section 6.18.3 (Q60): one base names itself; several give "N base branches".
  const baseLabel = (bases: string[]) => {
    const u = [...new Set(bases)];
    return u.length === 1 ? (u[0] as string) : `${u.length} base branches`;
  };
  const repoName = (r: { project: string | null; repo: string | null }) => `${r.project}/${r.repo}`;
  const setReason = (db: Database, id: number, b: TaskBlocked | null) => {
    const cur = taskRow(db, id);
    if (cur && (cur.state === "implementing" || cur.state === "ready")) setBlocked(db, { task: id, version: cur.version }, b, now());
  };

  // AC-WAR44: the work on a built part cleared the reason of a PR click, and the reason comes back after that work.
  const giveBack = (db: Database, id: number, b: TaskBlocked | null) => {
    if (clickReason(b) && free(db, id) && !stopping.has(id) && !partEnded(db, id, b.part)) setReason(db, id, b);
  };
  const clickFree = (db: Database, t: TaskRow, part: PartRow) =>
    clickReason(blockedOf(t)) && BUILT_PARTS.has(part.state) && !waitingOf(db, t.id);

  // AC-PRG102.
  const rewroteText = (r: UpdateRepo, branch: string, lost: number, folder?: string) =>
    `somebody rewrote ${branch} of ${repoName(r)}. It lost ${plural(lost, "commit")} that this task has. Open the folder ${folder} and choose which commits stay.`;

  // AC-PRG185: S still has commits that an amend, a rebase, or a reset by hand took out of the task folder.
  const droppedText = (r: UpdateRepo, branch: string, m: BaseMove, folder?: string) =>
    `the folder ${folder} no longer has ${plural(m.dropped, "commit")} of ${branch} of ${repoName(r)} on the server. To bring ${m.dropped === 1 ? "it" : "them"} back, run git merge ${m.their?.slice(0, 12)} in that folder, solve the conflicts, and commit.`;
  // What the user does by hand with a branch that the app cannot merge, or null.
  const oddBranch = (r: UpdateRepo, m: BaseMove, folder?: string) => {
    if (!r.theirs) return null;
    if (m.rewritten) return rewroteText(r, r.theirs.branch, m.rewritten, folder);
    return m.dropped ? droppedText(r, r.theirs.branch, m, folder) : null;
  };

  // The merge commit S of a merged lower part (provider.mergeCommit, Gate G17). null: no PR, no provider, or Bitbucket names none.
  const mergeCommitOf = (t: TaskRow, lower: LowerPart) => async () => {
    const p = lower.remotePr === null ? null : await settings.provider();
    return p ? p.mergeCommit({ project: t.project, repo: t.repo, id: lower.remotePr as number }) : null;
  };

  // spec.md section 6.18.5, Base check of the current part. A parts plan checks each built part on its own base (section
  // 6.20.10). A part whose lower part merged checks the task base, and the first check finds how the lower part merged. It stores the
  // counts for the Task view. A failed read keeps the last result. The caller sends the change notice after the check, also after a failure.
  async function refreshBases(db: Database, id: number): Promise<(BaseMove & { part: number; gone?: string })[]> {
    const t = taskRow(db, id);
    if (!t || (t.state !== "implementing" && t.state !== "ready")) return [];
    const many = partsPlan(t);
    const one = many ? null : currentPart(db, t);
    const list = one ? [one] : many ? parts(db, id).filter((p) => p.adopted === 0 && WORKTREE.has(p.state)) : [];
    const out: (BaseMove & { part: number; rewrote?: string; gone?: string })[] = [];
    const held: { part: PartRow; r: UpdateRepo; base: string }[] = [];
    const cache = cachePath(longPath(dataDir), { project: t.project, repo: t.repo, id });
    try {
      const all = list.flatMap((part) => {
        const lower = lowerOf(db, t, part);
        return updateRepos(db, t, updateBase(db, t, part)).map((r) => ({ part, lower, r }));
      });
      // One `git ls-remote` per repository names the branches of all parts.
      const servers = new Map<string, { remote: BranchRemote; heads: Map<string, string> }>();
      for (const { part, lower, r } of all) {
        const name = repoName(r);
        let server = servers.get(name);
        if (!server) {
          const remote = await review.taskRemote(r.project, r.repo);
          const names = all.flatMap((x) => (repoName(x.r) === name ? [x.r.base, ...(x.r.theirs ? [x.r.theirs.branch] : [])] : []));
          server = { remote, heads: await remoteBranches(dataDir, remote, [...new Set(names)]) };
          servers.set(name, server);
        }
        const m = await checkBase(dataDir, id, r, server.remote, server.heads, () => ownCommits(db, part.id));
        // A picked base moves the base commit only with its update (spec.md section 6.16.7).
        if (m.held && !r.picked) held.push({ part, r, base: m.held });
        // AC-PRG178: no click can get these commits, so the page says what to do.
        const go = part.kind === "spec" ? '"Get their commits" in More' : recordClick(db, id);
        const folder = partFolders(dataDir, db, t, part.ord).find((f) => f.taskRepo === r.row.id)?.path;
        const odd = oddBranch(r, m, folder);
        const rewrote = odd ? `${odd.replace(/^./, (c) => c.toUpperCase())} Then ${go.startsWith("add") ? "" : "click "}${go}.` : undefined;
        const gone = server.heads.has(r.base) ? undefined : goneText(r.base, name);
        out.push({ part: part.id, ...m, rewrote, gone });
        if (!lower || r.row.role !== "main" || !m.fetched || lowerHowOf(db, part.id)) continue;
        const merged = await lowerMerge(dataDir, cache, lower.aFinal, m.fetched, mergeCommitOf(t, lower)).catch((e) => {
          log(`Task ${id}: cannot read the merge of ${lower.name}: ${noUrl((e as Error).message)}`);
          return null;
        });
        if (merged) setLowerHow(db, part.id, merged.how);
      }
    } catch (e) {
      log(`Task ${id}: the base check failed: ${noUrl((e as Error).message)}`);
      return out;
    }
    if (held.length) await followHeld(db, id, held);
    setBaseMoves(
      db,
      id,
      out.map((m) => ({ part: m.part, taskRepo: m.taskRepo, newCommits: m.newCommits, theirs: m.theirs, rewrote: m.rewrote })),
      now(),
    );
    return out;
  }
  // AC-PRG187: a merge by hand can bring a base that the app had not fetched when it recorded the merge, also in a submodule. A driver that
  // still works holds the old base commit, so the check at its end moves it.
  async function followHeld(db: Database, id: number, held: { part: PartRow; r: UpdateRepo; base: string }[]) {
    await keepStarts(db, id);
    if (drivers.has(id) && !ending.has(id)) return;
    const moved = new Set<number>();
    db.transaction(() => {
      for (const { part, r, base } of held) {
        const t = taskRow(db, id) as TaskRow;
        const cur = parts(db, id).find((p) => p.id === part.id) as PartRow;
        const now = updateRepos(db, t, updateBase(db, t, cur)).find((x) => x.row.id === r.row.id);
        if (now?.head !== r.head || now.baseCommit !== r.baseCommit) continue;
        keepStart(db, part.id, r);
        setBase(db, id, cur, r, base, r.head);
        moved.add(part.id);
      }
    })();
    await recount(db, id, moved);
  }
  // The changed lines of the parts whose base commit moved.
  async function recount(db: Database, id: number, moved: ReadonlySet<number>) {
    for (const part of parts(db, id))
      if (moved.has(part.id))
        await context(db, taskRow(db, id) as TaskRow, part, "update", true)
          .then(countLines)
          .catch((e) => log(`Task ${id}: could not count the changed lines: ${noUrl((e as Error).message)}`));
  }
  // AC-WAR39: a reason about a missing base branch ends when the server has that branch again, as after "Try again".
  async function baseBack(db: Database, id: number) {
    const t = taskRow(db, id);
    const b = t && (t.state === "implementing" || t.state === "ready") ? blockedOf(t) : null;
    if (!t || b?.kind !== "preflight" || !b.base) return;
    const { taskRepo, branch } = b.base;
    const row = taskRepos(db, t).find((r) => r.id === taskRepo);
    const project = row?.project ?? t.project;
    const repo = row?.repo ?? t.repo;
    let found: Map<string, string>;
    try {
      const remote = await review.taskRemote(project, repo);
      found = await remoteBranches(dataDir, remote, [branch, ...sentBranches(db, id, { project, repo }, row?.role === "main")]);
    } catch (e) {
      log(`Task ${id}: cannot read ${branch}: ${noUrl((e as Error).message)}`);
      return;
    }
    const cur = taskRow(db, id);
    if (closing || drivers.has(id) || cur?.state !== t.state || cur.blocked_json !== t.blocked_json) return;
    if (found.has(branch)) return goOnReason(db, cur, b, true);
    // AC-WAR45: the PR that held the base can have ended.
    const next = row && { ...goneReason(db, id, row, `${project}/${repo}`, branch, found), part: b.part };
    if (next && next.text !== b.text) setBlocked(db, { task: id, version: cur.version }, next, now());
  }

  // The end of a part lets the next part start.
  const goNext = (db: Database, id: number) => {
    if (!closing && !ends.has(id) && startable(db, id)) kick(db, id);
  };
  // For a finally block, after the claim of a click goes. start() dropped each start that came during that claim. The route of the click
  // starts its own driver first.
  const goLater = (db: Database, id: number) => void setTimeout(() => goNext(db, id));

  // no-main-pr.md rule 9: the target commit that has the change of a marked row now. null: the target does not have the change, or the app
  // cannot compare them. It throws when the app cannot read the target.
  async function confirmed(db: Database, id: number, r: MarkedRow): Promise<string | null> {
    const { head, to, onto, base } = r.mark;
    const remote = await review.taskRemote(r.project, r.repo);
    const there = (await remoteBranches(dataDir, remote, r.baseBranch)).get(r.baseBranch);
    if (!there) return null;
    if (there === onto && to === r.baseBranch) return onto;
    return heldBy(db, id, r, base, head);
  }
  // The newest commit of the base branch of a row, when it has the change base..head. It throws when the app cannot read the branch.
  async function heldBy(
    db: Database,
    id: number,
    r: Omit<MarkedRow, "mark">,
    base: string | null,
    head: string,
    strict = false,
  ): Promise<string | null> {
    const remote = await review.taskRemote(r.project, r.repo);
    const target = { row: { id: r.taskRepo }, project: r.project, repo: r.repo, base: r.baseBranch } as UpdateRepo;
    const at = await fetchBase(dataDir, id, target, remote);
    const cache = cachePath(longPath(dataDir), { project: r.project, repo: r.repo, id });
    const has = await landedIn(dataDir, cache, base, head, at, startsOf(db, r.part, r.taskRepo), strict).catch((e) => {
      log(`Task ${id}: cannot compare ${r.branch} of ${repoName(r)} with ${r.baseBranch}: ${noUrl((e as Error).message)}`);
      return "no";
    });
    return has === "yes" ? at : null;
  }

  // AC-PRG242: a lost access or a removed repository never comes back, so the sentence names the way out.
  const unreadHold = (branch: string, repo: string): PartHold => ({
    kind: "unread",
    text: `The app could not read ${branch} of ${repo}. It tries again after each sync. If you have no access any more, finish the task.`,
  });

  // AC-PRG338: the user can end or stop the task while a base check reads the server. The check then writes nothing.
  const over = (db: Database, id: number) => !["implementing", "ready"].includes(taskRow(db, id)?.state ?? "");

  const taskBase = (db: Database, id: number, r: RoundRow) =>
    taskRepos(db, taskRow(db, id) as TaskRow).find((x) => x.id === r.taskRepo)?.base_branch ?? r.baseBranch;

  // library-again.md section 4: where the new commits of a merged row start. picked: its merged commits are not in the base branch (a squash or a
  // rebase merge), so the next update of the part takes them out. null: the base branch has everything. "other": a branch or a tag that is not of the task has the head, so
  // somebody else brings the commits to the base branch. It throws when the app cannot read the server.
  async function roundOf(db: Database, id: number, r: RoundRow) {
    const pr = db.query(Q.roundPr).get({ id: r.id, name: repoName(r) }) as {
      base_commit: string;
      pushed: string | null;
      base_branch: string;
      remote_pr: number | null;
      source_head: string | null;
      target_branch: string | null;
      sent: number;
    };
    // The user can have picked another base branch after the merge.
    const target = taskBase(db, id, r);
    const remote = await review.taskRemote(r.project, r.repo);
    const at = await fetchBase(
      dataDir,
      id,
      { row: { id: r.taskRepo }, project: r.project, repo: r.repo, base: target } as UpdateRepo,
      remote,
    );
    const cache = cachePath(longPath(dataDir), { project: r.project, repo: r.repo, id });
    const has = async (c: string | null) => c !== null && (await mergeBase(dataDir, cache, c, c)) === c;
    const landed = (base: string, head: string, to: string) =>
      landedIn(dataDir, cache, base, head, to, startsOf(db, r.part, r.taskRepo), true).catch((e) => {
        log(`Task ${id}: cannot compare ${r.branch} of ${repoName(r)} with ${target}: ${noUrl((e as Error).message)}`);
        return "no" as const;
      });
    const head = r.head as string;
    let base = await mergeBase(dataDir, cache, head, at);
    if (!base) throw new Error(`${r.branch} has no common commit with ${target}`);
    let picked = false;
    // A PR that somebody moved to another target brought nothing into this base branch.
    if ((pr.target_branch ?? pr.base_branch) === target) {
      // The clone can miss a source commit of somebody else after a squash merge.
      if (pr.source_head !== null && pr.remote_pr !== null && !(await has(pr.source_head)))
        await fetchInto(dataDir, r.project, r.repo, remote, [
          `+refs/pull-requests/${pr.remote_pr}/from:refs/rl/task/${id}/merged/${r.taskRepo}-${pr.remote_pr}`,
        ]).catch((e) => log(`Task ${id}: cannot fetch PR #${pr.remote_pr} of ${repoName(r)}: ${noUrl((e as Error).message)}`));
      // The server refuses a push of the app after the commits of somebody else, so the last push is in the PR too. After its own source
      // commit, the app can have pushed commits that are in no PR.
      const tips: string[] = [];
      for (const c of [pr.source_head, pr.sent ? null : pr.pushed]) if (await has(c)) tips.push(c as string);
      const merged = tips.length ? await mergeBase(dataDir, cache, head, ...tips) : null;
      if (merged && (await mergeBase(dataDir, cache, merged, at)) !== merged && (await landed(pr.base_commit, merged, base)) !== "yes") {
        base = merged;
        picked = true;
      }
    }
    if (base === head || (await landed(base, head, at)) === "yes") return null;
    const own = (db.query(Q.roundNames).all({ task: id }) as { branch: string }[]).map((x) => x.branch);
    const sub = { id: r.taskRepo, project: r.project, repo: r.repo };
    if (await onServer(longPath(dataDir), id, sub, remote, head, own)) return "other";
    return { base, picked, target, heads: await serverHeads(dataDir, id, sub) };
  }

  // library-again.md sections 4 and 5: a merged repository with new commits starts a new round, without a PR and with its own branch name. A
  // round that sent nothing goes back to its merged PR when it has no commit any more, or when the base branch has them. Only rows and
  // fetched refs change, never a branch. Each write takes a row only as it was read, so a round starts once. Returns the unread parts.
  async function nextRounds(db: Database, id: number): Promise<Map<number, PartHold>> {
    const unread = new Map<number, PartHold>();
    if (drivers.has(id) && !ending.has(id)) return unread;
    const moved = new Set<number>();
    for (const r of roundRows(db, id)) {
      const at = { id: r.id, head: r.head };
      let next: Awaited<ReturnType<typeof roundOf>> = null;
      let onBase: number | null = null;
      let branch = "";
      // The user can pick another base branch during a round. A round without a commit goes back to the base branch of its merged PR.
      const to =
        r.state === "merged"
          ? taskBase(db, id, r)
          : r.same
            ? (db.query(Q.roundBase).get({ id: r.id }) as { base: string }).base
            : r.baseBranch;
      try {
        if (r.again || r.elsewhere) next = await roundOf(db, id, r);
        else if (!r.same) {
          const base = baseCommitOf(db, taskRow(db, id) as TaskRow, r);
          if (!(await heldBy(db, id, r, base, r.head as string, true))) continue;
        }
        if (!next && r.role === "submodule") {
          const cache = cachePath(longPath(dataDir), { project: r.project, repo: r.repo, id });
          const base = { row: { id: r.taskRepo }, project: r.project, repo: r.repo, base: to } as UpdateRepo;
          const tip = await fetchBase(dataDir, id, base, await review.taskRemote(r.project, r.repo));
          onBase = (await mergeBase(dataDir, cache, r.head as string, tip)) === r.head ? 1 : 0;
        }
        if (next && next !== "other") {
          // No await from here to the write of the row, so two tasks take two names. The usual number is the count of the PRs, this one too.
          const names = db.query(Q.repoNames).all({ project: r.project, repo: r.repo }) as { branch: string }[];
          const own = (parts(db, id).find((p) => p.id === r.part) as PartRow).branch;
          branch = firstFree(own, new Set([...next.heads, next.target, ...names.map((x) => x.branch)]), (r.earlier?.length ?? 0) + 2);
        }
      } catch (e) {
        log(`Task ${id}: cannot read ${r.baseBranch} of ${repoName(r)}: ${noUrl((e as Error).message)}`);
        if (r.again) unread.set(r.part, unreadHold(r.baseBranch, repoName(r)));
        continue;
      }
      db.transaction(() => {
        // A pointer move or a push of the part works on the row.
        if (over(db, id) || (drivers.has(id) && !ending.has(id)) || db.query(Q.roundBusy).get({ part: r.part })) return;
        if (next === "other") return void db.query(Q.roundOther).run(at);
        const done = next
          ? db.query(Q.roundStart).run({ ...at, base: next.base, target: next.target, branch })
          : db.query(r.state === "merged" ? Q.roundNone : Q.roundBack).run({ ...at, onBase, to });
        if (!done.changes) return;
        db.query(next?.picked ? Q.baseBack : Q.baseTaken).run({ part: r.part, repo: r.taskRepo });
        moved.add(r.part);
      })();
    }
    await recount(db, id, moved);
    return unread;
  }

  // no-main-pr.md section 6: each base check compares the marked rows with their targets again, then ends each part without a main PR that
  // nothing holds. Each write is one transaction, so an app stop leaves the part open, and the next sync cycle asks again (gates.ts
  // endsDue). unread: from nextRounds. true: a part ended.
  async function endParts(db: Database, id: number, unread: ReadonlyMap<number, PartHold>): Promise<boolean> {
    if (drivers.has(id) && !ending.has(id)) return false;
    let moved = false;
    const left = new Set<number>();
    // The merged parts whose hold the check before the end writes.
    const later = new Set<number>();
    for (const { id: partId } of parts(db, id)) {
      const t = taskRow(db, id) as TaskRow;
      const cur = () => parts(db, id).find((p) => p.id === partId) as PartRow;
      const part = cur();
      if (t.state !== "implementing" && t.state !== "ready") return moved;
      if (part.adopted || (!BUILT_PARTS.has(part.state) && part.state !== "merged" && part.state !== "declined")) continue;
      const patch = (r: MarkedRow, x: { onto?: string; end?: "over" | "final" }) =>
        patchStep(db, r.mark.step, { landed: { head: r.mark.head, to: r.baseBranch, onto: r.mark.onto, ...x } });
      let hold: PartHold | null = null;
      for (const r of markedRows(db, id, partId))
        try {
          const onto = await confirmed(db, id, r);
          patch(r, onto === null ? { end: "over" } : { onto });
        } catch (e) {
          log(`Task ${id}: cannot read ${r.baseBranch} of ${repoName(r)}: ${noUrl((e as Error).message)}`);
          hold = unreadHold(r.baseBranch, repoName(r));
        }
      const due = endDue(db, id, partId);
      if (due && !hold) hold = (await foreignWork(db, id, part)) ?? (await leftWork(db, id, part));
      if (hold) left.add(partId);
      if (!hold)
        db.transaction(() => {
          if (over(db, id)) return;
          if (followOthers(db, id, partId, now(), true)) moved = true;
          if (cur().state === "merged") for (const r of markedRows(db, id, partId)) patch(r, { end: "final" });
        })();
      const other = part.remote_pr === null || part.state === "merged" ? unread.get(partId) : undefined;
      const mine = other ?? (due || part.state === "merged" ? hold : null);
      if (!mine && cur().state === "merged") later.add(partId);
      else setPartHold(db, partId, mine);
    }
    // AC-PRG334: a part of the loop above can be the last one that ends, so the folder of each merged part gets its check only now.
    const last = endsNow(db, id).length > 0;
    for (const part of parts(db, id)) {
      if (part.adopted || part.state !== "merged") continue;
      const hold = last ? await leftChanges(db, id, part) : null;
      if (hold) left.add(part.id);
      if (later.has(part.id)) setPartHold(db, part.id, hold);
    }
    // AC-LG62. No await from here on, so no new work starts before the end. A running step without a driver is a push or a read-only run.
    if (!left.size && (!drivers.has(id) || ending.has(id)) && !opts.opening?.(id) && !db.query(Q.running).get({ task: id }))
      for (const t of endsNow(db, id)) advance(db, { task: id, version: t.version }, { type: "ALL_MERGED" }, {}, now());
    return moved;
  }

  // AC-LG62, AC-PRG335: the work in the folder of a merged part that would have no way back after the end of the task: changes that no
  // commit holds, and commits by hand that the target branch does not have. A folder that the app cannot read keeps no task open.
  async function leftChanges(db: Database, id: number, part: PartRow): Promise<PartHold | null> {
    const folder = join(partDir(dataDir, db, id, part.ord), "repo");
    if (!existsSync(folder)) return null;
    const keep = "If you need them, push them with git to a new branch. Then finish the task.";
    let read = false;
    try {
      const c = await context(db, taskRow(db, id) as TaskRow, part, "build", true);
      const names = await uncommittedIn(c);
      const out = names.length ? [`${changesIn(names, folder)} Undo them, or finish the task.`] : [];
      const hand = await unrecorded(db, part.id, c.trees);
      read = true;
      for (const x of hand) {
        const wt = x.wt as Worktree;
        const to = await notMerged(db, id, part, x.row, await headOf(wt));
        if (to) out.push(`${repoLabel(x.row)} has commits in the folder ${wt.repo} that ${to} does not have. ${keep}`);
      }
      return out.length ? { kind: "uncommitted", text: out.join(" ") } : null;
    } catch (e) {
      if (e instanceof BaseUnread) return unreadHold(e.branch, e.repo);
      const why = noUrl((e as Error).message);
      if (!(e instanceof OffBranch) || !e.wt || read) {
        log(`Task ${id}: could not read the folder of part ${part.ord}: ${why}`);
        return null;
      }
      const { wt, loose, input } = e;
      try {
        const row = taskRepos(db, taskRow(db, id) as TaskRow).find((r) => repoLabel(r) === `${input.project}/${input.repo}`);
        const to = loose && row ? await notMerged(db, id, part, row, loose.head) : null;
        const app = new Set([...(readSetupMark(wt)?.files ?? []), ...madeSet(db, part.id, wt)]);
        const what = [
          ...(to ? [`commits that ${to} does not have`] : []),
          ...((await workEntries(wt)).some((f) => !app.has(f.path)) ? ["changes that no commit holds"] : []),
        ];
        return what.length ? { kind: "uncommitted", text: `${why} The folder ${wt.repo} has ${what.join(" and ")}. ${keep}` } : null;
      } catch (e2) {
        if (e2 instanceof BaseUnread) return unreadHold(e2.branch, e2.repo);
        log(`Task ${id}: could not read the folder of part ${part.ord}: ${noUrl((e2 as Error).message)}`);
        return null;
      }
    }
  }
  // The target branch of a merged part, when it does not have the commit. null: it has it. The merged PR took each commit of its source
  // branch, also with a squash or a rebase, and later edits of the same lines hide that from a comparison of files. It throws BaseUnread
  // when the app cannot read the server.
  async function notMerged(db: Database, id: number, part: PartRow, row: TaskRepoRow, commit: string): Promise<string | null> {
    const t = taskRow(db, id) as TaskRow;
    const r = rowsOf(db, id, part.id).find((x) => x.taskRepo === row.id);
    const project = row.project ?? t.project;
    const repo = row.repo ?? t.repo;
    const base = r?.baseBranch ?? row.base_branch ?? t.target_branch;
    const cache = cachePath(longPath(dataDir), { project, repo, id });
    try {
      const remote = await review.taskRemote(project, repo);
      const source = r?.pr ? (db.query(Q.mergedSource).get({ id: r.pr }) as { source_head: string | null } | null)?.source_head : null;
      if (source) {
        // The clone can miss a source commit of somebody else.
        if ((await mergeBase(dataDir, cache, source, source)) !== source)
          await fetchInto(dataDir, project, repo, remote, [
            `+refs/pull-requests/${r?.remotePr}/from:refs/rl/task/${id}/merged/${row.id}-${r?.remotePr}`,
          ]).catch((e) => log(`Task ${id}: cannot fetch PR #${r?.remotePr} of ${project}/${repo}: ${noUrl((e as Error).message)}`));
        if ((await mergeBase(dataDir, cache, commit, source)) === commit) return null;
      }
      return (await hasWork(dataDir, cache, await fetchBase(dataDir, id, { row, project, repo, base } as UpdateRepo, remote), commit))
        ? null
        : base;
    } catch (e) {
      log(`Task ${id}: cannot read ${base} of ${project}/${repo}: ${noUrl((e as Error).message)}`);
      throw new BaseUnread(base, `${project}/${repo}`);
    }
  }
  const changesIn = (names: string[], folder: string) =>
    `${names.join(" and ")} ${names.length === 1 ? "has" : "have"} changes in the folder ${folder} that no commit holds.`;

  // AC-PRG241: the commits on the task branches of the server that an ending part does not have, from a new read. "Get their commits" takes
  // only a built part.
  async function foreignWork(db: Database, id: number, part: PartRow): Promise<PartHold | null> {
    const t = taskRow(db, id) as TaskRow;
    for (const r of updateRepos(db, t, updateBase(db, t, part))) {
      if (!r.theirs) continue;
      const { branch } = r.theirs;
      try {
        const remote = await review.taskRemote(r.project, r.repo);
        const heads = await remoteBranches(dataDir, remote, [r.base, branch]);
        const m = await checkBase(dataDir, id, r, remote, heads, () => ownCommits(db, part.id));
        if (!m.theirs && !m.rewritten && !m.dropped) continue;
        const text = `${branch} of ${repoName(r)} has commits on the server that this task does not have.`;
        if (BUILT_PARTS.has(part.state)) return { kind: "theirs", text };
        return { kind: "uncommitted", text: `${text} Move them to another branch if you need them. Then finish the task.` };
      } catch (e) {
        log(`Task ${id}: cannot read ${branch} of ${repoName(r)}: ${noUrl((e as Error).message)}`);
        return unreadHold(branch, repoName(r));
      }
    }
    return null;
  }

  // AC-PRG245: the commits from a folder that was not on its branch, while the branch does not have them.
  async function offWork(c: Ctx) {
    const out: { at: string; ref: string; where: string; keep: string }[] = [];
    for (const x of editTrees(c.trees))
      for (const ref of await offCopies(x.wt as Worktree, c.id, c.part.ord)) {
        const at = `git -C "${(x.wt as Worktree).repo}"`;
        const where = `The folder of ${repoLabel(x.row)} was not on its branch, and its commits are at ${ref} now.`;
        out.push({ at, ref, where, keep: `To keep them, run ${at} merge ${ref}` });
      }
    return out;
  }

  // no-main-pr.md section 6 and AC-PRG237: the work in the folders of an ending part that no row holds: changes without a commit, and
  // commits by hand. null: none, or no folder.
  async function leftWork(db: Database, id: number, part: PartRow): Promise<PartHold | null> {
    const folder = join(partDir(dataDir, db, id, part.ord), "repo");
    if (!existsSync(folder)) return null;
    const t = taskRow(db, id) as TaskRow;
    const built = BUILT_PARTS.has(part.state);
    const click = recordClick(db, id);
    const go = `${click.startsWith("add") ? "" : "click "}${click}`;
    const has = (names: string[]) => `${names.join(" and ")} ${names.length === 1 ? "has" : "have"}`;
    try {
      const c = await context(db, t, part, "build", true);
      const rows = rowsOf(db, id, part.id);
      const ended = (repo: number) => rows.find((r) => r.taskRepo === repo && r.role !== "main" && r.state === "merged");
      let foreign = await unrecorded(db, part.id, c.trees);
      const late: RepoTree[] = [];
      for (const x of c.trees) {
        const r = ended(x.row.id);
        if (!r || !(foreign.includes(x) || (ahead(r) && !r.same))) continue;
        // AC-PRG248: a PR by hand can have brought the commits to the target. AC-PRG249: a conflict does not prove it.
        if (await heldBy(db, id, r, r.pushed, await headOf(x.wt as Worktree), true).catch(() => null))
          foreign = foreign.filter((y) => y !== x);
        // A built part sends its own commits in a new round (nextRounds), after the app recorded them.
        else if (!built || r.elsewhere) late.push(x);
      }
      const out = late.map(
        (x) =>
          `The PR of ${repoLabel(x.row)} merged without the newest commits in its folder, so the task cannot send them. If you need them, push them with git and open a new PR on Bitbucket. ${built ? `To go on without them, run git reset --keep ${ended(x.row.id)?.pushed?.slice(0, 12)} in ${(x.wt as Worktree).repo}, then ${go}.` : "If you do not need them, finish the task."}`,
      );
      for (const { at, ref, where, keep } of await offWork(c))
        out.push(`${where} ${keep}${built ? `, then ${go}` : ""}. To go on without them, run ${at} update-ref -d ${ref}.`);
      const names = await uncommittedIn(c);
      if (names.length)
        out.push(`${changesIn(names, folder)} ${built ? `Undo them, or commit them and ${go}.` : "Undo them, or finish the task."}`);
      const kept = foreign.filter((x) => !late.includes(x));
      const where = kept.map((x) => (x.wt as Worktree).repo).join(" and ");
      // Only the commits by hand hold the part, and a command of the task is there to run. So one click records them and ends the hold.
      const record = !out.length && built && !click.startsWith("add");
      if (kept.length)
        out.push(
          `${has(kept.map((x) => repoLabel(x.row)))} commits in the folder${kept.length === 1 ? "" : "s"} ${where} that the task does not have. ${built ? `${upper(record ? go.replace(" in More", "") : go)}.` : "Take them out of the branch, or finish the task."}`,
        );
      return out.length ? { kind: "uncommitted", text: out.join(" "), ...(record && { record }) } : null;
    } catch (e) {
      const why = noUrl((e as Error).message);
      if (e instanceof OffBranch && e.loose) {
        const { branch } = e.input;
        const at = `git -C "${e.loose.repo}"`;
        if (e.loose.rebase)
          return { kind: "uncommitted", text: `${why} A rebase is paused there. Run ${at} rebase --abort${built ? `, then ${go}` : ""}.` };
        return {
          kind: "uncommitted",
          text: `${why} It has commits that ${branch} does not have. To keep them, run ${at} switch ${branch}, then ${at} merge ${e.loose.head.slice(0, 12)}${built ? `, then ${go}` : ""}. To go on without them, run only ${at} switch ${branch}.`,
        };
      }
      log(`Task ${id}: could not read the folder of part ${part.ord}: ${why}`);
      return {
        kind: "uncommitted",
        text: `The app could not read the folder ${folder}. ${why} ${built ? `To repair the folder, ${go}.` : "Repair the folder, or finish the task."}`,
      };
    }
  }

  // The repositories with changes that a push does not send, the submodules first. The files of the app and of the setup and check
  // commands do not count, unless something changed them after the commands (fix-setup-checks.md section 4.2, AC-PRG47). It only reads,
  // as dueWork.
  async function uncommitted(db: Database, id: number, partId: number): Promise<string[]> {
    const t = taskRow(db, id);
    const part = t ? parts(db, id).find((p) => p.id === partId) : undefined;
    if (!t || !part || part.adopted) return [];
    // The first build of a part writes files before its first commit. A part that did not start has no head and no folder.
    if (!part.head && !existsSync(join(partDir(dataDir, db, id, part.ord), "repo"))) return [];
    return uncommittedIn(await context(db, t, part, "build", true));
  }
  // The change to the plan that waits for the answer to this step: the plan files on the disk against the last commit. "Accept the change"
  // commits these files. It leaves the worktree as it is. null: no change waits.
  async function specDiff(db: Database, id: number, stepId: number): Promise<TaskDiffFileDto[] | null> {
    const t = taskRow(db, id);
    const b = t && blockedOf(t);
    if (!t || b?.kind !== "spec_change" || b.step !== stepId) return null;
    const row = db.query(Q.step).get({ id: stepId, task: id }) as { part: number; detail_json: string } | null;
    const part = parts(db, id).find((p) => p.id === row?.part);
    if (!row || !part) return null;
    const paths = (JSON.parse(row.detail_json) as { specChange?: { paths: string[] } | null }).specChange?.paths ?? [];
    const c = await context(db, t, part, "build", true);
    const tmp = mkdtempSync(join(tmpdir(), "rl-plan-"));
    try {
      const file = await savePatch(c.wt, join(tmp, "plan.patch"), paths, true);
      return file ? patchFiles(readFileSync(file, "utf8")) : [];
    } finally {
      removePathSync(tmp);
    }
  }
  async function uncommittedIn(c: Ctx): Promise<string[]> {
    const edits: readonly RepoTree[] = editTrees(c.trees);
    return [...new Set((await leftIn(c)).flatMap((l) => (edits.includes(l.x) ? [repoLabel(l.x.row)] : [])))];
  }
  // fresh: git does not track the file. goes: the next commit of the app takes the change (commitStep), so "Run the checks again" does.
  async function leftIn(c: Ctx): Promise<{ x: RepoTree; p: string; fresh: boolean; goes: boolean }[]> {
    const own = appFiles(c);
    const made = madeSet(c.db, c.part.id, c.wt);
    const again = new Set(rewrittenFiles(c, await seen(c.trees)));
    // git-status(1) lists a submodule with changes also in its parent.
    const links = new Set(c.trees.map((x) => x.full));
    const edits: readonly RepoTree[] = editTrees(c.trees);
    const out: Awaited<ReturnType<typeof leftIn>> = [];
    for (const x of deepestFirst(c.trees))
      for (const e of x.wt ? await status(x.wt) : []) {
        const p = x.full ? `${x.full}/${e.path}` : e.path;
        const fresh = e.xy === "??";
        if (!links.has(p) && (!(fresh ? own : made).has(p) || again.has(p)))
          out.push({ x, p, fresh, goes: !fresh && !made.has(p) && edits.includes(x) });
      }
    return out;
  }

  // A base check outside a driver. Each end sends one change notice.
  const check = (db: Database, id: number) => {
    let ended = false;
    const p = baseBack(db, id)
      .then(() => nextRounds(db, id))
      .then((unread) => endParts(db, id, unread))
      .then((x) => {
        ended = x;
        return refreshBases(db, id);
      })
      .catch((e) => log(`Task ${id}: the base check failed: ${noUrl((e as Error).message)}`))
      .finally(() => {
        checking.delete(id);
        changed(id);
        if (ended) goNext(db, id);
      });
    checking.set(id, p);
    return p;
  };

  // spec.md section 6.18.4, Copy: before an update goes back to its preHeads, the uncommitted work goes to a patch of its step, and each
  // head that the reset drops gets a ref. The notes of the step name them. It throws when a copy fails, and the caller then resets nothing.
  // whole false: a paused merge or rebase staged files itself, so only the other changes count. Its unmerged files get their own patch:
  // git-apply(1) applies all of a patch or nothing, and an unmerged file does not fit the old head.
  async function keepWork(
    db: Database,
    id: number,
    part: number,
    trees: RepoTree[],
    step: number,
    pre: UpdateDetail["preHeads"],
    whole: boolean,
  ) {
    const paused = new Map<Worktree, Set<string>>();
    for (const { wt } of trees) if (wt && ((await inRebase(wt)) || (await inMerge(wt)))) paused.set(wt, new Set(await unmergedPaths(wt)));
    const file = patchFile(dataDir, db, id, step);
    const pick = (want: (e: StatusEntry, open: Set<string> | undefined) => boolean) => async (wt: Worktree) =>
      (await workEntries(wt)).filter((e) => want(e, paused.get(wt)));
    const c = await saveForUpdate(
      db,
      part,
      trees,
      file,
      pick((e, open) => whole || !open || (e.xy[1] !== " " && !open.has(e.path))),
      new Set(whole ? paused.keys() : []),
    );
    const none = new Set<string>();
    const conflicts = whole
      ? null
      : await saveWork(
          trees,
          file,
          none,
          pick((e, open) => open?.has(e.path) === true),
          true,
        );
    const refs: string[] = [];
    for (const { wt, row } of trees) {
      const h = wt && pre.find((x) => x.taskRepo === row.id);
      if (wt && h)
        refs.push(
          ...(await locked(wt.cache, () => keepHead(wt, id, h.head)).catch((e) => {
            throw copyFailed(e, wt.repo);
          })),
        );
    }
    const notes = [...c.notes, ...copyNotes({ patch: conflicts?.patch ?? null, moved: [] }, refs)];
    const d = stepDetailOf(db, step);
    if (notes.length) patchStep(db, step, { notes: [...d.notes, ...notes], aside: [...d.aside, ...c.aside] });
  }

  // spec.md section 6.18.4, Restart: an update that ran at the last stop (recoverTasks marked it), or whose abort failed (endUpdate). In
  // each repository its rebase or merge is aborted, and the repository goes back to its head before the update. A failure throws
  // UpdateStuck. The row stays open, so the next driver of the task tries again. AC-PRG331: commits by hand stop it before the first reset.
  async function recoverUpdates(db: Database, id: number) {
    const t = taskRow(db, id);
    for (const s of db.query(Q.restarts).all({ task: id }) as {
      id: number;
      part: number | null;
      item: string | null;
      detail_json: string;
    }[]) {
      const d = stepDetail.parse(JSON.parse(s.detail_json)).update;
      const part = parts(db, id).find((p) => p.id === s.part);
      const base = t && part ? baseOf(t, part) : null;
      if (d && t && part && base) {
        const heads = [...d.preHeads, ...d.postHeads];
        const known = new Map(d.preHeads.map((h) => [h.taskRepo, heads.filter((x) => x.taskRepo === h.taskRepo).map((x) => x.head)]));
        const hand = await handWork({ dataDir, db, task: id, ord: part.ord, branch: part.branch, rows: taskRepos(db, t), known });
        if (hand) {
          const again = s.item === RESTART_ITEM;
          const what = again ? "the new start of the part" : "the update";
          const why = `The app did not undo ${what} that stopped, because the folder ${hand.repo} has commits that the app did not make.`;
          if (hand.off)
            throw new HandStop(
              s.id,
              `${why} End the rebase or merge there, and put the commits that you want to keep on the branch ${part.branch}. Then click ${again ? '"Continue"' : '"Try again"'}.`,
              again,
            );
          // The branch is whole, so the commits stay, and the task records them as other commits by hand (AC-PRG45).
          patchStep(db, s.id, { update: { ...d, recovered: true }, notes: [...stepDetailOf(db, s.id).notes, why] });
          const clear = t.state === "ready" ? '"Leave it" in More' : '"Stop" in More, then "Continue"';
          const go = again ? '"Continue"' : part.kind === "spec" ? '"Try again"' : `${clear}, then ${recordClick(db, id)}`;
          throw new HandStop(s.id, `${why} The commits stay. Click ${go}.`, again);
        }
        try {
          const wt = await openWorktree({
            dataDir,
            db,
            project: t.project,
            repo: t.repo,
            task: id,
            ord: part.ord,
            branch: part.branch,
            base,
            step: s.id,
          });
          const all = await trees(db, t, part, wt);
          await keepWork(db, id, part.id, all, s.id, d.preHeads, true);
          // The rows moved to the new base only when the update reached its checks.
          const say = sayOn(db, s.id);
          if (d.postHeads.length) await restoreUpdate(db, { id, part, trees: all }, d.preHeads, say);
          else await resetToPre(all, d.preHeads, say);
          // The reset of "Start again" can remove the folder of a submodule that the start commit does not have.
          if (s.item === RESTART_ITEM) await resetToPre(await trees(db, t, part, wt), d.preHeads, say);
        } catch (e) {
          throw new UpdateStuck(s.id, noUrl((e as Error).message), s.item === RESTART_ITEM);
        }
        log(
          `Task ${id}: ${s.item === RESTART_ITEM ? "Start again" : "the update"} of step ${s.id} stopped at a restart. The repositories are back at their heads before it.`,
        );
      }
      if (d) patchStep(db, s.id, { update: { ...d, recovered: true } });
    }
  }

  // ps4-plan.md WP-3 (spec.md sections 6.18.1 and 6.18.2): the follow-up driver of one part. The route wrote the waiting follow-up row,
  // or the part of a reason runs on. The phase loop runs the follow-up with its gate and commit, and on a built part the own review too.
  // The app never reads the text of a send: it goes to Claude as "Your instructions" only. On an implementing part the loop ends after
  // the follow-up. In implementing, the build of the parts goes on after it (AC-B345).
  async function driveFollow(db: Database, id: number, partId: number, before: TaskBlocked | null) {
    // A Skip or Start again of the part runs now: the follow-up row waits for the next GO.
    if (!claim(id, partId)) {
      if (before && free(db, id)) setReason(db, id, before);
      changed(id);
      return;
    }
    let c: Ctx | null = null;
    let mine = true;
    try {
      await recoverUpdates(db, id);
      const t = taskRow(db, id) as TaskRow;
      const part = parts(db, id).find((p) => p.id === partId) as PartRow;
      c = await context(db, t, part, "instruct");
      c.phase = "idle";
      // Changes that an earlier stop or the red checks of the build left get the Continue rule first.
      await settle(db, t, part, c.trees);
      try {
        await phases(c, part.state === "implementing");
      } catch (e) {
        // ps4-plan.md section 2.6: a Hold ends the follow-up of its part only. The build of the other parts goes on.
        if (!(e instanceof Halt) || !onHold(db, partId) || stopping.has(id)) throw e;
      }
      leave(active, id, partId);
      mine = false;
      giveBack(db, id, (c.follow === null ? null : stepDetailOf(db, c.follow).instruct?.blockedBefore) ?? before);
      if (taskRow(db, id)?.state === "implementing" && free(db, id) && !stopping.has(id)) {
        // The driver becomes a build driver, so Stop sends STOP as for a build.
        modes.delete(id);
        await buildParts(db, id);
      }
      changed(id);
    } catch (e) {
      await endFollow(db, id, c, e, before);
    } finally {
      if (mine) leave(active, id, partId);
    }
  }

  // The end of a follow-up driver that did not finish (ps4-plan.md section 1 gap 13). A reason of the run stays: the run end sent WAIT.
  // A Stop (spec.md section 6.18.1) resets every repository to its last commit with the patch saved and restores the reason that the
  // task had before the follow-up. The patch holds kept work of the build too: the next run of the part reads it in
  // context/continue-diff.md. A Stop of a driver that ran no follow-up row gives back before and keeps the work. At the app stop an open
  // row stays for the restart recovery.
  async function endFollow(db: Database, id: number, c: Ctx | null, e: unknown, before: TaskBlocked | null) {
    // The follow-up of this driver: a row that waits or runs, or a row of the follow-up that this driver ran.
    const newest = c ? (db.query(Q.newestFollow).get({ part: c.part.id }) as { id: number; item: string } | null) : null;
    const f = newest && (isOpen(db, newest.id) || (c?.follow != null && newest.id >= c.follow)) ? newest : null;
    if (!stopping.has(id)) {
      if (f && !closing && isOpen(db, f.id)) endStep(db, f.id, "cancelled", { notes: ["The step did not start."] }, now());
      failed(db, id, e);
      changed(id);
      return;
    }
    try {
      if (c && f) await undo(c.trees, db, id, f.id);
    } catch (err) {
      failed(db, id, err);
      return;
    }
    if (!c || !f) {
      if (before) setReason(db, id, before);
      changed(id);
      return;
    }
    const info = stepDetailOf(db, f.id).instruct;
    // The items points and pushback repeat: a commit before the row is of an earlier follow-up.
    const committed = db.query(Q.committed).get({ part: c.part.id, item: f.item, after: f.id }) !== null;
    const text = committed
      ? "Stopped after the commit. The own review did not run."
      : info?.comments
        ? "Stopped. The app undid the work on the PR comments, so it wrote no Fixed-in draft."
        : info?.ci
          ? CI_STOPPED
          : info
            ? "Stopped. Your instructions changed nothing. The text is back in the box."
            : "Stopped. The fix changed nothing.";
    db.transaction(() => {
      if (isOpen(db, f.id)) endStep(db, f.id, "cancelled", {}, now());
      const d = stepDetailOf(db, f.id);
      // AC-B392: the undo removed the fixes, so no later commit may claim them.
      const k = info?.comments && !committed ? { ...info.comments, drafted: true } : info?.comments;
      if (!committed) revertAsks(db, id, c.part.id, c.follow ?? f.id, now());
      patchStep(db, f.id, {
        undone: !committed,
        ...(info && { instruct: { ...info, result: "stopped", committed, comments: k ?? null } }),
        notes: [...d.notes, text],
      });
      // A message of the build driver (WP-7) has no reason before it: before is the reason that Continue cleared.
      setReason(db, id, info?.blockedBefore ?? before ?? null);
    })();
    changed(id);
  }

  // spec.md sections 6.18.3 and 6.18.4: one update of a built part. row: its update step, which the route wrote. Each repository takes
  // its own picked base, deepest first: a rebase before the first push of a branch without merge commits, else a merge. A conflict goes to a resolve step. Any failure
  // before the checks aborts the update in every repository. The phase goes idle, updating, (resolving, updating)*, checking, idle
  // (part-session.md section 9.3.3). In implementing, the driver then builds the other parts, as driveFollow does. get-commits.md: with
  // updateFrom "branch" on the row, the source is the task branch on the server. Then the mark of a picked base stays.
  async function driveUpdate(db: Database, id: number, partId: number, row: number, before: TaskBlocked | null) {
    let c: Ctx | null = null;
    let pre: UpdateDetail["preHeads"] | null = null;
    let phase: "git" | "checks" | "review" = "git";
    const theirs = stepDetailOf(db, row).updateFrom === "branch";
    let label = taskRow(db, id)?.target_branch ?? "";
    let forked = false;
    try {
      // A base check of the Task view fetches into the same refs.
      await checking.get(id);
      await recoverUpdates(db, id);
      const t = taskRow(db, id) as TaskRow;
      let part = parts(db, id).find((p) => p.id === partId) as PartRow;
      if (theirs) label = part.branch;
      c = await context(db, t, part, "update");
      c.phase = "idle";
      send(c, { type: "UPDATE" });
      const ctx = c;
      // AC-PRG62: the pointer commit of the update would take a pointer by hand back.
      const behind = await pointerBack(db, part.id, c.trees, undefined, "Try again");
      if (behind) throw new UpdateAbort(behind.message);
      await undo(c.trees, db, id, lastBefore(db, part.id, row), row);
      refreshPlan(c);
      if (!c.who) throw new UpdateAbort("set user.name and user.email in your git config");
      const who = c.who;
      // spec.md section 6.20.10: a part whose lower part merged updates from the task base.
      const lower = lowerOf(db, t, part);
      const repos = updateRepos(db, t, updateBase(db, t, part));
      // A merged submodule takes no update, but it keeps its commit and its pointer until the pointer move.
      const merged = db.query(Q.mergedSubs).all({ part: part.id }) as { task_repo: number; pin: number }[];
      const pins = merged.filter((x) => x.pin);
      // Point and "Run the checks again" answer 409 while the reason of the stopped update waits. leaveReason works in ready only.
      const clear = t.state === "ready" ? '"Leave it" in More' : '"Stop" in More, then "Continue"';
      const again = theirs ? "Then get the commits again" : "Then update again";
      const point = `Click ${clear}, then "Point ${t.project}/${t.repo} at the merged commit". ${again}`;
      // pointerFor takes the commit of the base only when it holds the head of the merged submodule. pinned: the pointer move is open. The
      // server refuses that click while the branch has commits that the part does not have (AC-PRG96, AC-PRG231).
      const joinText = (sub: string, commit: string, path: string, base: string, parent: string, pinned: boolean) =>
        pinned && !theirs
          ? point
          : `In ${sub}, merge that commit with commit ${commit.slice(0, 12)}, and point ${path} in ${base} of ${parent} at the merge. ${again}`;
      const remoteOf = (project: string, repo: string) => review.taskRemote(project, repo);
      // The part below and this part both changed the submodule. The update takes the change of the part below when its PR merged and its
      // branch points at the merged commit.
      const belowText = (r: UpdateRepo, kid: RepoTree, commit: string) => {
        const at = { part: part.after_part, repo: kid.row.id };
        if (theirs || r.row.role !== "main") return "";
        const name = partNames(t.key, parts(db, id)).get(part.after_part as number)?.text ?? t.key;
        const pr = db.query(Q.belowPr).get({ ...at, head: commit }) as { state: string } | null;
        const row = db.query(Q.belowRow).get({ ...at, branch: r.base });
        // AC-LG64: after the merge, the submodule has the change of commit from its base branch.
        if (!row && pr)
          return `Click ${clear}. ${pr.state === "declined" ? "Reopen and merge" : "Merge"} the ${repoName(kid.row)} PR of ${name}. ${again}`;
        if (!row) return "";
        const { state, pointer_state } = row as { state: string; pointer_state: string | null };
        if (pointer_state === "merged_commit") return "";
        const verb = state === "declined" ? "Reopen and merge" : "Merge";
        const merge = state === "merged" ? "" : ` ${verb} the ${repoName(kid.row)} PR of ${name}.`;
        return `Click ${clear}.${merge} In ${name}, click "Point ${t.project}/${t.repo} at the merged commit". ${again}`;
      };
      // AC-LG65: a colleague points the parent at a commit of the base branch of the submodule. An update brings that commit into the
      // submodule, and the next "Get their commits" then takes the pointer.
      const baseText = async (kid: RepoTree, commit: string) => {
        if (!theirs || !(await headOnBase(id, kid, commit))) return "";
        const moved = dto(db, id).bases.filter((b) => b.newCommits > 0 || b.conflicted || b.changed);
        const from = baseLabel([kid.row.base_branch as string, ...moved.map((b) => b.branch)]);
        return `Click ${clear}, then "Update from ${from}", then "Get their commits".`;
      };
      const pinMoves: { repo: number; commit: string; onBase: boolean }[] = [];
      const changedIds = new Set([...repos.filter((r) => r.row.role !== "main").map((r) => r.row.id), ...pins.map((p) => p.task_repo)]);
      if (!theirs) label = baseLabel(repos.map((r) => r.base));
      // Step 1: the heads of every repository before any git command that changes one.
      const own = new Map(
        (db.query(Q.prBases).all({ part: part.id }) as { task_repo: number; base_commit: string }[]).map((r) => [
          r.task_repo,
          r.base_commit,
        ]),
      );
      const pushed = new Map(theirs ? repos.map((r) => [r.row.id, r.theirs?.pushed]) : []);
      pre = (await headsOf(c.trees, baseOf(t, part))).map((h) => ({
        ...h,
        partBase: own.get(h.taskRepo),
        baseChanged: repos.some((r) => r.row.id === h.taskRepo && r.picked),
        pushed: pushed.get(h.taskRepo),
      }));
      // AC-PRG50: the update writes the heads to the rows, so its row names the commits that the app did not make.
      patchStep(db, row, { update: updateDetail.parse({ repos: [], preHeads: pre }), foreign: await foreignRepos(db, part.id, c.trees) });
      // followGitlinks resets a submodule that the rows do not list as changed, so a commit that no row holds stops the update.
      const lost = (await unrecorded(db, part.id, c.trees)).find((x) => x.row.role !== "main" && !changedIds.has(x.row.id));
      if (lost) {
        const record = recordClick(db, id);
        throw new UpdateAbort(`${lost.full} has a commit that the task does not have yet. Click ${clear}, then ${record}. ${again}`);
      }
      // part-session.md section 2.13: the resolve runs fork the part session only when its guard holds now. A conflict stop moves HEAD.
      let joined = review.sessionGates.resolve && (await sessionOf(c, "resolve", false)).why === null;
      // Step 2: the fetched head of each base. A PR that Bitbucket reports with conflicts takes the update too.
      const conflicted = new Set(
        (taskDto(db, t).parts.find((x) => x.id === part.id)?.bases ?? []).filter((b) => b.conflicted).map((b) => b.taskRepo),
      );
      const plan = new Map<number, { newBaseHead: string; mode: "rebase" | "merge" }>();
      const baseHeads = new Map<number, string | null>();
      const commits = new Map<number, TheirCommitsDto>();
      // A spec part runs no checks and no setup. Its next update records the commits by hand (AC-PRG202).
      const record = part.kind === "spec" ? '"Try again"' : `${clear}, then ${recordClick(db, id)}`;
      for (const r of theirs ? repos : []) {
        guard(ctx);
        if (!r.theirs) continue;
        const { branch } = r.theirs;
        const remote = await review.taskRemote(r.project, r.repo);
        const at = { ...r, head: pre.find((h) => h.taskRepo === r.row.id)?.head ?? r.head };
        const servers = await remoteBranches(dataDir, remote, [r.base, branch]);
        const m = await checkBase(dataDir, id, at, remote, servers, () => ownCommits(db, part.id));
        // AC-PRG102, AC-PRG185: before the first merge of any repository.
        const odd = oddBranch(r, m, ctx.trees.find((x) => x.row.id === r.row.id)?.wt?.repo);
        if (odd) throw new UpdateAbort(`${odd} Then click ${record}`);
        // AC-PRG180: the user merged the commits in the folder, and the rows do not hold that merge yet. The update then only records it.
        const server = servers.get(branch);
        const has = server && !m.their && !(await baseIn(dataDir, r, server)) ? server : null;
        const head = m.theirs ? m.their : has;
        if (!head) continue;
        plan.set(r.row.id, { newBaseHead: head, mode: "merge" });
        baseHeads.set(r.row.id, m.fetched);
        if (m.theirs) commits.set(r.row.id, m.theirs);
      }
      for (const r of theirs ? [] : repos) {
        guard(ctx);
        const remote = await review.taskRemote(r.project, r.repo);
        const head = await fetchBase(dataDir, id, r, remote);
        // spec.md section 6.16.7: a picked base can be behind the old one, so its head is in the branch. The rebase still drops the
        // commits of the old base.
        if ((head !== r.baseCommit && !(await baseIn(dataDir, r, head))) || conflicted.has(r.row.id) || r.picked) {
          // AC-PRG133: a rebase needs a branch that the server does not have, because the app never force-pushes.
          const late = r.sent !== undefined && (await remoteBranches(dataDir, remote, r.sent)).has(r.sent);
          if (late && r.picked) throw new UpdateAbort(sentText(r.sent as string, `${r.project}/${r.repo}`, "update"));
          // AC-PRG184: git-rebase(1) drops merge commits, also the edits in them. HEAD can hold a merge by hand that no row has. A
          // merge commit of the base itself is no edit of this task (AC-PRG205).
          const wt = ctx.trees.find((x) => x.row.id === r.row.id)?.wt as Worktree;
          const joins = !!(await wtGit(wt, ["rev-list", "--merges", "--max-count=1", "HEAD", `^${r.baseCommit}`, `^${head}`])).trim();
          const run = joins && r.picked ? await ontoText(dataDir, id, r, part.branch, wt.repo) : null;
          if (run)
            throw new UpdateAbort(
              `the branch has a merge commit, and it starts from the old base branch. ${run} Then click ${record}${part.kind === "spec" ? "" : `. ${again}`}`,
            );
          // no-main-pr.md rule 10: a branch without a commit goes to the new base commit. A merge commit would look like a change.
          const at = pre.find((h) => h.taskRepo === r.row.id)?.head;
          const same = at === r.baseCommit && (await holds(wt, r.baseCommit, head));
          const merge = r.published || late || joins;
          // AC-PRG302: a merge writes only the files of the end, so an old name of the branch does no harm.
          const old = same || merge ? null : await replayTwin(wt, r.baseCommit, head);
          if (old && r.picked && (await ontoText(dataDir, id, r, part.branch, wt.repo)))
            throw new UpdateAbort(
              `an earlier commit of the branch has ${old[0]}, and ${r.base} has ${old[1]}. This disk can hold only one of them. In the folder ${wt.repo}, run git reset --soft ${r.baseCommit.slice(0, 12)} and commit, so the branch has one commit. ${again}`,
            );
          plan.set(r.row.id, { newBaseHead: head, mode: !same && (merge || old) ? "merge" : "rebase" });
        }
      }
      if (!plan.size) throw new UpdateAbort(theirs ? NOTHING_NEW : `${label} has no new commits`);
      if (!theirs) label = baseLabel(repos.filter((r) => plan.has(r.row.id)).map((r) => r.base));
      const from = (r: UpdateRepo) => (theirs ? label : r.base);
      // AC-PRG182: no pointer commit can bring the submodule back.
      const removed = (r: UpdateRepo, path: string) =>
        new UpdateAbort(
          `${theirs ? "a colleague" : r.base} removed the submodule ${path} of ${repoName(r)}, which this task changed. Decide with your team which of the two stays`,
        );
      patchStep(db, row, {
        update: updateDetail.parse({
          repos: repos.flatMap((r) => {
            const p = plan.get(r.row.id);
            return p ? [{ taskRepo: r.row.id, base: from(r), ...p }] : [];
          }),
          preHeads: pre,
        }),
      });
      let stops = 0;
      let resolved = false;
      const versions: string[] = [];
      // AC-PRG59: a commit by hand can come after the heads above, while the app reads the servers or a resolve step runs. The row names its
      // repository, so nothing takes it for a commit of the app. seen: the head that the app knows of each repository.
      const heads = pre;
      const seen = new Map(heads.map((h) => [h.taskRepo, h.head]));
      const byHand = async (tree: RepoTree, head: string) => {
        if (seen.get(tree.row.id) === head) return;
        const { foreign } = stepDetailOf(db, row);
        patchStep(db, row, { foreign: [...new Set([...foreign, repoLabel(tree.row)])] });
        const back = await pointerBack(db, partId, ctx.trees, tree, "Try again");
        if (back) throw new UpdateAbort(back.message);
      };
      for (const r of repos) {
        const tree = ctx.trees.find((x) => x.row.id === r.row.id);
        if (!tree?.wt) throw new UpdateAbort(`${repoName(r)} has no worktree`);
        const wt = tree.wt;
        const p = plan.get(r.row.id);
        if (p) guard(ctx);
        const merges =
          p && theirs
            ? [{ head: p.newBaseHead, message: `${ctx.label}: merge the commits of ${label} on the server`, ff: true }]
            : p?.mode === "merge" && lower && r.row.role === "main"
              ? await lowerMerges(ctx, r, lower, p.newBaseHead, row)
              : null;
        // An abort goes back to the commit by hand. A paused rebase leaves HEAD off the branch, so keepWork would not see that commit.
        const at = await headOf(wt);
        const own = heads.find((h) => h.taskRepo === r.row.id);
        if (own && own.head !== at) {
          own.head = at;
          patchStep(db, row, { update: { ...(stepDetailOf(db, row).update as UpdateDetail), preHeads: heads } });
        }
        await byHand(tree, at);
        // A commit by hand in a merged submodule goes out with no PR. The parent keeps its pointer, unless the base branch on the server
        // holds that commit.
        const target = async (kid: RepoTree) => {
          const head = await headOf(kid.wt as Worktree);
          if (!pins.some((x) => x.task_repo === kid.row.id)) return head;
          const old = await gitlinkAt(wt, at, kid.row.path as string);
          return !old || old === head || (await headOnBase(id, kid, head)) ? head : old;
        };
        const mergedKids = ctx.trees.filter((x) => x.row.parent === tree.row.id && x.wt && merged.some((m) => m.task_repo === x.row.id));
        const pointerOf = (kid: RepoTree) => gitlinkAt(wt, p?.newBaseHead ?? r.baseCommit, kid.row.path as string);
        // git compares two pointers only when the submodule has both commits.
        for (const kid of mergedKids) {
          const want = p && (await pointerOf(kid));
          if (want) await fetchSub(dataDir, id, ctx.trees, kid, want, remoteOf);
        }
        if (p) {
          // A branch by hand can start from a newer base than the base commit. The rebase then replays no commit of the base.
          const baseCommit = p.mode === "rebase" ? await baseAfter(wt, r.baseCommit, "HEAD", p.newBaseHead) : r.baseCommit;
          const o = { ...p, baseCommit, key: ctx.label, base: r.base, full: tree.full };
          let n = 0;
          const notes: SideNotes = new Map();
          const met: string[] = [];
          const hand = async (commit: string, e: Error) => {
            if (e instanceof CaseTwin) throw await e.way(commit, repoSettings(db, t.project, t.repo).shellMode !== "allowlist", again);
            throw new UpdateAbort(
              `${e.message.replace(/([^.?!])$/, "$1.")} To merge by hand, run git merge ${commit.slice(0, 12)} in the folder ${wt.repo}, solve the conflicts, and commit. Then click ${record}`,
            );
          };
          for (const m of merges ?? [null]) {
            // A merge whose commit the branch holds is skipped (spec.md section 6.20.10 step 3c).
            if (m && (await holds(wt, m.head))) continue;
            const at = m ? { newBaseHead: m.head, mode: "merge" as const } : p;
            const lost = (e: unknown) => {
              if (!(e instanceof SideLost)) throw e;
              return hand(at.newBaseHead, e);
            };
            let stop = await (m ? mergeInto(wt, { ...m, full: tree.full }, who) : startUpdate(wt, o, who)).catch(lost);
            while (stop) {
              guard(ctx);
              if (++n > RESOLVE_STOPS) throw new UpdateAbort(`more than ${RESOLVE_STOPS} conflict stops in ${repoName(r)}`);
              const links = new Map<string, string>();
              for (const g of stop.gitlinks) {
                const theirPin = await gitlinkAt(wt, at.newBaseHead, g);
                if (!theirPin) throw removed(r, g);
                const kid = ctx.trees.find((x) => x.row.parent === tree.row.id && x.row.path === g);
                if (!kid?.wt)
                  throw new UpdateAbort(`The update changes ${tree.full ? `${tree.full}/${g}` : g}, which the task cannot edit`);
                const parent = { wt, name: repoName(r), base: from(r), newBaseHead: at.newBaseHead };
                const head = await target(kid);
                const isMerged = mergedKids.includes(kid);
                const pinned = pins.some((x) => x.task_repo === kid.row.id);
                const sub = {
                  path: g,
                  name: repoName(kid.row),
                  cache: kid.wt.cache,
                  head,
                  merged: isMerged,
                  next: isMerged
                    ? joinText(repoName(kid.row), head, g, parent.base, parent.name, pinned)
                    : belowText(r, kid, theirPin) || ((await holds(kid.wt, theirPin, head)) ? "" : await baseText(kid, theirPin)),
                };
                links.set(g, await pointerFor(dataDir, parent, sub));
              }
              if (stop.files.length) {
                send(ctx, { type: "CONFLICT" });
                forked ||= joined;
                const got = await resolveConflicts(ctx, tree, r, at, stop.files, row, joined, notes, commits.get(r.row.id)).catch((e) => {
                  if (!(e instanceof (theirs ? UpdateAbort : SideLost))) throw e;
                  return hand(at.newBaseHead, e);
                });
                joined = got;
                met.push(...stop.files.map((f) => f.path));
                send(ctx, { type: "RUN_DONE" });
                resolved = true;
              }
              stop = await continueUpdate(wt, at.mode, tree.full, links, who, baseCommit).catch(lost);
            }
          }
          // AC-PRG285: the second name can also come without a conflict. Each file of the task counts. A pair that only the other side brings is
          // not of the task.
          const ours = await wtGit(wt, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=AM", p.newBaseHead, "HEAD"]);
          await refuseCaseTwin(wt, [...met, ...ours.split("\0").filter(Boolean)], tree.full, at).catch((e) => {
            if (!(e instanceof SideLost)) throw e;
            return hand(p.newBaseHead, e);
          });
          versions.push(...(await finalNotes(wt, notes, (x) => (tree.full ? `${tree.full}/${x}` : x))));
          stops += n;
          patchStep(db, row, { update: { ...(stepDetailOf(db, row).update as UpdateDetail), stops, resolved } });
        }
        // AC-PRG104: commitPointer below would take a pointer of a colleague back that the submodule does not hold.
        const newKids = ctx.trees.filter(
          (x) => theirs && p && x.row.parent === tree.row.id && changedIds.has(x.row.id) && !mergedKids.includes(x),
        );
        for (const kid of newKids) {
          const path = kid.row.path as string;
          const now = await gitlinkAt(wt, "HEAD", path);
          if (!now || now === (await gitlinkAt(wt, at, path)) || (await holds(kid.wt as Worktree, now))) continue;
          const name = repoName(kid.row);
          const known = await fetchSub(dataDir, id, ctx.trees, kid, now, remoteOf);
          const viaBase = known && (await baseText(kid, now));
          if (viaBase) throw new UpdateAbort(pointerText(repoName(r), label, path, name, viaBase));
          const go = known
            ? `In the folder ${kid.wt?.repo}, merge commit ${now.slice(0, 12)}, then try again`
            : `No branch of ${name} on the server has commit ${now.slice(0, 12)}. Ask its author to push it, then try again`;
          throw new UpdateAbort(pointerText(repoName(r), label, path, name, go));
        }
        // The parent never goes back behind the pointer of its base. A merged submodule then follows the pointer, as after the click.
        for (const kid of mergedKids) {
          const kwt = kid.wt as Worktree;
          const path = kid.row.path as string;
          const now = await gitlinkAt(wt, "HEAD", path);
          if (!now || !pins.some((x) => x.task_repo === kid.row.id)) continue;
          const [old, want, mine, head] = [await gitlinkAt(wt, at, path), await pointerOf(kid), await target(kid), await headOf(kwt)];
          const to = (await holds(kwt, mine, now)) ? now : mine;
          const next = joinText(repoName(kid.row), mine, path, from(r), repoName(r), true);
          const apart = () => new UpdateAbort(pointerText(repoName(r), from(r), path, repoName(kid.row), next));
          // git took the pointer of the base, and the submodule holds another line of commits.
          if (to !== now && now !== old && !(await holds(kwt, now, to))) throw apart();
          await commitPointer(wt, path, to, `${ctx.label}: point ${path} at the merged commit`, who, TRY_AGAIN);
          // The base points at the task commit itself: only a fast-forward merge of the PR makes that the merged commit.
          if (to === old && to !== want) continue;
          const onBase = await headOnBase(id, kid, to, to === old);
          if (to === old && !onBase) continue;
          if (await holds(kwt, head, to)) {
            await byHand(kid, head);
            changedIds.delete(kid.row.id);
            pinMoves.push({ repo: kid.row.id, commit: to, onBase });
          } else if (!(await holds(kwt, to))) throw apart();
        }
        // spec.md section 6.18.3, Pointer: the gitlink of each changed submodule moves to its updated head.
        for (const kid of ctx.trees.filter(
          (x) => x.row.parent === tree.row.id && changedIds.has(x.row.id) && !mergedKids.includes(x) && x.wt && x.row.path,
        )) {
          const path = kid.row.path as string;
          if ((await gitlinkAt(wt, at, path)) && !(await gitlinkAt(wt, "HEAD", path))) throw removed(r, path);
          await commitPointer(wt, path, await target(kid), `${ctx.label}: point ${path} at the updated task branch`, who, TRY_AGAIN);
        }
        seen.set(r.row.id, await headOf(wt));
      }
      const followed = await followGitlinks(
        dataDir,
        id,
        ctx.trees,
        changedIds,
        remoteOf,
        async (tree, commit) => {
          const notes = await keepSub(tree, commit);
          if (notes.length) patchStep(db, row, { notes: [...stepDetailOf(db, row).notes, ...notes] });
        },
        sayOn(db, row),
        theirs ? `The new ${label}` : undefined,
      );
      const post = (await headsOf(ctx.trees, null)).map(({ taskRepo, head }) => ({ taskRepo, head }));
      for (const tree of ctx.trees) {
        const head = post.find((h) => h.taskRepo === tree.row.id)?.head;
        if (head && (tree.row.role === "main" || changedIds.has(tree.row.id))) await byHand(tree, head);
      }
      // Step 5: base_commit moves to the new base head, and the heads move to the new commits. AC-PRG100: the commit that the update took
      // from the task branch is the lease of the next push.
      await keepStarts(db, id);
      const bases = new Map<number, string>();
      for (const r of repos) {
        const p = plan.get(r.row.id);
        const { wt } = ctx.trees.find((x) => x.row.id === r.row.id) as RepoTree;
        const head = post.find((h) => h.taskRepo === r.row.id)?.head as string;
        if (p)
          bases.set(
            r.row.id,
            theirs ? await baseAfter(wt as Worktree, r.baseCommit, head, baseHeads.get(r.row.id) ?? null) : p.newBaseHead,
          );
      }
      db.transaction(() => {
        for (const r of repos) {
          const p = plan.get(r.row.id);
          const base = bases.get(r.row.id);
          const head = post.find((h) => h.taskRepo === r.row.id)?.head as string;
          if (p && !theirs) db.query(Q.baseTaken).run({ part: part.id, repo: r.row.id });
          if (base) setBase(db, id, part, r, base, head);
          if (r.row.role === "main") db.query(Q.partHead).run({ id: part.id, head, now: now() });
          else if (!base) db.query(Q.prBase).run({ part: part.id, repo: r.row.id, base: r.baseCommit, head });
          if (p && theirs) setPushed(db, part.id, r.row, p.newBaseHead);
          // afterTakenBack (implement.ts) reads it.
          else if (p?.mode === "merge" && head !== pre?.find((h) => h.taskRepo === r.row.id)?.head) addOwnCommit(db, part.id, head);
        }
        // AC-PRG110: the guard G16 of the PR grant reads this row.
        const got = theirs ? repos.filter((r) => plan.has(r.row.id)).map((r) => repoLabel(r.row)) : [];
        if (got.length) patchStep(db, row, { foreign: [...new Set([...stepDetailOf(db, row).foreign, ...got])] });
        for (const f of followed) {
          db.query(Q.repoPin).run({ id: f.row.id, pinned: f.commit, base: f.commit });
          // undoTarget compares this row with the head after the update.
          db.query(Q.pinMoved).run({ part: part.id, repo: f.row.id, commit: f.commit, onBase: 0 });
        }
        for (const m of pinMoves) {
          db.query(Q.repoPin).run({ id: m.repo, pinned: m.commit, base: m.commit });
          db.query(Q.pinMoved).run({ part: part.id, repo: m.repo, commit: m.commit, onBase: m.onBase ? 1 : 0 });
        }
        patchStep(db, row, { update: { ...(stepDetailOf(db, row).update as UpdateDetail), postHeads: post, stops, resolved } });
        // part-session.md section 2.13: the transcript of a session resolve knows the new heads. A clean update moves no session head.
        if (resolved && joined) moveHeads(db, part.id, post, now());
      })();
      send(ctx, { type: "CLEAN" });
      phase = "checks";
      part = parts(db, id).find((x) => x.id === partId) as PartRow;
      c = await context(db, taskRow(db, id) as TaskRow, part, "update");
      c.phase = ctx.phase;
      await countLines(c);
      // spec-pr-path.md section 3.4: a spec part runs no setup and no command, so its update is green.
      const spec = part.kind === "spec";
      // fix-setup-checks.md section 4.2: the reset at the update start drops a setup mark whose setup changed a tracked path, so setup
      // runs again before the checks. A red setup keeps the update with its own reason, as red checks do.
      try {
        if (!spec) await setup(c);
      } catch (e) {
        if (!(e instanceof Halt) || !c.waited) throw e;
      }
      // spec.md section 6.18.3, Checks (Q56): red keeps the update and waits for the user. No fix step runs before Continue (Q-SM6).
      const k = c.waited || spec ? null : await checks(c, itemOf(db, row));
      const green = spec || k?.green === true;
      send(c, green ? { type: "CHECKS_GREEN" } : { type: "CHECKS_RED" }, { afterUpdate: true });
      db.transaction(() => {
        for (const note of versions) sayOn(db, row)(note);
        endStep(db, row, "ok", { notes: stepDetailOf(db, row).notes }, now());
        patchStep(db, row, { update: { ...(stepDetailOf(db, row).update as UpdateDetail), result: green ? "green" : "red" } });
        if (k && !k.green)
          setReason(db, id, {
            kind: "red",
            cause: "update",
            step: k.step,
            text: `Needs you: the tests fail ${theirs ? `with the new commits of ${label}` : `after the update from ${label}`}.`,
          });
      })();
      // spec-pr-path.md SP-4: other parts from the target hold the code parts. Continue cannot take them (formOf).
      if (spec && !(await syncPlan(c, true)))
        setReason(db, id, { kind: "error", cause: "plan_parts", step: row, part: part.id, text: planMovedText(label, c.t.key) });
      changed(id);
      // Q57: Claude wrote code in a resolve step, so the own review runs. AC-PRG107: also after commits of other people. A spec part has no
      // own review.
      phase = "review";
      if (green && (resolved || theirs) && !spec) await ownReview(c);
      // AC-WAR50: before the next part, whose start would find the same base branch and store a reason without the part of the click.
      giveBack(db, id, before);
      if (taskRow(db, id)?.state === "implementing" && free(db, id) && !stopping.has(id)) {
        modes.delete(id);
        await buildParts(db, id);
      }
    } catch (e) {
      await endUpdate(db, id, row, c, pre, label, phase, e, forked);
    }
  }

  // One resolve step (spec.md section 6.18.4): context/conflicts.md, the path check against the unmerged paths of this stop, and the
  // marker check. Its changes go to patches/<step>.patch. A question, a changed path without a conflict, a remaining marker, or a failed
  // run aborts the update, and so does stageResolved. fork: the session guard held at the update start (part-session.md section 2.13), so
  // the run forks the newest kept transcript; an earlier resolve run of the update replaced it. theirs: the commits that "Get their
  // commits" merges, absent for a base (AC-PRG171). Returns whether the run forked the session. notes: of the stops
  // before in this repository, for stageResolved.
  async function resolveConflicts(
    c: Ctx,
    tree: RepoTree,
    r: UpdateRepo,
    p: { newBaseHead: string; mode: "rebase" | "merge" },
    files: Conflict[],
    row: number,
    fork: boolean,
    notes: SideNotes,
    theirs?: TheirCommitsDto,
  ): Promise<boolean> {
    const wt = tree.wt as Worktree;
    const paths = files.map((f) => f.path);
    const item = itemOf(c.db, row);
    const at = (x: string) => (tree.full ? `${tree.full}/${x}` : x);
    const base = (theirs && r.theirs?.branch) || r.base;
    const file = conflictsFile({ name: repoName(r), full: tree.full, base, newBaseHead: p.newBaseHead, mode: p.mode, files, theirs });
    const before = await resolveSnapshot(c.trees, tree);
    const run = async (kept: string | null) => {
      const rrow = insertStep(
        c.db,
        { task: c.id, part: c.part.id, kind: "resolve", item, attempt: nextAttempt(c, "resolve", item), state: "waiting" },
        now(),
      );
      patchStep(c.db, rrow, { resolve: { taskRepo: tree.row.id, paths } });
      const session = kept ? { ...(await sessionOf(c, "resolve", false)), resume: kept, why: null } : null;
      const { r: o } = await runStep(c, "resolve", item, {
        allow: [],
        step: (a) => partStepFile(c.plan, c.plan.parts, "resolve", a),
        failure: file,
        row: rrow,
        resolveCheck: (context, ignored) => resolveProblems(c.trees, tree, paths, before, context, ignored),
        session,
        ...(theirs && { theirs: true as const }),
      });
      return o;
    };
    let kept = (fork && partSession(c.db, c.part.id)?.file) || null;
    let out = await run(kept);
    // part-session.md section 2.2: a fork that failed before any tool call runs once more with no session.
    if (out && kept && !out.result && out.resumed && out.events === 0 && out.kind !== "usage_limit") {
      patchStep(c.db, out.step, { notes: [...stepDetailOf(c.db, out.step).notes, RESUME_FAILED] });
      kept = null;
      out = await run(null);
    }
    if (out) {
      const saved = await savePatch(wt, patchFile(dataDir, c.db, c.id, out.step), paths, true).catch(() => null);
      if (saved) patchStep(c.db, out.step, { patch: basename(saved) });
    }
    if (!out) throw new Halt();
    if (!out.result) {
      // git-deny.md fix F: the app restored the git state. The abort resets every repository.
      if (out.moved.length) throw new UpdateAbort(`${movedReason(out.moved)}.${keptLine(out.backups)}`);
      const bad = out.problems[0];
      if (bad) throw new UpdateAbort(`${bad.path} changed while Claude resolved the conflicts, and it has no conflict`);
      throw new StepFailed(out.text ?? "The resolve step failed.");
    }
    const q = asksOf(out.result).blocking[0];
    if (q) throw new UpdateAbort(`Claude could not resolve ${at(paths[0] as string)}: ${oneLine(q.text).replace(/\.$/, "")}`);
    const left = await markerLeft(wt, files);
    if (left) throw new UpdateAbort(`conflict markers remain in ${at(left)}`);
    await stageResolved(wt, files, theirs ? "a colleague" : base, at, out.result.deletedFiles, notes);
    return kept !== null;
  }

  // spec.md section 6.20.10 step 3: the merges of a pushed part whose lower part merged, into the main repository. A merge commit or a
  // fast-forward takes the plain merge. A squash that passes the squash check takes A_final (step a), then the base before S, S with
  // `-s ours`, and the rest of the base (step c). Any other merge takes the plain merge (step d), and the update step says why.
  async function lowerMerges(c: Ctx, r: UpdateRepo, lower: LowerPart, m1: string, row: number) {
    const into = `${c.label}: merge ${r.base} into ${c.part.branch}`;
    const plain = [{ head: m1, message: into }];
    let merged: Awaited<ReturnType<typeof lowerMerge>>;
    try {
      merged = await lowerMerge(dataDir, c.wt.cache, lower.aFinal, m1, mergeCommitOf(c.t, lower));
    } catch (e) {
      throw new UpdateAbort(`the app cannot read the merge of ${lower.name}: ${noUrl((e as Error).message)}`);
    }
    setLowerHow(c.db, c.part.id, merged.how);
    if (merged.how === "merge") return plain;
    if (merged.s && merged.parent && lower.aFinal)
      return [
        { head: lower.aFinal, message: `${c.label}: merge ${lower.branch} into ${c.part.branch}` },
        { head: merged.parent, message: into },
        { head: merged.s, message: `${c.label}: record the squash merge of ${lower.branch}`, ours: true },
        { head: m1, message: into },
      ];
    const why = `Bitbucket merged ${lower.name} in a way that the app cannot match. The update merges ${r.base}, and conflicts can come up.`;
    patchStep(c.db, row, { notes: [...stepDetailOf(c.db, row).notes, why] });
    return plain;
  }

  const setPushed = (db: Database, part: number, row: Pick<TaskRepoRow, "id" | "role">, pushed: string) => {
    if (row.role === "main") db.query(Q.partPushed).run({ part, pushed });
    else db.query(Q.prPushed).run({ part, repo: row.id, pushed });
  };

  // add-repo.md WAR-6: a part of an older version has no start row, and startOf then reads the commit of the shared row that its branch
  // holds. So the app stores that commit before an update or an Undo moves the row. A part without the branch starts later.
  async function keepStarts(db: Database, id: number) {
    for (const row of taskRepos(db, taskRow(db, id) as TaskRow)) {
      if (row.role !== "added" || !row.project || !row.repo || !row.base_commit) continue;
      const cache = cachePath(longPath(dataDir), { project: row.project, repo: row.repo, id });
      for (const p of parts(db, id)) {
        if (p.adopted !== 0 || !liveState(p.state) || partStart(db, p.id, row.id)) continue;
        const at = await oldStart(db, row, (c) => mergeBase(dataDir, cache, `refs/heads/${p.branch}`, ...c)).catch(() => null);
        if (at && !partStart(db, p.id, row.id)) savePartStart(db, p.id, row.id, at);
      }
    }
  }

  // Resets every repository to its head before the update and restores the base, head, pushed, and pinned commits of the rows.
  async function restoreUpdate(db: Database, c: Pick<Ctx, "id" | "part" | "trees">, pre: UpdateDetail["preHeads"], say: Say) {
    await resetToPre(c.trees, pre, say);
    await keepStarts(db, c.id);
    db.transaction(() => {
      for (const h of pre) {
        const tree = c.trees.find((x) => x.row.id === h.taskRepo);
        if (!tree) continue;
        if (h.baseChanged) db.query(Q.baseBack).run({ part: c.part.id, repo: h.taskRepo });
        if (h.pushed) setPushed(db, c.part.id, tree.row, h.pushed);
        if (tree.row.role === "main") {
          if (h.baseCommit && c.part.base_commit !== null) db.query(Q.partBase).run({ id: c.part.id, base: h.baseCommit, now: now() });
          else if (h.baseCommit) {
            db.query(Q.baseCommit).run({ id: c.id, base: h.baseCommit });
            if (h.taskRepo) db.query(Q.repoBase).run({ id: h.taskRepo, base: h.baseCommit });
          }
          db.query(Q.partHead).run({ id: c.part.id, head: h.head, now: now() });
        } else {
          db.query(Q.repoPin).run({ id: h.taskRepo, pinned: h.pinned, base: h.baseCommit });
          const base = h.partBase ?? h.baseCommit;
          db.query(Q.pinBack).run({ part: c.part.id, repo: h.taskRepo, head: h.head, base });
          db.query(Q.prHead).run({ part: c.part.id, repo: h.taskRepo, head: h.head });
          if (base) db.query(Q.prBase).run({ part: c.part.id, repo: h.taskRepo, base, head: h.head });
        }
      }
    })();
  }

  // The end of an update that did not finish (spec.md section 6.18.4, Abort). Before the checks, and on a Stop during the checks, every
  // repository goes back to its head before the update, and the reason "update" says why. A reason of the own review after a resolve
  // step stays (part-session.md section 9.3.4, Q-SM1). The phase ends before the reason write: WAIT, or STOPPED for a Stop. forked: a
  // resolve run forked the session, so the kept transcript holds a resolve that the abort undoes. A merge stop leaves HEAD as it was, so
  // the guard cannot see it. The transcript goes, as after a git state change (part-session.md section 2.2, guard rule 4). An abort that
  // fails, also because the copy of the work failed, resets nothing more: the step gets the result restart, so recoverUpdates tries it
  // again when the next driver starts.
  async function endUpdate(
    db: Database,
    id: number,
    row: number,
    c: Ctx | null,
    pre: UpdateDetail["preHeads"] | null,
    label: string,
    phase: "git" | "checks" | "review",
    e: unknown,
    forked: boolean,
  ) {
    const stopped = stopping.has(id);
    if (c?.phase && c.phase !== "idle" && (phase !== "review" || e instanceof Halt))
      send(c, { type: (phase === "review" ? !c.waited : stopped) ? "STOPPED" : "WAIT" });
    if (phase === "review") {
      failed(db, id, e);
      changed(id);
      return;
    }
    const end = (x: string) => (/[?!]$/.test(x) ? "" : ".");
    let stuck = e instanceof UpdateStuck;
    let why = (
      e instanceof UpdateAbort
        ? e.message
        : stopped
          ? "you stopped it"
          : e instanceof StepFailed
            ? e.text
            : e instanceof Halt
              ? (blockedOf(taskRow(db, id) as TaskRow)?.text ?? "the update could not go on")
              : `the app could not update: ${noUrl((e as Error).message)}`
    ).replace(/\.$/, "");
    try {
      if (c && pre) {
        await keepWork(db, id, c.part.id, c.trees, row, pre, false);
        if (phase === "checks") await restoreUpdate(db, c, pre, sayOn(db, row));
        else await resetToPre(c.trees, pre, sayOn(db, row));
      }
    } catch (err) {
      stuck = true;
      why = `${why}${end(why)} ${noUrl((err as Error).message)}`.replace(/\.$/, "");
      log(`Task ${id}: could not abort the update of step ${row}: ${why}`);
    }
    db.transaction(() => {
      if (isOpen(db, row)) endStep(db, row, "failed", { notes: [...stepDetailOf(db, row).notes, why] }, now());
      if (forked && c) dropSessions(db, { part: c.part.id });
      const d = stepDetailOf(db, row).update;
      if (d) patchStep(db, row, { update: { ...d, result: stuck && pre ? "restart" : "aborted", reason: why } });
      const then = e instanceof HandStop ? "" : ` ${stuck ? TRY_AGAIN : "The branch is as it was."}`;
      const what = fromOf(db, row) ? `The app did not get the commits of ${label}` : `The update from ${label} stopped`;
      setReason(db, id, { kind: "update", step: row, text: `${what}: ${why}${end(why)}${then}` });
    })();
    const t = taskRow(db, id);
    const part = c && parts(db, id).find((p) => p.id === c.part.id);
    if (phase === "checks" && t && part) await countLines(await context(db, t, part, "update")).catch(() => undefined);
    changed(id);
  }

  // part-session.md section 9.4: the 409 of Continue on a reason whose own form comes first.
  const formOf = (db: Database, id: number, b: TaskBlocked | null) =>
    b?.kind === "spec_change"
      ? "Accept or reject the change to the plan first."
      : b?.kind === "allow"
        ? "Pick a choice for each command first."
        : b?.kind === "command"
          ? "Approve or discard each command change first."
          : b?.kind === "repo"
            ? "Add or refuse the repository first."
            : b?.kind === "question" && (db.query(Q.openLoop).all({ task: id }) as unknown[]).length
              ? "Answer the question first."
              : b?.kind === "error" && b.cause === "plan_parts"
                ? parts(db, id).find((p) => p.id === b.part)?.state === "merged"
                  ? PLAN_MERGED_GO
                  : PLAN_MOVED_GO
                : null;

  // spec.md section 6.18.2: a reason that the newest send left gives back the reason of the task before the send, once. Else the reason
  // clears. The next driver applies the Continue rule to the changes of the step first (settle). first: a write in the same transaction.
  function restore(db: Database, t: TaskRow, b: TaskBlocked, first?: () => void): TaskResult {
    const last = db.query(Q.lastBuilt).get({ task: t.id }) as { id: number; kind: string } | null;
    const info = last?.kind === "instruct" ? stepDetailOf(db, last.id).instruct : null;
    const before = info?.result === null && JSON.stringify(info.blockedBefore) !== JSON.stringify(b) ? info.blockedBefore : null;
    db.transaction(() => {
      first?.();
      setBlocked(db, { task: t.id, version: t.version }, before, now());
      if (last && info && before) patchStep(db, last.id, { instruct: { ...info, blockedBefore: null } });
    })();
    changed(t.id);
    return { status: 200, task: dto(db, t.id) };
  }

  // ps4-plan.md section 4, option leave (part-session.md section 9.4 rule 9): it replaces Dismiss in ready, also for the reason update.
  function leaveReason(db: Database, t: TaskRow, b: TaskBlocked | null): TaskResult {
    if (t.state !== "ready") return conflict(db, t.id, "Leave works only in ready.");
    const form = formOf(db, t.id, b);
    if (form) return conflict(db, t.id, form);
    return b ? restore(db, t, b) : conflict(db, t.id, TASK_STATE_TEXT.ready);
  }

  // ps5-plan.md D3: option without is "Go on without these fixes" of the reason blocker. The guard review reads the own reviews after the
  // newest work commit. Each must-fix point of them gets skipFix, in the transaction of the reason clear. So GO starts no review round,
  // and "Fix these too" lists the points. In implementing, the part goes on as after Continue. In ready, the reason before the follow-up
  // comes back, as leave does.
  function withoutFixes(db: Database, t: TaskRow, b: TaskBlocked | null): TaskResult {
    if (t.state !== "implementing" && t.state !== "ready") return conflict(db, t.id, TASK_STATE_TEXT[t.state]);
    const part = b?.kind === "blocker" ? partOf(db, b) : null;
    if (!b || part === null) return conflict(db, t.id, NO_POINTS);
    const skip = () => {
      for (const run of reviewsAfterWork(db, part) ?? [])
        for (const x of db.query(Q.livePoints).all({ run }) as { id: number; payload_json: string }[])
          if (mustFixPoint(JSON.parse(x.payload_json) as FindingPayload)) db.query(Q.skipFix).run({ id: x.id });
    };
    if (t.state === "ready") return restore(db, t, b, skip);
    goOnReason(db, t, b, true, skip);
    return { status: 200, task: dto(db, t.id) };
  }

  // A reason in CHECK_STOPS that names its step.
  const checkStop = (b: TaskBlocked | null): b is TaskBlocked & { step: number } =>
    !!b && b.step !== null && (CHECK_STOPS as readonly string[]).includes(b.cause ? `${b.kind}/${b.cause}` : b.kind);

  // ps5-plan.md D2 and section 5: option setup is "Run setup again" of a part (build-redesign.md Q6). The setup mark of the part goes,
  // so the next GO of the part runs setup first. A red setup of the part left no mark, so its reason takes Continue. A check stop of the
  // part whose check row has a command that setup can make and that was not found (setupMissing) takes Continue too, and the checks
  // after setup start no fix run. Any other reason comes first. The refusals are those of the old route /parts/:part/setup.
  function setupAgainOf(db: Database, t: TaskRow, partId: number): TaskResult {
    const id = t.id;
    if (t.state !== "implementing" && t.state !== "ready") return conflict(db, id, TASK_STATE_TEXT[t.state]);
    if (drivers.has(id) || closing) return conflict(db, id, WORKING);
    const part = parts(db, id).find((p) => p.id === partId);
    if (!part) return { status: 404, error: "Part not found." };
    if (!WORKTREE.has(part.state) || part.adopted) return conflict(db, id, "This part has no worktree.");
    const inside = inLower(db, t, part);
    if (inside) return conflict(db, id, inside);
    if (!taskCommands(db, id).some((x) => x.kind === "setup")) return conflict(db, id, "This task has no setup command.");
    // spec.md section 6.25.5: a part with a waiting reason or on hold acts on that reason first.
    if (part.blocked_json !== null) return conflict(db, id, SETUP_WAITS);
    const click = clickFree(db, t, part) ? blockedOf(t) : null;
    const b = click ? null : blockedOf(t);
    const of = partOf(db, b);
    const row = b?.step == null ? null : (db.query(Q.step).get({ id: b.step, task: id }) as StepRow | null);
    const missing =
      checkStop(b) &&
      of === partId &&
      row?.kind === "check" &&
      setupMissing(stepDetail.parse(JSON.parse(row.detail_json)).commands) !== null;
    if (b && !(b.kind === "red" && row?.item === "setup" && of === partId) && !missing)
      return conflict(db, id, of !== null && of !== partId ? WAITING : SETUP_WAITS);
    // The mark lives in the git folder of the worktree (worktree.ts setupMark). No worktree: a new one has no mark.
    const admin = adminOf(
      cachePath(longPath(dataDir), { project: t.project, repo: t.repo, id }),
      join(partDir(dataDir, db, id, part.ord), "repo"),
    );
    if (admin) dropSetupMark({ admin } as Worktree);
    if (b) goOnReason(db, t, b, true, missing && row ? () => patchStep(db, row.id, { rerun: true }) : undefined);
    else {
      if (click) setBlocked(db, { task: id, version: t.version }, null, now());
      else bump(db, id, t.version);
      goOn(db, id, partId, false, click);
      changed(id);
    }
    return { status: 202, task: dto(db, id) };
  }

  // task-commands.md section 3.5: option checks with a part is "Run the checks again" of a built part. The rerun mark on its newest gate
  // row makes the follow-up driver run setup when its hash moved, then the gate. Green ends with no commit. Red waits with red/checks and
  // starts no fix run (greenOrFix). The part and the task keep their states.
  function checksAgainOf(db: Database, t: TaskRow, partId: number): TaskResult {
    const id = t.id;
    if (t.state !== "implementing" && t.state !== "ready") return conflict(db, id, TASK_STATE_TEXT[t.state]);
    if (drivers.has(id) || closing) return conflict(db, id, WORKING);
    const part = parts(db, id).find((p) => p.id === partId);
    if (!part) return { status: 404, error: "Part not found." };
    const gate = db.query(Q.markGate).get({ part: partId }) as { id: number } | null;
    if (!BUILT_PARTS.has(part.state) || part.adopted || part.kind === "spec" || !gate) return conflict(db, id, NO_BUILD);
    const inside = inLower(db, t, part);
    if (inside) return conflict(db, id, inside);
    if (!taskCommands(db, id).some((x) => CHECK_KINDS.includes(x.kind))) return conflict(db, id, NO_CHECK_COMMAND);
    const click = clickFree(db, t, part) ? blockedOf(t) : null;
    if (part.blocked_json !== null || (blockedOf(t) && !click)) return conflict(db, id, SETUP_WAITS);
    db.transaction(() => {
      if (click) setBlocked(db, { task: id, version: t.version }, null, now());
      else bump(db, id, t.version);
      patchStep(db, gate.id, { rerun: true });
    })();
    goOn(db, id, partId, false, click);
    changed(id);
    return { status: 202, task: dto(db, id) };
  }

  // The check row of a reason. A reason of a fix run names the fix row, so the check row before it counts.
  function checkOfReason(db: Database, id: number, partId: number, b: TaskBlocked): number | null {
    const row = b.step === null ? null : (db.query(Q.step).get({ id: b.step, task: id }) as StepRow | null);
    if (row?.kind === "check") return row.id;
    if (row?.kind !== "fix" || row.item === null || row.item === "repair") return null;
    return (db.query(Q.checkBefore).get({ part: partId, item: row.item, id: row.id }) as { id: number } | null)?.id ?? null;
  }

  // skip-check.md section 6: "Skip for this part" of one red check, and its Undo with skip false. The skip of the last red check of the
  // stop clears the reason, and the checks run once more with the rerun mark, so no fix run starts. Undo makes the check red again: at a
  // stop the stop stays, and a green gate row gets the rerun mark. A part that waits for nothing then runs its checks at once.
  function skipCheckOf(db: Database, t: TaskRow, partId: number, input: TaskSkipCheckInput): TaskResult {
    const id = t.id;
    if (t.state !== "implementing" && t.state !== "ready") return conflict(db, id, TASK_STATE_TEXT[t.state]);
    if (drivers.has(id) || closing) return conflict(db, id, BUSY);
    const part = parts(db, id).find((p) => p.id === partId);
    if (!part) return { status: 404, error: "Part not found." };
    if (!WORKTREE.has(part.state) || part.adopted) return conflict(db, id, "This part has no worktree.");
    const inside = inLower(db, t, part);
    if (inside) return conflict(db, id, inside);
    const b = blockedOf(t);
    const note = (row: number, text: string) => patchStep(db, row, { notes: [...stepDetailOf(db, row).notes, text] });
    if (input.skip) {
      const from = b && (b.cause ? `${b.kind}/${b.cause}` : b.kind);
      const stop = b && SKIP_STOPS.some((k) => k === from) && partOf(db, b) === partId && b.step === input.step;
      const check = stop ? checkOfReason(db, id, partId, b) : null;
      const red = check === null ? [] : redOf(stepDetailOf(db, check).commands);
      const c = red.find((x) => x.id === input.command);
      if (check === null || !c) return conflict(db, id, NO_SKIP);
      if (!taskCommands(db, id).some((x) => x.id === c.id && Bun.deepEquals(x.argv, c.argv))) return conflict(db, id, SKIP_CHANGED);
      const write = () => {
        setSkip(db, partId, check, input.command);
        note(check, SKIP_SET(c.name));
      };
      if (red.length === 1)
        goOnReason(db, t, b, true, () => {
          write();
          patchStep(db, check, { rerun: true });
        });
      else {
        db.transaction(() => {
          write();
          bump(db, id, t.version);
        })();
        changed(id);
      }
      return { status: 202, task: dto(db, id) };
    }
    const s = partSkips(db, id, partId).get(input.command);
    if (!s) return conflict(db, id, NO_SKIP_END);
    const gate = db.query(Q.lastGate).get({ part: partId }) as { id: number; state: string };
    const click = clickFree(db, t, part) ? b : null;
    const goes = gate.state === "ok" && part.blocked_json === null && (!b || !!click) && !onHold(db, partId);
    db.transaction(() => {
      endSkip(db, partId, input.command);
      note(gate.id, SKIP_ENDED(s.name));
      if (gate.state === "ok") patchStep(db, gate.id, { rerun: true });
      if (goes && click) setBlocked(db, { task: id, version: t.version }, null, now());
      else bump(db, id, t.version);
    })();
    if (goes) goOn(db, id, partId, false, click);
    changed(id);
    return { status: 202, task: dto(db, id) };
  }

  // fix-setup-checks.md sections 5.3 and 6.4: option repair is "Let Claude find a fix" of a part. The reason of the part must be one of
  // REPAIR_REASONS and name its failed check row. The reason clears in the transaction that writes the waiting repair row, and the part runs on (GO takes the repair guard first). A reason
  // that an earlier repair run left keeps the reason before that run, so the texts of the runs do not pile up.
  function repairOf(db: Database, t: TaskRow, partId: number): TaskResult {
    const id = t.id;
    if (t.state !== "implementing" && t.state !== "ready") return conflict(db, id, TASK_STATE_TEXT[t.state]);
    if (drivers.has(id) || closing) return conflict(db, id, BUSY);
    const b = blockedOf(t);
    const from = b ? (b.cause ? `${b.kind}/${b.cause}` : b.kind) : null;
    if (!b || !REPAIR_REASONS.some((k) => k === from) || partOf(db, b) !== partId) return conflict(db, id, NO_REPAIR);
    const part = parts(db, id).find((p) => p.id === partId);
    const inside = part ? inLower(db, t, part) : null;
    if (inside) return conflict(db, id, inside);
    const check = checkOfReason(db, id, partId, b);
    const commands = check === null ? [] : stepDetailOf(db, check).commands;
    if (check === null || !redOf(commands).length) return conflict(db, id, NO_CHECK_STEP);
    if ((db.query(Q.repairs).get({ part: partId }) as { n: number }).n >= REPAIR_MAX) return conflict(db, id, REPAIR_CAP);
    const last = db.query(Q.lastRepair).get({ part: partId }) as { detail_json: string } | null;
    const prior = last ? stepDetail.parse(JSON.parse(last.detail_json)).repair : null;
    const before = prior?.set && Bun.deepEquals(prior.set, b) ? prior.before : b;
    goOnReason(db, t, b, true, () => {
      const attempt = (db.query(Q.attempt).get({ part: partId, kind: "fix", item: "repair" }) as { n: number }).n;
      const step = insertStep(db, { task: id, part: partId, kind: "fix", item: "repair", attempt, state: "waiting" }, now());
      patchStep(db, step, { repair: { from: from as string, step: check, before } });
    });
    return { status: 202, task: dto(db, id) };
  }

  // The checks of a mutation: the task and its version.
  // The lock of the PR work (AC-PRG72) refuses every click that can start a run or git work. free: the click starts none. A working
  // driver has its own rules, so a live message still goes to its run.
  function load(db: Database, id: number, version: number, free = false): TaskRow | TaskResult {
    const t = taskRow(db, id);
    if (!t) return { status: 404, error: "Task not found." };
    if (t.version !== version) return { status: 409, error: TASK_CHANGED, task: taskDto(db, t) };
    if (!free && !drivers.has(id) && opts.opening?.(id)) return conflict(db, id, OPENING);
    return t;
  }

  // spec.md section 6.20.6: ends the runs and the checks of every part that builds. The driver ends by itself after it.
  function endRuns(db: Database, id: number) {
    review.cancelTask(db, id);
    abortChecks(id);
    slotWaits.get(id)?.();
    changed(id);
  }
  // STOP of the task. Returns the refusal, or null.
  function stopTask(db: Database, t: TaskRow): string | null {
    const error = db.transaction((): string | null => {
      const r = advance(db, { task: t.id, version: t.version }, { type: "STOP" }, {}, now());
      if (r.status !== 200) return r.error;
      setBlocked(db, { task: t.id, version: r.version }, null, now());
      return null;
    })();
    if (error === null) endRuns(db, t.id);
    return error;
  }

  // The writes after RESUME. Each part that builds gets the "Fix it anyway" back that the Stop ended, because the page has no other way
  // to choose it again. The open question of a follow-up is the reason again, because its run does not run again by itself.
  function resumed(db: Database, id: number, version: number) {
    const at = partsDone(db, id, setBlocked(db, { task: id, version }, null, now()));
    db.query(Q.dropBuildAsks).run({ task: id });
    if (free(db, id)) {
      const open = db.query(Q.openLoop).all({ task: id }) as (QuestionRow & { step: number | null; point: number | null })[];
      const step = open[0]?.step ?? null;
      const part = step === null ? null : partOf(db, { kind: "question", step, text: "" });
      const row = parts(db, id).find((p) => p.id === part);
      if (row && !partEnded(db, id, row.id) && !onHold(db, row.id)) {
        const own = open.filter((q) => q.step === step);
        const back = own.filter((q) => q.point !== null).length;
        const b = back ? { cause: "claude" as const, text: pushbackText(back, row.ord) } : { text: askText(own) };
        setBlocked(db, { task: id, version: at }, { kind: "question", step, ...b }, now());
      }
    }
    for (const p of buildingAll(db, id)) {
      const row = db.query(Q.stoppedFix).get({ part: p.id }) as Pick<StepRow, "id" | "part"> | null;
      if (row) runAgain(db, id, row);
    }
  }

  // large-repos.md table 7.2: a stored reason of the size check that is gone names no part and has no cause that parses. A large task builds
  // one step at a time, so the reason is of the part whose newest Claude step left work with no commit.
  function oldSizePart(db: Database, t: TaskRow, b: TaskBlocked | null): number | null {
    if (t.size !== "large" || b?.kind !== "size" || b.cause !== undefined || b.step !== null) return null;
    const work = parts(db, t.id).flatMap((p) => {
      const w = workOf(db, p.id).kept.findLast((x) => !x.detail.same);
      return w ? [{ part: p.id, step: w.id }] : [];
    });
    return work.sort((x, y) => y.step - x.step)[0]?.part ?? null;
  }

  // part-session.md section 9.4 column "Continue does": the reason clears, a follow-up row that did not finish goes in the queue again
  // (ps4-plan.md section 1 gap 14), and the part of the reason runs on (gap 15). The usage timer takes the same path. first: a write in
  // the transaction of the clear.
  function goOnReason(db: Database, t: TaskRow, b: TaskBlocked | null, reset: Reset, first?: () => void) {
    const id = t.id;
    const step = b?.step == null ? null : (db.query(Q.step).get({ id: b.step, task: id }) as StepRow | null);
    // part-session.md section 5.4: Continue clears a reason of a kind that the app sets no more (budget/time, size/budget, push).
    const go = db.transaction(() => {
      first?.();
      if (b) setBlocked(db, { task: id, version: t.version }, null, now());
      // fix-setup-checks.md section 6.2: a repair run that failed, was cut twice, or that a restart cut runs once more, as a follow-up.
      if (step && (isFollow(step) || isRepair(step)) && step.state !== "ok") runAgain(db, id, step);
      return free(db, id);
    })();
    // The part of a PR click has no work of its own. A task with one PR has nothing else to build then.
    if (go && !clickReason(b)) goOn(db, id, partOf(db, b) ?? oldSizePart(db, t, b), reset, b);
    else if (go && partsPlan(t)) goOn(db, id, null, reset);
    changed(id);
  }

  // The source of an update row, and of the update that a reason names.
  const fromOf = (db: Database, row: number | null | undefined) => (row == null ? undefined : stepDetailOf(db, row).updateFrom);
  const triedFrom = (db: Database, b: TaskBlocked | null) => (b?.kind === "update" ? fromOf(db, b.step) : undefined);
  // spec.md section 6.18.3: the update row "U<n>" of a part, the clear of the reason update, and the update driver. The routes and Continue
  // on the reason update (part-session.md section 9.4) start it. from: the row keeps it before the driver runs, so "Try again" knows it also
  // after an app end.
  function beginUpdate(db: Database, id: number, partId: number, version: number, from: UpdateFrom) {
    const before = blockedOf(taskRow(db, id) as TaskRow);
    const row = db.transaction(() => {
      const n = (db.query(Q.sends).get({ task: id, kind: "update" }) as { n: number }).n + 1;
      const r = insertStep(db, { task: id, part: partId, kind: "update", item: `U${n}`, state: "running" }, now());
      if (from) patchStep(db, r, { updateFrom: from });
      setBlocked(db, { task: id, version }, null, now());
      return r;
    })();
    start(db, id, () => driveUpdate(db, id, partId, row, before), "update");
    changed(id);
  }

  // part-session.md section 9.4, usage rules: one timer per task for its first reason when that reason is usage with armed true. A past
  // resumeAt, or none, fires at once. changed() and recover() call it, so a reason that moves up gets its timer.
  function rearm(db: Database, id: number) {
    const t = taskRow(db, id);
    const b = t && (t.state === "implementing" || t.state === "ready") ? blockedOf(t) : null;
    const at = !closing && b?.kind === "usage" && b.armed ? (b.resumeAt ?? 0) : null;
    const cur = usageTimers.get(id);
    if (cur?.at === at) return;
    if (cur) clearTimeout(cur.timer);
    usageTimers.delete(id);
    if (at === null) return;
    const timer = setTimeout(
      () => {
        usageTimers.delete(id);
        due(id);
      },
      Math.min(Math.max(0, at - now()), TIMER_MAX_MS),
    );
    usageTimers.set(id, { at, timer });
  }

  // ps4-plan.md section 2.7, RESUME_DUE: the first reason is usage with armed true, its time came, no driver works, and the app does not
  // stop. A driver that still ends calls changed() at its end, which arms the timer again. A capped delay arms it again too.
  function due(id: number) {
    const db = settings.db();
    const t = db && !closing ? taskRow(db, id) : null;
    if (!db || !t || (t.state !== "implementing" && t.state !== "ready")) return;
    const b = blockedOf(t);
    if (b?.kind !== "usage" || !b.armed) return;
    if (b.resumeAt !== undefined && now() < b.resumeAt) return rearm(db, id);
    if (drivers.has(id)) return;
    goOnReason(db, t, b, true);
  }

  // AC-LG62: with a folder of a merged part, the next base check sends ALL_MERGED.
  const foldersLeft = (db: Database, id: number) =>
    parts(db, id).some((p) => p.state === "merged" && existsSync(join(partDir(dataDir, db, id, p.ord), "repo")));

  // part-session.md section 9.3.2 (ps4-plan.md section 2.3): after an ABANDON, LAST_PR_OPEN when no part waits for its PR, then
  // ALL_MERGED when each part merged or was dropped. In stopped neither event fires, so RESUME runs this check again (gap 18). Call it in
  // the transaction of the event. Returns the new version.
  function partsDone(db: Database, id: number, version: number): number {
    const rest = parts(db, id);
    if (!rest.length) return version;
    if (taskRow(db, id)?.state === "implementing" && !rest.some((p) => WAITS_PR.has(p.state))) {
      const a = advance(db, { task: id, version }, { type: "LAST_PR_OPEN" }, {}, now());
      if (a.status === 200) version = a.version;
    }
    const ended = taskRow(db, id)?.state === "ready" && rest.every((p) => p.state === "merged" || p.state === "abandoned");
    if (ended && !foldersLeft(db, id)) {
      const a = advance(db, { task: id, version }, { type: "ALL_MERGED" }, {}, now());
      if (a.status === 200) version = a.version;
    }
    return version;
  }

  // A started part on top of part, which drop and Skip refuse (spec.md section 6.20.7). spec-pr-path.md SP-5: a code part that started
  // early on the spec branch ("Start without approval") moves with the spec part (repoint) when it is ready, has no PR, and runs no step.
  // A PR on the spec branch still refuses, except the part `moving`, whose PR the drop moves (SP-6).
  function upperOf(db: Database, t: TaskRow, part: PartRow, moving: number | null = null): string | null {
    const all = parts(db, t.id);
    const names = partNames(t.key, all);
    const name = (p: PartRow) => names.get(p.id)?.text ?? t.key;
    // merged-below.md rule 5: only the PR of part can bring the code of the part inside it to the target.
    const inside = all.find((p) => awayOf(db, p.id)?.lower === part.id);
    if (inside) {
      const what = `${name(inside)} merged into ${part.branch}`;
      return part.state === "declined"
        ? `${what}, but the PR of ${name(part)} is declined. Open that PR again on Bitbucket, or finish the task.`
        : `${what}, the branch of ${name(part)}. Open the PR of ${name(part)}, or finish the task.`;
    }
    const above = all.filter(
      (p) => p.after_part === part.id && p.base_commit !== null && p.base_branch === part.branch && STARTED.has(p.state),
    );
    const on = above.find((p) => p.id !== moving && (part.kind !== "spec" || p.state !== "self_reviewed"));
    if (on) {
      // AC-PRG197: only clicks that the server takes now.
      const off = `${wayOff(db, t, on.id) ?? "finish the task"} first.`;
      const go =
        canSettle(t, part) || lowerOf(db, t, part)
          ? `If ${t.target_branch} has ${name(part)} already, move ${name(part)} to ${t.target_branch}. If not, ${off}`
          : upper(off);
      return `${name(on)} builds on ${name(part)}. ${go}`;
    }
    return above.some((p) => !partIdle(db, t.id, p.id)) ? BUSY : null;
  }

  // spec-pr-path.md SP-6 (user answer 2026-12-12): the code part on a declined spec part whose open PR targets the spec branch. Build
  // without a spec PR moves that PR to the target. A declined code PR is not moved: the user drops that part first.
  const prOnSpec = (all: PartRow[], part: PartRow) =>
    part.kind === "spec" && part.state === "declined"
      ? (all.find(
          (p) =>
            p.after_part === part.id && p.base_branch === part.branch && p.remote_pr !== null && p.adopted === 0 && HAS_PR.has(p.state),
        ) ?? null)
      : null;

  // self-approved-plans.md section 5.8 (D4): after a Skip or a Drop in a stack plan, each planned part on top of the part builds on the
  // part below it. A task with sub-tasks keeps the base start of spec.md section 6.20.7. In the transaction of ABANDON.
  function repoint(db: Database, t: TaskRow, part: PartRow, moved: number | null = null) {
    if (t.subtasks === 1 || !partsPlan(t)) return;
    const early = part.kind === "spec" ? 1 : 0;
    db.query(Q.repoint).run({ task: t.id, from: part.id, to: part.after_part, target: t.target_branch, early, moved, now: now() });
  }

  // Skip and Start again (part-session.md section 9.3.2): the reasons of the part go, from its row and from the task when the first reason
  // is the part's, and its open loop questions go. In the transaction of the part event. Returns the new version.
  function dropReasons(db: Database, id: number, partId: number, version: number): number {
    const first = partOf(db, blockedOf(taskRow(db, id) as TaskRow));
    db.query(Q.clearPart).run({ id: partId, now: now() });
    db.query(Q.dropAsks).run({ task: id, part: partId });
    return first === partId ? setBlocked(db, { task: id, version }, null, now()) : version;
  }

  // Skip and Start again: the part is claimed for the git work. A task with no driver gets a placeholder driver, so the routes that start a
  // driver answer 409 until the work ends (as undoUpdate). A driver that builds other parts goes on (ps4-plan.md section 1 gap 17).
  async function partWork<T>(db: Database, id: number, partId: number, f: () => Promise<T>): Promise<T> {
    enter(active, id, partId);
    const own = !drivers.has(id);
    const work = f();
    const placeholder = work.then(
      () => undefined,
      () => undefined,
    );
    if (own) drivers.set(id, placeholder);
    try {
      return await work;
    } finally {
      leave(active, id, partId);
      if (own && drivers.get(id) === placeholder) drivers.delete(id);
      goLater(db, id);
    }
  }

  // ps4-plan.md section 2.6, held CONTINUE with part: the hold goes. A build driver takes the part again at once, else a new driver starts
  // with the Continue rule. In stopped, the task also takes RESUME (section 8 item 5) and the check of gap 18.
  function resumePart(db: Database, t: TaskRow, partId: number): TaskResult {
    const id = t.id;
    const part = parts(db, id).find((p) => p.id === partId);
    if (!part) return { status: 404, error: "Part not found." };
    if (!onHold(db, partId)) return conflict(db, id, `${upper(partWord(t, part))} is not on hold.`);
    if (t.state === "stopped" ? t.stopped_from !== "implementing" : t.state !== "implementing")
      return conflict(db, id, TASK_STATE_TEXT[t.state]);
    // Only a build driver in its part loop takes the part. A driver of a follow-up, a setup, or an update, a driver that ends, and a driver
    // of a stopped task do not.
    if (drivers.has(id) && (t.state === "stopped" || modes.has(id) || !pokes.has(id))) return conflict(db, id, BUSY);
    const error = db.transaction((): string | null => {
      if (t.state === "stopped") {
        const r = advance(db, { task: id, version: t.version }, { type: "RESUME" }, {}, now());
        if (r.status !== 200) return r.error;
        resumed(db, id, r.version);
      } else bump(db, id, t.version);
      db.query(Q.unhold).run({ id: partId, task: id, now: now() });
      return null;
    })();
    if (error) return conflict(db, id, error);
    const poke = pokes.get(id);
    if (poke) poke(partId);
    else if (!drivers.has(id) && taskRow(db, id)?.state === "implementing" && free(db, id)) kick(db, id, true);
    changed(id);
    return { status: 200, task: dto(db, id) };
  }

  return {
    // spec.md section 6.2: a small plan approval starts part 1.
    build(db: Database, id: number) {
      // endWork calls goNext when the task does not end.
      if (!ends.has(id)) kick(db, id);
    },

    // POST /api/tasks/:id/parts/:part/start (spec.md section 6.20.6, design.md B11): "Start <key> now" of a part that waits for a review
    // of its lower part. The part starts when the build slot is free. 409 when it waits for another reason, for example the limit.
    startNow(db: Database, id: number, partId: number, input: { version: number }): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const b = blockedOf(t);
      if (t.state !== "implementing" || b) return conflict(db, id, b?.text ?? TASK_STATE_TEXT[t.state]);
      const all = parts(db, id);
      const part = all.find((p) => p.id === partId);
      if (!part) return { status: 404, error: "Part not found." };
      const cur = scheduleOf(db, t, all);
      const kind = cur?.kinds.get(partId);
      // The click ends no wait for another repository.
      if (kind && kind !== "review") return conflict(db, id, cur?.waits.get(partId) as string);
      const lower = all.find((p) => p.id === part.after_part);
      if (part.state !== "planned" || part.start_mode !== "stack" || !lower || !HAS_PR.has(lower.state) || lower.state === "approved")
        return conflict(db, id, "This part does not wait for a review.");
      // The schedule of this part alone with the override: no build and no earlier part holds it, so only the limit stays.
      const probe = all
        .filter((p) => p.id === partId || (p.state !== "planned" && p.state !== "implementing"))
        .map((p) => (p.id === partId ? { ...p, override: 1 } : p));
      const s = scheduleOf(db, t, probe);
      if (!s?.starts.some((x) => x.id === partId)) return conflict(db, id, s?.waits.get(partId) ?? "This part cannot start.");
      const error = db.transaction((): string | null => {
        if (db.query(Q.override).run({ id: partId, now: now() }).changes !== 1) return "This part started already.";
        setBlocked(db, { task: id, version: t.version }, null, now());
        return null;
      })();
      if (error) return conflict(db, id, error);
      kick(db, id);
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/drop (spec.md section 6.20.7): "Drop this sub-task" sends ABANDON for a planned or declined part. 409
    // while a started part builds on it. A planned part on top of it starts from the base (schedule.ts), or in a stack plan builds on the
    // part below it (repoint). The task is ready when no part waits for its PR, and done when every part merged or was dropped.
    // spec-pr-path.md SP-6: move true is the confirm of the move of the code PR on a declined spec part (prOnSpec). The PUT goes first. A
    // failed move changes nothing in the app.
    async drop(db: Database, id: number, partId: number, input: { version: number; move?: true }): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      if (t.state !== "implementing" && t.state !== "ready") return conflict(db, id, TASK_STATE_TEXT[t.state]);
      const all = parts(db, id);
      const part = all.find((p) => p.id === partId);
      if (!part) return { status: 404, error: "Part not found." };
      if (part.state !== "planned" && part.state !== "declined")
        return conflict(db, id, "Only a part that waits for its build or a declined PR can be dropped.");
      const code = prOnSpec(all, part);
      const upper = upperOf(db, t, part, code?.id);
      if (upper) return conflict(db, id, upper);
      if (code) {
        const pr = `PR #${code.remote_pr} of ${partNames(t.key, all).get(code.id)?.text ?? t.key}`;
        if (!input.move) return conflict(db, id, `Confirm the move of ${pr} to ${t.target_branch} first.`);
        const ref = { project: t.project, repo: t.repo, id: code.remote_pr as number };
        const provider = await settings.provider().catch(() => null);
        const failed = await partWork(db, id, code.id, () => moveSpecPr(provider, ref, pr, part.branch, t.target_branch));
        if (failed) return failed.status === 409 ? conflict(db, id, failed.error) : failed;
        log(`Task ${id}: ${pr} moved from ${part.branch} to ${t.target_branch}.`);
      }
      const error = db.transaction((): string | null => {
        const cur = taskRow(db, id) as TaskRow;
        if (cur.state !== "implementing" && cur.state !== "ready") return TASK_STATE_TEXT[cur.state];
        const r = advancePart(db, { task: id, version: cur.version, part: partId }, { type: "ABANDON" }, {}, now());
        if (r.status !== 200) return r.error;
        repoint(db, cur, part, code?.id ?? null);
        // spec-pr-path.md SP-4: the reason of a declined spec part goes with the part, as at a Skip.
        partsDone(db, id, dropReasons(db, id, partId, r.version));
        return null;
      })();
      if (error) return conflict(db, id, error);
      kick(db, id);
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/hold (ps4-plan.md sections 2.6 and 4): held goes into the row of the part, then only the runs of
    // that part end cancelled. Its phase takes STOPPED, and its work stays. The other parts go on.
    hold(db: Database, id: number, partId: number, input: { version: number }): TaskResult {
      const t = load(db, id, input.version, true);
      if ("status" in t) return t;
      const part = parts(db, id).find((p) => p.id === partId);
      if (!part) return { status: 404, error: "Part not found." };
      if (onHold(db, partId)) return conflict(db, id, `${upper(partWord(t, part))} is on hold already.`);
      // A waiting message (WP-7) can sit below the run row.
      const open = (db.query(Q.open).all({ part: partId }) as { id: number; kind: string }[]).find(
        (o) => o.kind === "implement" || o.kind === "fix",
      );
      if (t.state !== "implementing" || part.state !== "implementing" || part.blocked_json !== null || !open)
        return conflict(db, id, HOLD_WHEN(partWord(t, part)));
      const b: TaskBlocked = { kind: "held", step: open.id, part: partId, text: HELD_TEXT(partWord(t, part)) };
      db.transaction(() => {
        db.query(Q.hold).run({ id: partId, task: id, b: JSON.stringify(b), now: now() });
        cancelRepairs(db, id, partId, now());
        bump(db, id, t.version);
      })();
      review.cancelPart(db, id, partId);
      // A step that waits for the run slot sees the hold when it wakes.
      slotWaits.get(id)?.();
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/skip (part-session.md sections 2.12 and 9.3.2): "Skip this part" of a parts plan, before
    // the PR of the part. The patch of the work is saved, the part takes ABANDON, its reasons and its transcript go, and then its
    // worktree. A Skip while another part runs a step keeps the task live (ps4-plan.md section 1 gap 17). In stopped, RESUME runs the
    // check of the task state (gap 18).
    async skip(db: Database, id: number, partId: number, input: { version: number }): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      if (t.state !== "implementing" && t.state !== "stopped") return conflict(db, id, TASK_STATE_TEXT[t.state]);
      if (!partsPlan(t)) return conflict(db, id, "Only a task with several PRs can skip a part.");
      const part = parts(db, id).find((p) => p.id === partId);
      if (!part) return { status: 404, error: "Part not found." };
      if (HAS_PR.has(part.state) || part.state === "declined" || part.state === "merged") return conflict(db, id, "This part has a PR.");
      if (!partMachine.resolveState({ value: part.state, context: { gate: false } }).can({ type: "ABANDON" }))
        return conflict(db, id, `This part is ${PART_STATE_TEXT[part.state].toLowerCase()}.`);
      if (!partIdle(db, id, partId)) return conflict(db, id, HOLD_FIRST(partWord(t, part)));
      const upper = upperOf(db, t, part);
      if (upper) return conflict(db, id, upper);
      let error: string | null;
      try {
        error = await partWork(db, id, partId, async () => {
          const c = WORKTREE.has(part.state) ? await context(db, t, part) : null;
          const last = (db.query(Q.lastStep).get({ part: partId }) as { id: number | null }).id ?? 0;
          if (c) await undo(c.trees, db, id, last);
          const refused = db.transaction((): string | null => {
            const cur = taskRow(db, id) as TaskRow;
            if (cur.state !== "implementing" && cur.state !== "stopped") return TASK_STATE_TEXT[cur.state];
            const r = advancePart(db, { task: id, version: cur.version, part: partId }, { type: "ABANDON" }, {}, now());
            if (r.status !== 200) return r.error;
            stopSends(db, id, partId, now());
            repoint(db, cur, part);
            partsDone(db, id, dropReasons(db, id, partId, r.version));
            return null;
          })();
          if (refused || !c) return refused;
          // The part is abandoned, so a folder that does not go only stays on disk.
          const stays = (e: unknown) =>
            log(`Task ${id}: could not remove the worktree of part ${part.ord}: ${noUrl((e as Error).message)}`);
          try {
            const own = outsideRepo(c.wt, new Map(), ["context", ...addedFolders(c.trees)]);
            const file = patchFile(dataDir, db, id, last);
            await saveOutside(c.wt, file, own, sayOn(db, last));
            await saveSubs(c.trees, file, sayOn(db, last));
            // No patch holds the files that git ignores, and the app cannot tell a file of the user from build output.
            const trees = c.trees.flatMap((x) => x.wt ?? []);
            for (const x of trees)
              if (await hasIgnored(x)) {
                await moveWorktree(c.wt, trees, file, sayOn(db, last), "git ignores files in it.");
                break;
              }
          } catch (e) {
            stays(e);
            // The sentence of a CopyError names the folder.
            if (last) sayOn(db, last)(noUrl((e as Error).message));
            return null;
          }
          for (const x of deepestFirst(c.trees)) if (x.wt) await removeWorktree(x.wt).catch(stays);
          return null;
        });
      } catch (e) {
        return conflict(db, id, `The app could not save the work of ${partWord(t, part)}: ${noUrl((e as Error).message)}`);
      }
      if (error) return conflict(db, id, error);
      if (taskRow(db, id)?.state === "implementing") kick(db, id);
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/restart (part-session.md sections 2.12 and 9.3.2): "Start this part again" before the first push.
    // The patch of the work is saved, refs/rl/task/<id>/backup/part-<ord>-<n> keeps the old head, and each edit repository goes back to its
    // start. Then the restart mark, RESTART, and the reasons of the part go. The baseline stays. The setup mark stays, unless setup changed
    // a tracked path (resetWorktree). The next run is a new
    // session (ps4-plan.md section 1 items 5 to 7).
    async restart(db: Database, id: number, partId: number, input: { version: number }): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      if (t.state !== "implementing" && t.state !== "stopped") return conflict(db, id, TASK_STATE_TEXT[t.state]);
      const part = parts(db, id).find((p) => p.id === partId);
      if (!part) return { status: 404, error: "Part not found." };
      if (part.pushed !== null || db.query(Q.pushedPr).get({ part: partId }))
        return conflict(db, id, `${upper(partWord(t, part))} is on the server. It cannot start again.`);
      // New commits would not hold the commits of that push, so no later push could go to the branch.
      if (db.query(Q.lostPush).get({ part: partId })) {
        const push = part.kind === "spec" ? '"Open the spec PR"' : '"Try again" or "Push and open"';
        const first = t.state === "stopped" ? 'Click "Continue", then' : "Click";
        return conflict(
          db,
          id,
          `The app got no answer to its last push of ${partWord(t, part)}, so the commits can be on the server. It cannot start again. ${first} ${push} to push again.`,
        );
      }
      if (!partMachine.resolveState({ value: part.state, context: { gate: false, unpushed: true } }).can({ type: "RESTART" }))
        return conflict(db, id, `This part is ${PART_STATE_TEXT[part.state].toLowerCase()}.`);
      if (!partIdle(db, id, partId)) return conflict(db, id, HOLD_FIRST(partWord(t, part)));
      let error: string | null;
      try {
        error = await partWork(db, id, partId, async () => {
          await recoverUpdates(db, id);
          const c = await context(db, t, part);
          const last = (db.query(Q.lastStep).get({ part: partId }) as { id: number | null }).id ?? 0;
          // The gitlinks of the part base, and the start commit of each added repository. A failed fetch changes nothing.
          const rows = c.trees.map((x) => x.row);
          const starts = await pinsAt({ dataDir, remote: review.taskRemote }, t, rows, c.base);
          for (const x of c.trees) {
            const at = x.row.role === "added" ? await startOf(db, partId, c.trees, x) : null;
            if (at) starts.set(x.row.id, at);
          }
          const patch = await undo(c.trees, db, id, last);
          const ref = await backupPart(c.trees, id, part.ord);
          // A push or a close can come before the transaction. A part that does not start again keeps its commits.
          const heads = await headsOf(c.trees, null);
          // spec.md AC-PRG53: an app end between the reset and the rows. The row goes with the new rows, or after the way back. A row that
          // stays makes the next app start put the heads back, as for an update.
          const guardRow = insertStep(db, { task: id, part: partId, kind: "update", item: RESTART_ITEM }, now());
          patchStep(db, guardRow, { update: updateDetail.parse({ repos: [], preHeads: heads }) });
          const drop = () => db.query(Q.dropStep).run({ id: guardRow });
          const back = async () => {
            try {
              await resetToPre(c.trees, heads, sayOn(db, last));
              drop();
            } catch (e) {
              // As in endUpdate: the next driver of the task tries again.
              const d = stepDetailOf(db, guardRow).update as UpdateDetail;
              endStep(db, guardRow, "failed", { notes: [noUrl((e as Error).message)], update: { ...d, result: "restart" } }, now());
              throw e;
            }
          };
          const saved = patch ? ` The work that was not committed is in the patch ${patch}.` : "";
          const mark = db.transaction((): string | null => {
            const cur = taskRow(db, id) as TaskRow;
            if (cur.state !== "implementing" && cur.state !== "stopped") return TASK_STATE_TEXT[cur.state];
            const unpushed =
              parts(db, id).find((p) => p.id === partId)?.pushed === null &&
              !db.query(Q.pushedPr).get({ part: partId }) &&
              !db.query(Q.lostPush).get({ part: partId });
            const r = advancePart(db, { task: id, version: cur.version, part: partId }, { type: "RESTART" }, { unpushed }, now());
            if (r.status !== 200) return r.error;
            stopSends(db, id, partId, now());
            drop();
            const step = insertStep(db, { task: id, part: partId, kind: "commit", item: "restart", state: "ok" }, now());
            const notes = [`Started again from the part base. The old head is at ${ref}.`];
            if (patch) notes.push(`The work that was not committed is in the patch ${patch}.`);
            endStep(db, step, "ok", { notes }, now());
            db.query(Q.restartPart).run({ id: partId, now: now() });
            db.query(Q.dropPrs).run({ part: partId });
            // An update can have moved the start, and its base was in the dropped rows.
            for (const { row } of c.trees) {
              const at = row.role === "added" ? starts.get(row.id) : undefined;
              if (at) savePartStart(db, partId, row.id, at);
            }
            dropReasons(db, id, partId, r.version);
            return null;
          });
          let refused: string | null;
          try {
            await resetToStart(c.trees, id, c.base, starts, sayOn(db, last));
            refused = mark();
          } catch (e) {
            await back();
            throw new Error(`${noUrl((e as Error).message).replace(/\.$/, "")}.${saved}`);
          }
          if (refused === null) return null;
          await back();
          return refused + saved;
        });
      } catch (e) {
        return conflict(db, id, `The app could not start ${partWord(t, part)} again: ${noUrl((e as Error).message)}`);
      }
      if (error) return conflict(db, id, error);
      if (taskRow(db, id)?.state === "implementing" && free(db, id)) {
        const poke = pokes.get(id);
        if (poke) poke(partId);
        else kick(db, id);
      }
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/stop: the task stops in any working state. The running run ends cancelled, and the checks are killed.
    stop(db: Database, id: number, input: { version: number }): TaskResult {
      const t = load(db, id, input.version, true);
      if ("status" in t) return t;
      // spec.md section 6.18.1 (Q61) and section 6.18.4: a Stop of an instruct step or an update keeps the task state. Its driver resets
      // the repositories and restores the reason.
      if (modes.has(id)) {
        stopping.add(id);
        endRuns(db, id);
        return { status: 200, task: dto(db, id) };
      }
      const error = stopTask(db, t);
      return error ? conflict(db, id, error) : { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/close (task-stops.md section 3.5): ends the work of the task, then calls close with the version of that moment,
    // with no await between the last check and close. A refusal or an app stop after STOP leaves a stopped task, never a closed one.
    async endWork(db: Database, id: number, input: TaskCloseInput, close: (version: number) => TaskResult): Promise<TaskResult> {
      ends.set(id, (ends.get(id) ?? 0) + 1);
      try {
        const t = load(db, id, input.version, true);
        if ("status" in t) return t;
        if (t.state === "done" || t.state === "failed") return close(t.version);
        // AC-PRG72: a push or a create that started before a Stop still reaches the server.
        if (opts.opening?.(id)) return conflict(db, id, OPENING);
        if (input.as === "finished") {
          if (t.state === "interview" || t.state === "spec_draft") return conflict(db, id, TASK_STATE_TEXT[t.state]);
          if (works(db, id)) return conflict(db, id, t.state === "stopped" ? STILL_ENDS : STILL_WORKS);
        }
        const end = Date.now() + (opts.endWaitMs ?? END_WAIT_MS);
        // A follow-up or an update, as in stop(). Its driver undoes the work and drops the mark at its end.
        if (modes.has(id) && works(db, id)) {
          stopping.add(id);
          endRuns(db, id);
          for (; stopping.has(id); await Bun.sleep(20)) if (Date.now() > end) return conflict(db, id, STILL_ENDS);
          // Another page started new work during the wait. The newer click wins.
          if (works(db, id)) return conflict(db, id, TASK_CHANGED);
        }
        const cur = () => taskRow(db, id) as TaskRow;
        const rests = () => cur().state === "stopped" || cur().state === "ready";
        // Two clicks can wait for the same follow-up. The first one ended the task.
        if (cur().state === "done") return close(cur().version);
        if (opts.opening?.(id)) return conflict(db, id, OPENING);
        if (rests() && !works(db, id)) return close(cur().version);
        if (rests()) endRuns(db, id);
        else {
          const error = stopTask(db, cur());
          if (error) return conflict(db, id, error);
        }
        for (; rests() && (works(db, id) || review.taskBusy(db, id)); await Bun.sleep(20))
          if (Date.now() > end) {
            if (works(db, id)) return conflict(db, id, STILL_ENDS);
            // A run beside the steps holds nothing.
            break;
          }
        if (cur().state === "done") return close(cur().version);
        if (!rests() || works(db, id)) return conflict(db, id, TASK_CHANGED);
        return opts.opening?.(id) ? conflict(db, id, OPENING) : close(cur().version);
      } finally {
        const n = (ends.get(id) ?? 1) - 1;
        if (n) ends.set(id, n);
        else ends.delete(id);
        goNext(db, id);
      }
    },

    // POST /api/tasks/:id/resume: the Continue rule keeps or resets the work, and GO picks the phase from the rows (build-redesign.md
    // section 2.2, part-session.md section 9.5). ps4-plan.md section 1 gaps 14 and 15: a follow-up row that did not finish goes in the
    // queue again, and the reason of a built part runs that part, in implementing and in ready. leave gives back the reason before the
    // follow-up in ready. part ends the hold of that part (ps4-plan.md section 2.6). disarm and Continue before the reset time act on the
    // usage arm (section 2.7). ps5-plan.md D2: setup runs setup again on the part. D3: without goes on past the points of the reason
    // blocker. A task that stopped in ready goes back to ready and starts nothing (part-session.md section 9.3.1).
    resume(db: Database, id: number, input: TaskResumeInput): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      if (input.option === "setup") return setupAgainOf(db, t, input.part ?? 0);
      if (input.option === "repair") return repairOf(db, t, input.part ?? 0);
      if (input.option === "checks" && input.part !== undefined) return checksAgainOf(db, t, input.part);
      if (input.part !== undefined) return resumePart(db, t, input.part);
      const b = blockedOf(t);
      const usage = (t.state === "implementing" || t.state === "ready") && b?.kind === "usage" ? b : null;
      if (input.option === "disarm") {
        if (!usage?.armed) return conflict(db, id, NO_ARM);
        setUsageArmed(db, { task: id, version: t.version }, false, now());
        changed(id);
        return { status: 200, task: dto(db, id) };
      }
      // Continue before the reset time arms every usage reason with one version move. An armed reason stays as it is. The arm starts no
      // driver, so a driver of other parts does not refuse it.
      if (usage && !input.option && usage.resumeAt !== undefined && now() < usage.resumeAt) {
        if (!usage.armed) setUsageArmed(db, { task: id, version: t.version }, true, now());
        changed(id);
        return { status: 200, task: dto(db, id) };
      }
      if ((t.state === "implementing" || t.state === "ready") && b?.kind === "slot")
        return conflict(db, id, "The build waits for the run slot. It goes on by itself.");
      if (drivers.has(id)) return conflict(db, id, BUSY);
      if (input.option === "leave") return leaveReason(db, t, b);
      if (input.option === "without") return withoutFixes(db, t, b);
      if (input.option === "checks" && !checkStop(b)) return conflict(db, id, NO_RERUN);
      if (t.state === "stopped") {
        if (t.stopped_from !== "implementing" && t.stopped_from !== "ready") return conflict(db, id, TASK_STATE_TEXT.stopped);
        const error = db.transaction((): string | null => {
          const r = advance(db, { task: id, version: t.version }, { type: "RESUME" }, {}, now());
          if (r.status !== 200) return r.error;
          resumed(db, id, r.version);
          return null;
        })();
        if (error) return conflict(db, id, error);
        if (taskRow(db, id)?.state === "implementing" && free(db, id)) kick(db, id, true);
        changed(id);
        return { status: 200, task: dto(db, id) };
      }
      if (t.state !== "implementing" && t.state !== "ready") return conflict(db, id, TASK_STATE_TEXT[t.state]);
      // part-session.md section 9.4: Continue of the legacy reason question/paused builds with no reset, so each part keeps the changes of
      // its done step.
      if (t.state === "implementing" && b?.kind === "question" && b.step === null && b.text === PAUSED) {
        setBlocked(db, { task: id, version: t.version }, null, now());
        start(db, id, () => drive(db, id, false, true));
        changed(id);
        return { status: 200, task: dto(db, id) };
      }
      const form = formOf(db, id, b);
      if (form) return conflict(db, id, form);
      // part-session.md section 9.4: Continue on the reason update runs the update of its part again, as "Try again" does.
      if (b?.kind === "update") {
        const part = partOf(db, b);
        const row = parts(db, id).find((p) => p.id === part);
        // AC-PRG193: no update can run, and the reason must not stay.
        if (row && inLower(db, t, row)) {
          goOnReason(db, t, b, true);
          return { status: 200, task: dto(db, id) };
        }
        const target = part === null ? { error: b.text } : updateTarget(db, t, part);
        if ("error" in target) return conflict(db, id, target.error);
        beginUpdate(db, id, target.part.id, t.version, triedFrom(db, b));
        return { status: 200, task: dto(db, id) };
      }
      if (t.state === "ready" && !b) return conflict(db, id, TASK_STATE_TEXT.ready);
      if (t.state === "implementing" && !b && (drivers.has(id) || !buildingAll(db, id).length))
        return conflict(db, id, TASK_STATE_TEXT.implementing);
      // A plain Continue builds nothing when each part in its build is held. A planned part of a parts plan can still start.
      if (t.state === "implementing" && !b) {
        const all = parts(db, id);
        const held = all.find((p) => p.state === "implementing" && onHold(db, p.id));
        const other = all.some((p) => (p.state === "implementing" && !onHold(db, p.id)) || (partsPlan(t) && p.state === "planned"));
        if (held && !other) return conflict(db, id, HELD_GO(partWord(t, held)));
      }
      // CHECK_STOPS: option checks, and Continue of check_env and check_time, run the checks with no fix run.
      const rerun = input.option === "checks" || (b?.kind === "red" && (b.cause === "check_env" || b.cause === "check_time"));
      const step = rerun ? (b?.step ?? null) : null;
      goOnReason(db, t, b, true, step === null ? undefined : () => patchStep(db, step, { rerun: true }));
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/skip-check.
    skipCheck(db: Database, id: number, partId: number, input: TaskSkipCheckInput): TaskResult {
      const t = load(db, id, input.version);
      return "status" in t ? t : skipCheckOf(db, t, partId, input);
    },

    // POST /api/tasks/:id/answers while the build waits for a question of Claude. The step starts again from the last commit with the
    // answer in context/answers.md.
    answer(db: Database, id: number, input: TaskAnswersInput): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const first = blockedOf(t);
      if (first?.kind !== "question") return conflict(db, id, "No question waits for an answer.");
      const open = db.query(Q.openLoop).all({ task: id }) as (QuestionRow & { step: number | null; point: number | null })[];
      if (!open.length) return conflict(db, id, "No question waits for an answer.");
      const given = new Map(input.answers.map((a) => [a.question, a]));
      if (given.size !== input.answers.length) return { status: 400, error: "Each question takes one answer." };
      for (const q of given.keys())
        if (!open.some((x) => x.id === q)) return { status: 400, error: `Question ${q} does not wait for an answer.` };
      for (const q of open) {
        const a = given.get(q.id);
        // pushback.md section 6.23.5 (AC-B362): a push-back has no recommended answer, so it needs the user's choice.
        if (q.point !== null && (a?.choice ?? null) === null) return { status: 400, error: PUSHBACK_FIRST };
        if (!a && !input.recommended) return { status: 400, error: "Answer each question, or use the recommended answers." };
        const problem = a && answerProblem(q, a);
        if (problem) return { status: 400, error: problem };
      }
      if (drivers.has(id)) return conflict(db, id, BUSY);
      // The steps that asked, in the order of their questions. One step can own several questions.
      const asked = [...new Set(open.map((q) => q.step))].flatMap((step) =>
        step === null ? [] : ((db.query(Q.step).get({ id: step, task: id }) as StepRow | null) ?? []),
      );
      const go = db.transaction((): boolean => {
        const at = now();
        for (const q of open) {
          const a = given.get(q.id);
          const answer: Answer = a
            ? { choice: a.choice ?? null, text: a.text?.trim() ?? "" }
            : { choice: q.kind === "choice" ? q.recommended : null, text: "" };
          moveAsk(db, id, q.id, "ANSWER", answer, at);
          // spec.md section 6.25.4: one submit answers the waiting questions of other parts too.
          if (q.step !== null) db.query(Q.clearAsked).run({ task: id, step: q.step });
        }
        // pushback.md sections 6.23.5 and 6.23.6 (AC-B362): Accept discards the point with the reason of its why. "Fix it anyway" keeps
        // it, and one waiting fix row with item pushback per part takes those points.
        const forced = new Map<number, number[]>();
        for (const q of open) {
          if (q.point === null || q.step === null) continue;
          const row = db.query(Q.item).get({ id: q.point }) as { payload_json: string } | null;
          if (!row) continue;
          if (given.get(q.id)?.choice === 0) {
            const { discardReason: _, ...p } = JSON.parse(row.payload_json) as FindingPayload & { discardReason?: unknown };
            const why = p.pushback?.why;
            db.query(Q.discard).run({ id: q.point, payload: JSON.stringify(why ? { ...p, discardReason: { code: DISCARD_OF[why] } } : p) });
            continue;
          }
          const part = (db.query(Q.step).get({ id: q.step, task: id }) as StepRow).part as number;
          forced.set(part, [...(forced.get(part) ?? []), q.point]);
        }
        for (const [part, findings] of forced) {
          if (partEnded(db, id, part)) continue;
          const attempt = (db.query(Q.attempt).get({ part, kind: "fix", item: "pushback" }) as { n: number }).n;
          const row = insertStep(db, { task: id, part, kind: "fix", item: "pushback", attempt, state: "waiting" }, at);
          patchStep(db, row, { findings });
        }
        // The first reason clears only when its step owns an answered question. Else it stays, and the version moves.
        const own = first.step !== null && open.some((q) => q.step === first.step);
        setBlocked(db, { task: id, version: t.version }, own ? null : first, at);
        // The question of a follow-up: it runs again with the answer in context/answers.md (spec.md section 6.18.2). A push-back question
        // asks about a judging run that already committed, so that run does not run again.
        for (const s of asked) if (isFollow(s) && !open.some((q) => q.step === s.id && q.point !== null)) runAgain(db, id, s, at);
        return free(db, id);
      })();
      if (go) goOn(db, id, asked[0]?.part ?? null, true);
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/allow (spec.md section 6.21, D3): one choice for each requested pattern. Allow once: only the next run of that
    // step gets the pattern. Allow for this repository: the pattern joins the list; the first one needs the shell warning. Refuse: the
    // next steps read "The user refused <pattern>." in step.md, and the pattern never shows again. The step runs again from the last
    // commit, as after an answer.
    allow(db: Database, id: number, input: TaskAllowInput): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const b = blockedOf(t);
      const ask = b?.kind === "allow" && b.step === input.step ? stepDetailOf(db, input.step).allowAsk : null;
      if (!ask) return conflict(db, id, "No command waits for your choice.");
      if (drivers.has(id)) return conflict(db, id, BUSY);
      const given = new Map(input.decisions.map((d) => [d.pattern, d.choice]));
      if (given.size !== input.decisions.length) return { status: 400, error: "Each pattern takes one choice." };
      for (const p of given.keys())
        if (!ask.requests.some((r) => r.pattern === p)) return { status: 400, error: `Claude did not ask to allow ${p}.` };
      if (given.size !== ask.requests.length) return { status: 400, error: "Pick a choice for each command." };
      const hosts = hostsOf(originsOf(settings.config()));
      for (const [p, choice] of given) {
        const problem = choice === "refuse" ? null : allowProblem(p, hosts);
        if (problem) return { status: 400, error: `${p}: ${problem}` };
      }
      const repo = repoSettings(db, t.project, t.repo);
      const keep = ask.requests.filter((r) => given.get(r.pattern) === "repo");
      const at = now();
      const merged = keep.length ? mergeAllow(repo.allow, keep, "request", hosts, at) : null;
      if (merged && "error" in merged) return { status: 400, error: merged.error };
      if (merged && repo.shellWarnedAt === null && !input.shellWarning) return { status: 400, error: SHELL_WARNING_FIRST };
      const asked = db.query(Q.step).get({ id: input.step, task: id }) as StepRow | null;
      const go = db.transaction((): boolean => {
        if (merged) {
          db.query(Q.ensureSettings).run({ project: t.project, repo: t.repo, now: at });
          saveAllow(db, t.project, t.repo, merged, input.shellWarning ? at : null);
        }
        patchStep(db, input.step, {
          allowAsk: { ...ask, decisions: ask.requests.map((r) => ({ pattern: r.pattern, choice: given.get(r.pattern) ?? "refuse" })) },
        });
        setBlocked(db, { task: id, version: t.version }, null, at);
        // A follow-up runs again as a new row, as after an answer (spec.md section 6.18.2).
        if (asked && isFollow(asked)) runAgain(db, id, asked, at);
        return free(db, id);
      })();
      if (go) goOn(db, id, asked?.part ?? null, true);
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/repo-ask (docs/plans/review-v2/add-repo.md sections 4.1 and 4.2): the user adds a repository or goes on without
    // it. The add checks and fetches first, under a placeholder driver, and then writes in one transaction. That transaction checks the
    // request and not the version, so a note that the user saves during a long fetch does not lose the fetch. Nothing goes to the server.
    async repoAsk(db: Database, id: number, input: TaskRepoAskInput): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const waits = (x: TaskRow | null) => {
        const b = x?.state === "implementing" || x?.state === "ready" ? blockedOf(x) : null;
        const ask = b?.kind === "repo" && b.step === input.step ? stepDetailOf(db, input.step).repoAsk : null;
        return ask?.state === "open" ? ask : null;
      };
      const ask = waits(t);
      if (!ask) return conflict(db, id, NO_REPO_ASK);
      if (drivers.has(id) || closing) return conflict(db, id, BUSY);
      const asked = db.query(Q.step).get({ id: input.step, task: id }) as StepRow;
      const partId = asked.part as number;
      // The sync can store a merge or a decline at any time, also during the fetch. No run starts on such a part.
      const ended = () => {
        const part = parts(db, id).find((p) => p.id === partId) as PartRow;
        const { state } = part;
        return state === "merged" || state === "declined" ? REPO_ASK_ENDED(state) : inLower(db, taskRow(db, id) as TaskRow, part);
      };
      const over = input.choice === "add" ? ended() : null;
      if (over) return conflict(db, id, over);
      // Two parts can ask for the same repository before the user answers. The first add checked and fetched it for every started part.
      const added = taskRepos(db, t).filter((r) => r.role === "added");
      const joined =
        input.choice === "add" && inTask(added, ask.repo) ? added.find((r) => inTask([r], `${input.project}/${input.repo}`)) : undefined;
      if (joined && input.choice === "add" && input.base && input.base !== joined.base_branch)
        return conflict(
          db,
          id,
          `${joined.project}/${joined.repo} is in the task already, with the base branch ${joined.base_branch}. Click "Add the repository" again to use that branch.`,
        );
      const decide = (add: Addition | null) =>
        db.transaction(() => {
          const cur = taskRow(db, id) as TaskRow;
          const refusal = add && rowsRefuse(taskRepos(db, cur), `${add.project}/${add.repo}`);
          if (refusal) return refusal;
          const to = add ?? joined;
          const state = decideRepoAsk(ask.state, to ? "ADD" : "REFUSE", { live: waits(cur) !== null, ready: !!to });
          if (state === null) return { status: 409 as const, error: TASK_CHANGED };
          const over = ended();
          if (to && over) return { status: 409 as const, error: over };
          const at = now();
          if (add) {
            if (!joinRepo(db, id, add, at)) throw new Error(`Task ${id} has a row of ${add.project}/${add.repo} already.`);
            saveLastBase(db, add.project, add.repo, add.base, at);
          }
          patchStep(db, input.step, { repoAsk: { ...ask, state, ...(to && { project: to.project as string, slug: to.repo as string }) } });
          setBlocked(db, { task: id, version: cur.version }, null, at);
          // A follow-up runs again as a new row, as after an answer (spec.md section 6.18.2).
          if (isFollow(asked)) runAgain(db, id, asked, at);
          return { go: free(db, id) };
        })();
      let out: ReturnType<typeof decide>;
      if (input.choice === "refuse" || joined) out = decide(null);
      else {
        // Stop and the app stop abort it.
        const ac = new AbortController();
        enter(aborts, id, ac);
        try {
          out = await partWork(db, id, partId, async () => {
            const r = await checkAdd(
              {
                dataDir,
                provider: () => settings.provider().catch(() => null),
                remote: (project, repo) => review.taskRemote(project, repo),
                now,
              },
              {
                task: id,
                step: input.step,
                rows: taskRepos(db, t),
                branches: parts(db, id)
                  .filter((p) => p.id === partId || (p.adopted === 0 && liveState(p.state)))
                  .map((p) => p.branch),
                project: input.project,
                repo: input.repo,
                base: input.base,
                last: (project, repo) => lastBaseOf(db, project, repo),
                signal: ac.signal,
              },
            );
            return "error" in r ? r : decide(r);
          });
        } finally {
          leave(aborts, id, ac);
          changed(id);
        }
      }
      if ("error" in out) return out.status === 409 ? conflict(db, id, out.error) : out;
      if (out.go) goOn(db, id, partId, true);
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/commands/:step (fix-setup-checks.md sections 5.4 and 6.3): Approve or Discard for each command change of the
    // repair row that the reason command names. All choices apply in one transaction, or none. Approve needs the approved command to
    // equal old, and the list after it must be valid. Any Approve writes the command list of the task only (task-commands.md R4), clears
    // the reason, and the part goes on. All Discard gives back the reason before the repair click.
    commands(db: Database, id: number, stepId: number, input: TaskCommandsInput): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const b = blockedOf(t);
      const live = (t.state === "implementing" || t.state === "ready") && b?.kind === "command" && b.step === stepId;
      const d = live ? stepDetailOf(db, stepId) : null;
      const props = d?.proposals ?? [];
      if (!b || !d?.repair || !props.length || props.some((p) => p.decision !== "open")) return conflict(db, id, NO_PROPOSAL);
      if (drivers.has(id) || closing) return conflict(db, id, BUSY);
      const given = new Map(input.decisions.map((x) => [x.n, x.choice]));
      if (given.size !== input.decisions.length) return { status: 400, error: "Each change takes one choice." };
      for (const n of given.keys()) if (n >= props.length) return { status: 400, error: `Claude proposed no change ${n + 1}.` };
      if (given.size !== props.length) return { status: 400, error: "Pick Approve or Discard for each change." };
      const own = taskCommands(db, id);
      const next = props.map((p, n) => decide(p.decision, given.get(n) === "approve" ? "APPROVE" : "DISCARD", !staleProposal(p, own)));
      if (next.some((x) => x === null)) return conflict(db, id, STALE_PROPOSAL);
      const approved = props.filter((_, n) => next[n] === "approved");
      const list = approved.length ? changedList(own, approved, defaultIds(db, t)) : null;
      if (typeof list === "string") return conflict(db, id, list);
      // As after Allow: no reason before comes back on a Stop of the next driver, because the changes are decided now.
      let notes: string[] = [];
      const go = db.transaction((): boolean => {
        if (list && input.defaults) notes = saveToDefaults(db, t, own, list, now());
        const v = list ? setTaskCommands(db, { task: id, version: t.version }, list, now()) : t.version;
        patchStep(db, stepId, { proposals: props.map((p, n) => ({ ...p, decision: next[n] as NonNullable<(typeof next)[number]> })) });
        setBlocked(db, { task: id, version: v }, approved.length ? null : (d.repair?.before ?? null), now());
        return approved.length > 0 && free(db, id);
      })();
      if (go) goOn(db, id, partOf(db, b), true);
      changed(id);
      const note = notes.join(" ");
      return { status: approved.length ? 202 : 200, task: dto(db, id), ...(note && { defaultsNote: note }) };
    },

    // PUT /api/tasks/:id/commands (task-commands.md R3): the command list of a task with an approved plan, while no driver runs. It keeps
    // every reason and starts nothing. The zod input checks each command and the cap, as the Settings PUT does.
    saveCommands(db: Database, id: number, input: TaskCommandListInput): TaskResult {
      const t = load(db, id, input.version, true);
      if ("status" in t) return t;
      if ((t.state !== "implementing" && t.state !== "ready") || t.commands_json === null)
        return conflict(db, id, TASK_STATE_TEXT[t.state]);
      if (drivers.has(id) || closing) return conflict(db, id, WORKING);
      if (new Set(input.commands.map((x) => x.id)).size !== input.commands.length)
        return { status: 400, error: "Each command needs its own ID." };
      const clash = nameClash(input.commands);
      if (clash !== null) return { status: 400, error: nameClashText(clash) };
      const before = taskCommands(db, id);
      let notes: string[] = [];
      db.transaction(() => {
        if (input.defaults) notes = saveToDefaults(db, t, before, input.commands, now());
        setTaskCommands(db, { task: id, version: t.version }, input.commands, now());
      })();
      changed(id);
      const note = notes.join(" ");
      return { status: 200, task: dto(db, id), ...(note && { defaultsNote: note }) };
    },

    // POST /api/tasks/:id/limit. ps5-plan.md D1: "Change the limit" sets the line limit of the task while no driver runs. It needs no
    // reason, keeps every reason, and starts nothing. spec.md section 6.1: a plan that waits for its approval takes it too, and the size
    // rules use the new limit.
    limit(db: Database, id: number, input: { version: number; lineBudget: number }): TaskResult {
      const t = load(db, id, input.version, true);
      if ("status" in t) return t;
      const waits = t.state === "spec_draft" && docsOf(t)?.approved === false;
      if (t.state !== "implementing" && t.state !== "ready" && !waits) return conflict(db, id, TASK_STATE_TEXT[t.state]);
      if (drivers.has(id)) return conflict(db, id, WORKING);
      setSettings(db, { task: id, version: t.version }, { ...taskSettingsOf(t), lineBudget: input.lineBudget }, now(), false);
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/fix: "Fix all" or "Fix selected" for the listed points of a part that waits for its PR. ps4-plan.md
    // section 2.2: a waiting fix row with item points is the follow-up of the part. points: the picked open points in the findings of
    // the row. Absent: all open points.
    fixPoints(db: Database, id: number, partId: number, input: { version: number; points?: number[] }): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const part = parts(db, id).find((p) => p.id === partId);
      const click = part && clickFree(db, t, part) ? blockedOf(t) : null;
      if (t.state !== "implementing" || (t.blocked_json !== null && !click)) return conflict(db, id, TASK_STATE_TEXT[t.state]);
      if (drivers.has(id)) return conflict(db, id, BUSY);
      if (part?.state !== "self_reviewed") return conflict(db, id, "This part does not wait for its PR.");
      const open = new Set(openPoints(db, partId).map((p) => p.id));
      if (!open.size) return conflict(db, id, NO_POINTS);
      const bad = input.points?.find((p) => !open.has(p));
      if (bad !== undefined) return { status: 400, error: `Point ${bad} does not wait for a fix.` };
      const attempt = (db.query(Q.attempt).get({ part: partId, kind: "fix", item: "points" }) as { n: number }).n;
      const row = insertStep(db, { task: id, part: partId, kind: "fix", item: "points", attempt, state: "waiting" }, now());
      if (input.points) patchStep(db, row, { findings: [...new Set(input.points)] });
      if (click) setBlocked(db, { task: id, version: t.version }, null, now());
      goPart(db, id, partId, click);
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/spec-change/:step (AC-B20): accept commits the changed plan files, and the step starts again under the new
    // plan. Reject resets the step, and the step starts again with the rejection in step.md. Both save the other changes of the step as
    // its patch. The change of a send starts the send again as a new instruct row (spec.md section 6.18.2).
    async specChange(db: Database, id: number, stepId: number, input: { version: number; accept: boolean }): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const b = blockedOf(t);
      // An instruct step on a part with an open PR waits in state ready (spec.md section 6.18.2).
      if ((t.state !== "implementing" && t.state !== "ready") || b?.kind !== "spec_change" || b.step !== stepId)
        return conflict(db, id, "No change to the plan waits for this step.");
      if (drivers.has(id)) return conflict(db, id, BUSY);
      const row = db.query(Q.step).get({ id: stepId, task: id }) as { part: number; item: string | null; detail_json: string } | null;
      const part = parts(db, id).find((p) => p.id === row?.part);
      if (!row || !part) return conflict(db, id, "No change to the plan waits for this step.");
      const inside = input.accept ? inLower(db, t, part) : null;
      if (inside) return conflict(db, id, inside);
      const detail = JSON.parse(row.detail_json) as { specChange?: { paths: string[] } | null; notes?: string[] };
      const note = (...s: string[]) => ({ specChange: detail.specChange ?? null, notes: [...(detail.notes ?? []), ...s] });
      const sent =
        row.item === null ? null : (db.query(Q.lastFollow).get({ part: part.id, item: row.item }) as Pick<StepRow, "id" | "part"> | null);
      // A follow-up runs again as a new row (spec.md section 6.18.2).
      const queue = () => {
        if (sent) runAgain(db, id, sent);
        return free(db, id);
      };
      const waits = () => {
        const x = taskRow(db, id);
        const cur = x?.state === "implementing" || x?.state === "ready" ? blockedOf(x) : null;
        return cur?.kind === "spec_change" && cur.step === stepId;
      };
      // AC-PRG332: the user can stop or end the task during the git work.
      const stays = () => waits() && !ends.has(id);
      const finish = (state: "ok" | "cancelled", ...notes: string[]) =>
        db.transaction(() => {
          endStep(db, stepId, state, note(...notes), now());
          if (!waits()) return false;
          setBlocked(db, { task: id, version: (taskRow(db, id) as TaskRow).version }, null, now());
          return !ends.has(id) && queue();
        })();
      const reject = async () => {
        // build-redesign.md section 2.2: a rejected plan change is one of the four resets. The Continue rule of the next driver would
        // keep the change, so the part goes back to its last commit here.
        try {
          const c = await context(db, t, part, "instruct");
          if (!stays()) return conflict(db, id, TASK_CHANGED);
          await undo(c.trees, db, id, stepId);
        } catch (e) {
          return conflict(db, id, `The app could not reset the step: ${noUrl((e as Error).message)}`);
        }
        return finish("cancelled", REJECTED, AGAIN);
      };
      const accept = async () => {
        try {
          const c = await context(db, t, part);
          if (!c.who) return conflict(db, id, "Set user.name and user.email in your git config.");
          if (!stays()) return conflict(db, id, TASK_CHANGED);
          // The proposal of the step: its changed plan files. A file that the step deleted stays deleted.
          const proposal = (detail.specChange?.paths ?? []).map((p) => {
            const f = onDisk(c.wt, p);
            return { f, text: existsSync(f) ? readFileSync(f) : null };
          });
          await undo(c.trees, db, id, stepId);
          for (const { f, text } of proposal) {
            if (text === null) rmSync(f, { force: true });
            else {
              mkdirSync(dirname(f), { recursive: true });
              writeFileSync(f, text);
            }
          }
          if (!stays()) return conflict(db, id, TASK_CHANGED);
          const r = await commitTask({
            db,
            task: id,
            part: part.id,
            wt: c.wt,
            item: "spec",
            message: PLAN_CHANGE(c.label),
            who: c.who,
            allow: [],
            own: proposal.flatMap((x) => (x.text === null ? [] : [x.f])),
            trees: c.trees,
            onBase: (tree, x) => headOnBase(id, tree, x),
            now,
          });
          if (r.status === "refused") return conflict(db, id, deniedText(r.problems));
          // part-session.md section 2.2: the accept of a plan change that the session wrote moves the session heads.
          if (r.status === "committed") moveHeads(db, part.id, await headsNow(c), now());
        } catch (e) {
          return conflict(db, id, `The app could not commit the change: ${noUrl((e as Error).message)}`);
        }
        return finish("ok", "The user accepted the change.");
      };
      const out = await partWork(db, id, part.id, input.accept ? accept : reject);
      if (typeof out !== "boolean") return out;
      if (out) goOn(db, id, part.id, !input.accept);
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/instructions (spec.md section 6.18.2): one send starts exactly one instruct step. The text goes to Claude only.
    // ps4-plan.md WP-7 (part-session.md section 2.9): while a session run of the part runs, the text goes to the stdin of that run. Else
    // the build driver gets it as a waiting follow-up row, which the next GO picks. A mode driver takes no waiting row: endFollow reads
    // the newest follow-up row of the part as its own.
    instruct(db: Database, id: number, input: { version: number; part?: number; text: string }): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const target = instructTarget(db, t, input.part);
      const running = drivers.has(id);
      if ("held" in target) return conflict(db, id, target.error);
      if (running && !("part" in target && sessionRunning(db, target.part.id))) return conflict(db, id, WORKING);
      if ("error" in target) return conflict(db, id, target.error);
      const part = target.part;
      if (running && review.sendPart(db, id, part.id, input.text, `Your message: ${input.text}`)) {
        // spec.md section 6.18.7: a second tab with the same version gets 409.
        bump(db, id, t.version);
        changed(id);
        return { status: 202, task: dto(db, id) };
      }
      // One waiting message per part, and none beside an open follow-up: invariant 8 allows one waiting message beside the open row,
      // and a cut follow-up goes in the queue again as a new waiting row.
      if (running && (modes.has(id) || openFollow(db, part.id) !== null)) return conflict(db, id, WORKING);
      db.transaction(() => {
        const n = (db.query(Q.sends).get({ task: id, kind: "instruct" }) as { n: number }).n + 1;
        const r = insertStep(db, { task: id, part: part.id, kind: "instruct", item: `I${n}`, state: "waiting" }, now());
        const before = running ? null : blockedOf(t);
        patchStep(db, r, { instruct: { text: input.text, part: part.id, blockedBefore: before, result: null, committed: false } });
        // The version moves, so a second tab gets 409 with the current task (spec.md section 6.18.7). A waiting message keeps the reason.
        if (running) bump(db, id, t.version);
        else setBlocked(db, { task: id, version: t.version }, null, now());
      })();
      if (!running) goPart(db, id, part.id);
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/asks/:ask with change (docs/plans/task-builder-v2.md section 11.3, OVERRIDE): the assumption takes the answer
    // of the user, and one Tell Claude send takes the change to the part of the run that assumed it. A refused send changes nothing.
    changeAsk(db: Database, id: number, ask: number, input: TaskAskInput): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const row = askRow(db, id, ask);
      if (!row) return { status: 404, error: "The task has no such question." };
      const change = changeOf(row, input);
      if ("error" in change) return { status: 400, error: change.error };
      const target = instructTarget(db, t, row.part ?? undefined);
      const refused = new Error("refused");
      // A closure sets it, so the type assertion keeps TypeScript from narrowing it to the first value.
      let sent = { status: 404, error: "Task not found." } as TaskResult;
      try {
        db.transaction(() => {
          const m = moveAsk(db, id, ask, "OVERRIDE", change.answer, now());
          sent =
            m.status === 200
              ? this.instruct(db, id, { version: t.version, ...(row.part !== null && { part: row.part }), text: change.text })
              : m;
          if (sent.status !== 202) throw refused;
          // A Stop that undoes this follow-up gives the decision its state back. A build run keeps its work at a Stop, so it has no such row.
          const follow = "part" in target ? openFollow(db, target.part.id) : null;
          if (follow !== null) patchStep(db, follow, { asks: [...stepDetailOf(db, follow).asks, ask] });
        })();
      } catch (e) {
        if (e !== refused) throw e;
        return sent.status === 409 && !("task" in sent) ? conflict(db, id, sent.error) : sent;
      }
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/comments (ps6-ps7-plan.md section 3, AC-B388): the picked threads of each PR
    // (task-pr.ts sendable) go to the part session as one waiting instruct row with purpose comments, as a send of "Tell Claude" does. The comment text
    // never goes to the stdin of a running run, so a working driver refuses.
    comments(db: Database, id: number, partId: number, input: TaskCommentsInput): TaskResult {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const prs = partPrs(db, partId);
      if (!prs.length) return conflict(db, id, NO_TASK_PR);
      const target = instructTarget(db, t, partId);
      if ("error" in target) return conflict(db, id, target.error);
      if (drivers.has(id)) return conflict(db, id, WORKING);
      const runs: { pr: number; run: number }[] = [];
      const threads: InstructComments["threads"] = [];
      const changes: Parameters<typeof storeSent>[2][number][] = [];
      // build-record.md section 15.7: a free number for a thread whose ID another PR of the run has too.
      const shown = new Set<number>();
      let free = Math.max(...input.prs.flatMap((x) => x.threads));
      for (const x of input.prs) {
        const at = prs.find((p) => p.pr === x.pr);
        if (!at) return conflict(db, id, "A picked PR is no longer an open PR of this part. Load the page again.");
        const by = sendable(db, partId, x.pr, settings.config()?.userSlug ?? null);
        const picked = x.threads.flatMap((thread) => by.get(thread) ?? []);
        if (picked.length < x.threads.length) return conflict(db, id, "The comments changed. Check the groups, then send them again.");
        // One run per PR owns the new drafts: the newest one of the picked drafts.
        runs.push({ pr: x.pr, run: Math.max(...picked.map((p) => p.run)) });
        for (const [i, thread] of x.threads.entries()) {
          const { replyTo, group, anyway, place, rests } = picked[i] as (typeof picked)[number];
          changes.push({ pr: x.pr, thread, replyTo, at: changeAt(at, prs.length > 1, thread, place), rests });
          const other = runs.length > 1 ? { pr: x.pr } : {};
          const twin = shown.has(thread) ? { shown: ++free } : {};
          shown.add(thread);
          threads.push({ thread, replyTo, group, ...other, ...twin, ...(anyway && { anyway }) });
        }
      }
      const [first, ...more] = runs as [(typeof runs)[number], ...typeof runs];
      db.transaction(() => {
        const n = (db.query(Q.sends).get({ task: id, kind: "instruct" }) as { n: number }).n + 1;
        const item = `C${n}`;
        const r = insertStep(db, { task: id, part: partId, kind: "instruct", item, state: "waiting" }, now());
        const where = target.part.kind === "spec" ? "the plan" : `the code of part ${target.part.ord}`;
        storeSent(db, { task: id, part: partId, item, where, now: now() }, changes);
        patchStep(db, r, {
          instruct: {
            text: `Address the PR comments of ${target.part.kind === "spec" ? "the plan" : `part ${target.part.ord}`}`,
            part: partId,
            blockedBefore: blockedOf(t),
            result: null,
            committed: false,
            purpose: "comments",
            comments: { ...first, ...(more.length ? { more } : {}), threads, verdicts: null, drafted: false },
          },
        });
        setBlocked(db, { task: id, version: t.version }, null, now());
      })();
      goPart(db, id, partId);
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/plan-changes (docs/plans/review-v2/verdict-talk.md section 4.2), "Change the plan and fix": the draft takes the
    // verdict of the talk, and the plan change that waits with it becomes an answer of the user. The user sends the comment after that.
    takePlanChange(db: Database, id: number, input: TaskPlanChangeInput): TaskResult {
      const t = load(db, id, input.version, true);
      if ("status" in t) return t;
      const row = findingItem(db, input.item);
      const p = row?.kind === "reply" ? (JSON.parse(row.payload_json) as ReplyPayload) : null;
      const on = row && liveTaskPart(db, row.pr);
      const prs = on?.task === id ? partPrs(db, on.part, true) : [];
      const at = prs.find((x) => x.pr === row?.pr);
      if (!row || !on || !at || !p?.plan || p.revises === undefined || p.dropped)
        return conflict(db, id, "No change of the plan waits for this comment. Load the page again.");
      const change = p.plan;
      if (partEnded(db, id, on.part)) return conflict(db, id, "The PR of this comment merged or was declined, so the plan stays as it is.");
      if (sentRun(db, row.pr, p.thread).works) return conflict(db, id, "Claude works on this comment now.");
      let refused: string | null = null;
      const failed = new Error("refused");
      try {
        db.transaction(() => {
          const r = triage(db, row.id, { action: "use-revision", revision: input.revision, draft: input.draft }, now());
          if (r.status !== 200) {
            refused = r.status === 409 ? r.conflict.error : r.status === 400 ? r.error : "The verdict is gone. Load the page again.";
            throw failed;
          }
          const ask = answerHolding(shownAnswers(db, id), change.quote);
          const thread = { pr: row.pr, thread: p.thread, replyTo: p.replyTo };
          const where = changeAt(at, prs.length > 1, p.thread, placeOf(db, row.pr, p.thread));
          storeTalk(db, { task: id, part: on.part, now: now() }, { quote: change.quote, ask }, change.now, { ...thread, at: where });
          bump(db, id, t.version);
        })();
      } catch (e) {
        if (e !== failed) throw e;
        return conflict(db, id, refused ?? TASK_CHANGED);
      }
      live.broadcast("changed", { prs: [row.pr] });
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // DELETE /api/tasks/:id/plan-changes/:change, Undo: the plan counts again. Only a change from a talk that no send and no run took.
    undoPlanChange(db: Database, id: number, change: number, input: { version: number }): TaskResult {
      const t = load(db, id, input.version, true);
      if ("status" in t) return t;
      if (t.state === "done" || t.state === "failed") return conflict(db, id, TASK_STATE_TEXT[t.state]);
      if (drivers.has(id)) return conflict(db, id, WORKING);
      const c = userChanges(db, id).find((x) => x.id === change);
      if (c && partEnded(db, id, c.part)) return conflict(db, id, "The PR of this change merged or was declined, so Undo is not possible.");
      if (c?.file?.path) return conflict(db, id, "The plan file has this change already, so Undo is not possible.");
      if (!dropChange(db, id, change)) return conflict(db, id, "Claude started with this change already, so Undo is not possible.");
      bump(db, id, t.version);
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/ci (jenkins-logs.md section 5, JL-1): a look at one red build with the pasted end of its log. Without
    // one, the app reads the log from the CI server (JL-3), and stop ends that read. The log goes into the ci folder of the task and into
    // context/ci-log.md, never into SQLite or the prompt.
    async ci(db: Database, id: number, partId: number, input: TaskCiInput, stop?: AbortSignal): Promise<TaskResult> {
      const t0 = load(db, id, input.version);
      if ("status" in t0) return t0;
      const at = redBuild(db, t0, partId, input.pr);
      if ("error" in at) return conflict(db, id, at.error);
      const to = db.query(Q.prTarget).get({ id: input.pr }) as { target_branch: string; target_head: string | null };
      // The settings read each stored token here, so redacted() knows it.
      const [now0, target] = await Promise.all([
        buildsNow(at.build.head),
        buildsNow(to.target_head),
        settings.jira().catch(() => null),
        settings.jenkins().catch(() => null),
      ]);
      const list = now0 ?? at.build.builds;
      const red = stillRed(list, input.build);
      if ("error" in red) return conflict(db, id, red.error);
      // A rebuild moves the link of the status, so the app reads only a link that Bitbucket gave at this click.
      const got = input.log !== undefined ? null : now0 ? await readCiLog(settings, red.status.url, stop) : { error: CI_LINK_OLD };
      if (got && "error" in got) {
        const r = conflict(db, id, got.error);
        return r.status === 409 ? { ...r, paste: true } : r;
      }
      if (got && stop?.aborted) return conflict(db, id, CI_READ_ENDED);
      const text = got ? tailText(got.text, MAX_LOG_BYTES) : tailText(redacted(input.log ?? ""), OUTPUT_TAIL);
      const read = got && (got.cut || text !== got.text ? "tail" : "whole");
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const still = redBuild(db, t, partId, input.pr);
      if ("error" in still) return conflict(db, id, still.error);
      const facts = ciFacts(db, at.on, buildList(list ?? [], buildTotal(at.build.counts)), to.target_branch, target);
      const row = db.transaction(() => {
        const { n } = db.query(Q.attempt).get({ part: partId, ...LOOK }) as { n: number };
        const r = insertStep(db, { task: id, part: partId, ...LOOK, attempt: n, state: "waiting" }, now());
        const { key, name, url } = red.status;
        patchStep(db, r, {
          look: {
            pr: input.pr,
            head: at.build.head,
            build: { ...(key && { key }), name, url },
            log: `${r}.log`,
            ...(read && { read }),
            ...facts,
          },
        });
        const file = ciLogPath(db, id, `${r}.log`);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
        bump(db, id, t.version);
        return r;
      })();
      // The end of a part or a merge can ask for the next part during the look, and start() drops that call.
      if (start(db, id, () => driveLook(db, id, partId, row), "look"))
        void drivers.get(id)?.then(() => {
          goNext(db, id);
        });
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/ci/fix: the fix of a finding, as one waiting instruct row with purpose ci. The user chose it, so the
    // PR grant treats it as every other request (grant.ts G14).
    async ciFix(db: Database, id: number, partId: number, input: TaskCiFixInput): Promise<TaskResult> {
      const t0 = load(db, id, input.version);
      if ("status" in t0) return t0;
      const row = db.query(Q.step).get({ id: input.step, task: id }) as StepRow | null;
      const look = row?.part === partId && row.kind === LOOK.kind ? stepDetailOf(db, row.id).look : null;
      if (!look?.result) return conflict(db, id, CI_NO_FINDING);
      const at = redBuild(db, t0, partId, look.pr);
      if ("error" in at) return conflict(db, id, at.error);
      if (at.build.head !== look.head) return conflict(db, id, CI_NO_FINDING);
      const red = stillRed((await buildsNow(look.head)) ?? at.build.builds, look.build.key ?? look.build.name);
      if ("error" in red) return conflict(db, id, red.error);
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const still = redBuild(db, t, partId, look.pr);
      if ("error" in still) return conflict(db, id, still.error);
      db.transaction(() => {
        const n = (db.query(Q.sends).get({ task: id, kind: "instruct" }) as { n: number }).n + 1;
        const r = insertStep(db, { task: id, part: partId, kind: "instruct", item: `B${n}`, state: "waiting" }, now());
        patchStep(db, r, {
          instruct: {
            text: `Fix the build of part ${at.part.ord}`,
            part: partId,
            blockedBefore: blockedOf(t),
            purpose: "ci",
            ci: {
              ...{ pr: look.pr, head: look.head, build: look.build, text: null, look: input.step },
              source: look.read ? "server" : "paste",
            },
          },
        });
        setBlocked(db, { task: id, version: t.version }, null, now());
      })();
      goPart(db, id, partId);
      changed(id);
      return { status: 202, task: dto(db, id) };
    },

    // PUT /api/tasks/:id/base after the build started (spec.md section 6.16.7, "Pick a base branch"): only the repository whose base the
    // pre-flight did not find, and only before its first push and PR. Before any part, the new head becomes the base commit. Else
    // task_base_change makes the next update of each started part rebase its commits from the old base commit onto the new base.
    async base(db: Database, id: number, input: { version: number; taskRepo?: number; branch: string }): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      const b = blockedOf(t);
      const rows = taskRepos(db, t);
      const row = rows.find((r) => (input.taskRepo === undefined ? r.role === "main" : r.id === input.taskRepo));
      if (b?.kind !== "preflight" || !b.base || !row || row.id !== b.base.taskRepo)
        return conflict(db, id, "The base branch changes only before the build.");
      if (drivers.has(id)) return conflict(db, id, BUSY);
      const main = row.role === "main";
      const project = row.project ?? t.project;
      const repo = row.repo ?? t.repo;
      const name = `${project}/${repo}`;
      const no = pickRefusal(db, id, row, name, b.base.branch);
      if (no) return conflict(db, id, `${no} in More.`);
      if (input.branch === b.base.branch) return conflict(db, id, b.text);
      let head: string | null = null;
      try {
        const remote = await review.taskRemote(project, repo);
        const sent = sentBranches(db, id, { project, repo }, main);
        const there = await remoteBranches(dataDir, remote, [input.branch, ...sent]);
        const late = sent.find((x) => there.has(x));
        if (late) return conflict(db, id, sentText(late, name, "pick the base branch"));
        if (there.has(input.branch)) head = await fetchBase(dataDir, id, { row, project, repo, base: input.branch } as UpdateRepo, remote);
      } catch (e) {
        return conflict(db, id, `Cannot read the branches of ${name}. ${noUrl((e as Error).message)}`);
      }
      if (!head) return conflict(db, id, `${input.branch} does not exist in ${name}.`);
      const newHead = head;
      const error = db.transaction((): string | null => {
        const cur = taskRow(db, id);
        if (!cur || cur.version !== input.version) return TASK_CHANGED;
        if (drivers.has(id)) return BUSY;
        // A submodule starts at the gitlink of its parent, not at its base head, so it always takes the update.
        const fresh = parts(db, id).length === 0 && row.role !== "submodule";
        if (main) {
          const base = fresh ? newHead : cur.base_commit;
          db.query(Q.target).run({ id, branch: input.branch, base });
          saveMainRepo(db, cur, input.branch, base, now());
          db.query(Q.partBranch).run({ task: id, branch: input.branch });
        } else {
          db.query(Q.repoBranch).run({ id: row.id, branch: input.branch, base: fresh ? newHead : row.base_commit });
          db.query(Q.prBranch).run({ repo: row.id, branch: input.branch });
        }
        if (!fresh) db.query(Q.basePicked).run({ task: id, id: row.id, main: main ? 1 : 0 });
        db.query(Q.laterBase).run({ id: row.id });
        setBlocked(db, { task: id, version: cur.version }, null, now());
        return null;
      })();
      if (error) return conflict(db, id, error);
      log(`Task ${id}: the base branch of ${name} is now ${input.branch}.`);
      if (free(db, id)) kick(db, id, true);
      changed(id);
      return { status: 200, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/update (spec.md section 6.18.6): 409 when no base moved and no PR reports conflicts. want "branch":
    // POST /api/tasks/:id/parts/:part/their-commits (get-commits.md), 409 when the server has no commit to get. "Try again" on the reason of
    // such an update takes the first route.
    async update(db: Database, id: number, partId: number, input: { version: number }, want?: UpdateFrom): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      if (drivers.has(id)) return conflict(db, id, WORKING);
      if (opts.opening?.(id)) return conflict(db, id, OPENING);
      // A base check of the Task view fetches into the same refs: the update waits for it.
      await checking.get(id);
      const target = updateTarget(db, t, partId);
      if ("error" in target) return conflict(db, id, target.error);
      const from = want ?? triedFrom(db, blockedOf(t));
      const moves = (await refreshBases(db, id)).filter((m) => m.part === partId);
      const cur = taskRow(db, id) as TaskRow;
      const bases = taskDto(db, cur).parts.find((x) => x.id === partId)?.bases ?? [];
      if (from) {
        // refreshBases gives only the repositories before a failed read.
        if (moves.length < bases.length) return conflict(db, id, "The app could not read the branches on the server. Try again.");
        if (!moves.some((m) => m.theirs || m.rewritten || m.dropped)) return conflict(db, id, `${NOTHING_NEW}.`);
      } else if (!moves.some((m) => m.newCommits > 0) && !bases.some((b) => b.conflicted || b.changed)) {
        const gone = moves.find((m) => m.gone)?.gone;
        if (gone) return conflict(db, id, gone);
        const names = [...new Set(bases.map((b) => b.branch))];
        return conflict(db, id, names.length === 1 ? `${names[0]} has no new commits.` : "The base branches have no new commits.");
      }
      const again = load(db, id, cur.version);
      if ("status" in again) return again;
      if (drivers.has(id)) return conflict(db, id, WORKING);
      if (opts.opening?.(id)) return conflict(db, id, OPENING);
      const ready = updateTarget(db, again, partId);
      if ("error" in ready) return conflict(db, id, ready.error);
      beginUpdate(db, id, partId, again.version, from);
      return { status: 202, task: dto(db, id) };
    },

    // POST /api/tasks/:id/parts/:part/update/undo (spec.md section 6.18.3, Checks): every repository goes back to its head before the
    // update, and base_commit comes back. 409 after the next push.
    async undoUpdate(db: Database, id: number, partId: number, input: { version: number }): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      if (drivers.has(id)) return conflict(db, id, WORKING);
      const u = undoTarget(db, t, partId);
      if ("error" in u) return conflict(db, id, u.error);
      // The undo writes no step row, so Skip and Start again see the part busy only through the claim.
      enter(active, id, u.part.id);
      const work = (async (): Promise<string | null> => {
        const part = parts(db, id).find((p) => p.id === u.part.id) as PartRow;
        const c = await context(db, t, part, "update");
        for (const h of u.detail.postHeads) {
          const tree = c.trees.find((x) => x.row.id === h.taskRepo);
          if (tree?.wt && (await headOf(tree.wt)) !== h.head) return "The branch changed after the update.";
        }
        await keepWork(db, id, part.id, c.trees, u.step, u.detail.preHeads, true);
        await restoreUpdate(db, c, u.detail.preHeads, sayOn(db, u.step));
        db.transaction(() => {
          const aside = stepDetailOf(db, u.step).aside.filter((a) => !isVersionNote(a));
          patchStep(db, u.step, { update: { ...u.detail, undone: true }, aside });
          const cur = taskRow(db, id) as TaskRow;
          // AC-WAR44: the Undo does not bring back a missing base branch, so the reason of a PR click stays.
          const b = blockedOf(cur);
          setBlocked(db, { task: id, version: cur.version }, clickReason(b) ? b : null, now());
        })();
        await countLines(await context(db, taskRow(db, id) as TaskRow, part, "update"));
        return null;
      })();
      const held = work.then(
        () => undefined,
        () => undefined,
      );
      drivers.set(id, held);
      try {
        const error = await work;
        if (error) return conflict(db, id, error);
      } catch (e) {
        return conflict(db, id, `The app could not undo the update: ${noUrl((e as Error).message)}`);
      } finally {
        leave(active, id, u.part.id);
        if (drivers.get(id) === held) drivers.delete(id);
        goNext(db, id);
        changed(id);
      }
      // AC-PRG109: the commits that the Undo took out are new again. The answer does not wait for the server. A driver checks at its end.
      if (!closing && !checking.has(id) && !drivers.has(id)) void check(db, id);
      return { status: 200, task: dto(db, id) };
    },

    // DELETE /api/tasks/:id/copies: the user deletes the patches folder. The claim keeps each driver away, so no new copy goes too.
    async dropCopies(db: Database, id: number, input: { version: number }): Promise<TaskResult> {
      const t = load(db, id, input.version);
      if ("status" in t) return t;
      if (drivers.has(id)) return conflict(db, id, WORKING);
      const work = deleteCopies(dataDir, db, id);
      const held = work.catch(() => undefined);
      drivers.set(id, held);
      try {
        await work;
      } catch (e) {
        return conflict(
          db,
          id,
          `The app could not delete every old copy. Close each program that uses them, then try again. ${noUrl((e as Error).message)}`,
        );
      } finally {
        if (drivers.get(id) === held) drivers.delete(id);
        goNext(db, id);
        changed(id);
      }
      return { status: 200, task: dto(db, id) };
    },

    // GET /api/tasks/:id (spec.md section 6.18.5): a base check in the background, at most once per BASE_CHECK_AGE per task.
    baseCheck(db: Database, id: number) {
      const last = baseCheckOf(db, id);
      const t = taskRow(db, id);
      if (closing || checking.has(id) || drivers.has(id) || (last && now() - last.at < BASE_CHECK_AGE_MS)) return;
      if (!t || (t.state !== "implementing" && t.state !== "ready")) return;
      setBaseMoves(db, id, last?.moves ?? [], now());
      check(db, id);
    },

    // POST /api/tasks/:id/base-check (spec.md section 6.18.5): the base check before the PR dialog, without the BASE_CHECK_AGE limit. A
    // running check gives its result. A working driver runs its own check at its end.
    async checkBases(db: Database, id: number): Promise<TaskResult> {
      if (!taskRow(db, id)) return { status: 404, error: "Task not found." };
      if (!closing && !drivers.has(id)) await (checking.get(id) ?? check(db, id));
      return { status: 200, task: dto(db, id) };
    },

    // The first open of the database: the updates that a restart stopped (spec.md section 6.18.4, Restart), and the timers of the armed
    // usage reasons (part-session.md section 9.5). A past resumeAt fires at once.
    recover(db: Database) {
      for (const { task } of db.query(Q.restartTasks).all() as { task: number }[])
        start(db, task, async () => {
          try {
            await recoverUpdates(db, task);
          } catch (e) {
            const why = noUrl((e as Error).message);
            log(`Task ${task}: could not reset the update that a restart stopped: ${why}`);
            if (e instanceof UpdateStuck || e instanceof HandStop) stuckReason(db, task, e);
          }
        });
      for (const { id } of db.query(Q.armed).all() as { id: number }[]) rearm(db, id);
      // The next sync cycle starts the part when nothing holds it.
      for (const { id } of db.query(Q.oldWait).all() as { id: number }[]) reason(db, id, null);
    },

    // spec.md section 6.35: Reopen gives back the reason of the task. An armed usage reason gets its timer again.
    reopened: (id: number) => changed(id),
    // spec.md section 6.18.2, Ended part: the sync moved the parts of the task. The merge that ends a task leaves no form that can call
    // goOn, so the check of the folder runs here for the part of the waiting reason.
    partsMoved(db: Database, id: number) {
      const t = taskRow(db, id);
      const on = t && partOf(db, blockedOf(t));
      const part = parts(db, id).find((p) => p.id === on);
      if (part) noteEnded(db, id, part);
    },
    // AC-PRG194, after each sync cycle: tells how many commits of a merged part no server has, once for each head. A run that ended after
    // the merge, a push that was refused, and commits that nobody pushed leave them.
    async noteUnsent(db: Database) {
      const rows = db.query(Q.unsentParts).all() as { id: number; task: number; source: string | null }[];
      for (const { id: partId, task: id, source } of rows) {
        if (closing || drivers.has(id) || noting.has(partId)) continue;
        noting.add(partId);
        try {
          const t = taskRow(db, id) as TaskRow;
          const part = parts(db, id).find((p) => p.id === partId) as PartRow;
          const head = part.head as string;
          const cache = cachePath(longPath(dataDir), { project: t.project, repo: t.repo, id });
          const there = [part.pushed, source].filter((h) => h !== null);
          // Every ref under refs/rl/ apart from the backups holds a head that the app fetched.
          const known = ["--exclude=refs/rl/task/*/backup/*", "--glob=refs/rl/*"];
          const n = await countOf(dataDir, cache, ["--ignore-missing", head, "--not", ...there, ...known]).catch((e) => {
            log(`Task ${id}: cannot count the commits of part ${part.ord}: ${noUrl((e as Error).message)}`);
            return null;
          });
          const { id: last } = db.query(Q.lastStep).get({ part: partId }) as { id: number | null };
          if (last === null) continue;
          const name = partNames(t.key, parts(db, id)).get(partId)?.text ?? t.key;
          const folder = join(partDir(dataDir, db, id, part.ord), "repo");
          // The user deleted the folder, so the sentence would name nothing.
          const gone = !existsSync(folder);
          const what = n === null ? "Some commits" : plural(n, "commit");
          const text =
            n === 0 || gone
              ? null
              : `${what} of ${name} ${n === 1 ? "is" : "are"} not on the server. The PR merged before the app pushed ${n === 1 ? "it" : "them"}. The branch ${part.branch} in the folder ${folder} has ${n === 1 ? "it" : "them"}. If you need the change, push that branch with git and open a new PR on Bitbucket.`;
          patchStep(db, last, { unsent: { head, text }, ...(text && { notes: [...stepDetailOf(db, last).notes, text] }) });
          if (text) changed(id);
        } finally {
          noting.delete(partId);
        }
      }
    },
    // Resolves when the build of the task waits or ends.
    idle(id: number): Promise<void> {
      return drivers.get(id) ?? Promise.resolve();
    },
    // AC-LG62: true while something works on the task, or while a merged part has a folder. endParts then ends the task.
    endsLater: (db: Database, id: number) => drivers.has(id) || !!opts.opening?.(id) || foldersLeft(db, id),
    // true while a driver works on the task.
    running: (id: number) => drivers.has(id),
    // ps4-plan.md WP-7: TaskPartDto.instructRun, by the rules of instruct() before its write. live: the live gate is on, so the send goes
    // to the stdin of the session run of the part; a failed write still falls back as instruct() does. queued: the send waits as the
    // message of the part. null: no driver works, or the send gets 409.
    instructRun(db: Database, id: number, partId: number): "live" | "queued" | null {
      const t = taskRow(db, id);
      if (!t || !drivers.has(id)) return null;
      const target = instructTarget(db, t, partId);
      if ("error" in target || !sessionRunning(db, partId)) return null;
      if (review.sessionGates.live) return "live";
      return modes.has(id) || openFollow(db, partId) !== null ? null : "queued";
    },

    // spec.md section 6.38, guard G5: the guard of GO that holds for the part at rest, null for none. checks also stands for each guard
    // that no other word names: "Run the checks again" starts the work of every guard. It only reads: it throws OffBranch for a worktree
    // that is not on its branch (AC-PRG54). leftFiles and matchBase do the same.
    async dueWork(db: Database, id: number, partId: number): Promise<"setup" | "checks" | "review" | null> {
      const t = taskRow(db, id);
      const part = t ? parts(db, id).find((p) => p.id === partId) : undefined;
      if (!t || !part || part.adopted) return "checks";
      const facts = await factsOf(await context(db, t, part, "build", true));
      if (!phaseMachine.resolveState({ value: "idle", context: facts }).can({ type: "GO" })) return null;
      return facts.setup ? "setup" : facts.review && !facts.checks ? "review" : "checks";
    },

    // spec.md AC-PRG270: the changed repositories of a part by task_repo ID, 0 for the main repository. It only reads, as dueWork.
    async changedRepos(db: Database, id: number, partId: number): Promise<Set<number>> {
      const c = await context(db, taskRow(db, id) as TaskRow, parts(db, id).find((p) => p.id === partId) as PartRow, "build", true);
      return new Set([...((await mainChanged(c)) ? [0] : []), ...(await changedSubs(c)).map((s) => s.tree.row.id)]);
    },

    // spec.md section 6.38, AC-PRG33: fresh: the new files that the last checks saw and that HEAD does not hold, also when they are gone
    // now, and the untracked files on disk. changed: the tracked files with a change on disk (AC-PRG266). goes: see leftIn. Without the files of the app and
    // of the setup and check commands, unless their content changed after the commands (AC-PRG47). A push does not send them.
    async leftFiles(db: Database, id: number, partId: number): Promise<{ fresh: string[]; changed: string[]; goes: boolean }> {
      const c = await context(db, taskRow(db, id) as TaskRow, parts(db, id).find((p) => p.id === partId) as PartRow, "build", true);
      const left = await leftIn(c);
      const paths = (fresh: boolean) => new Set(left.filter((l) => l.fresh === fresh).map((l) => l.p));
      const out = paths(true);
      const gate = db.query(Q.lastGate).get({ part: partId }) as { id: number } | null;
      const rest = new Set(gate ? stepDetailOf(db, gate.id).newFiles.filter((p) => !out.has(p)) : []);
      // The deepest repository first, so the main repository takes the paths of no other one.
      for (const t of [...c.trees].sort((a, b) => b.full.length - a.full.length)) {
        const mine = [...rest].filter((p) => t.full === "" || p.startsWith(`${t.full}/`));
        if (!t.wt || !mine.length) continue;
        const held = new Set((await wtGit(t.wt, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD"])).split("\0"));
        for (const p of mine) {
          rest.delete(p);
          if (!held.has(t.full ? p.slice(t.full.length + 1) : p)) out.add(p);
        }
      }
      for (const p of rest) out.add(p);
      return { fresh: [...out].sort(), changed: [...paths(false)].sort(), goes: !out.size && left.every((l) => l.goes) };
    },

    // spec.md AC-PRG258. It only reads, as dueWork. No click of a spec part records a merge by hand, so its text names none.
    async offCommits(db: Database, id: number, partId: number): Promise<string[]> {
      const c = await context(db, taskRow(db, id) as TaskRow, parts(db, id).find((p) => p.id === partId) as PartRow, "build", true);
      return (await offWork(c)).map((x) => (c.part.kind === "spec" ? x.where : `${x.where} ${x.keep}.`));
    },

    // AC-PRG264: the repositories of a spec part whose folder is at another commit than the rows, and those with a change that is not in a
    // commit. dueWork sees neither, because a spec part runs no checks.
    async specWork(db: Database, id: number, partId: number): Promise<{ moved: string[]; changed: string[] }> {
      const c = await context(db, taskRow(db, id) as TaskRow, parts(db, id).find((p) => p.id === partId) as PartRow, "build", true);
      // HEAD comes last, so a commit by hand between the two reads shows in one of them.
      const changed = await uncommittedIn(c);
      return { moved: await foreignRepos(db, partId, c.trees), changed };
    },

    uncommitted,
    specDiff,

    // spec.md section 6.7, Line endings, Repair: pr.ts runs it before each push and PR create of a part.
    async matchBase(db: Database, id: number, partId: number) {
      const t = taskRow(db, id);
      const part = t ? parts(db, id).find((p) => p.id === partId) : undefined;
      if (t && part && !part.adopted) await matchBase(await context(db, t, part, "build", true));
    },
    // The user action routes call it first. The waiting state shows before the driver ends its base check, so the route waits for that
    // check. A driver that still runs a step is not awaited, and the route refuses as before.
    async settle(id: number) {
      if (ending.has(id)) await drivers.get(id);
    },

    // At app stop (review.stop()): no new step, the checks are killed, and the drivers end.
    async shutdown() {
      closing = true;
      for (const u of usageTimers.values()) clearTimeout(u.timer);
      usageTimers.clear();
      for (const id of [...aborts.keys()]) abortChecks(id);
      for (const w of slotWaits.values()) w();
      await Promise.all([...drivers.values(), ...checking.values()]);
    },
  };
}

export type TaskLoop = ReturnType<typeof createLoop>;
