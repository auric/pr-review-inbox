// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Build a Jira task (docs/plans/review-v2/spec.md sections 6.2, 6.3, and 6.5): the stored values and the results of the task runs.
// zod parses the CLI output. The CLI gets aiJsonSchema(schema).
import { z } from "zod";
import { aiJsonSchema, exact } from "./caps";
import { coverage, MAX_FINDINGS, MAX_QUESTION } from "./review";

export const TASK_STATES = ["interview", "spec_draft", "implementing", "ready", "done", "stopped"] as const;
export type TaskState = (typeof TASK_STATES)[number];
// task-stops.md section 3.2: how the user ends a task.
export const TASK_ENDS = ["finished", "abandoned"] as const;
export type TaskEnd = (typeof TASK_ENDS)[number];

export const PART_STATES = [
  "planned",
  "implementing",
  "self_reviewed",
  "pr_open",
  "changes_requested",
  "approved",
  "merged",
  "declined",
  "abandoned",
] as const;
export type PartState = (typeof PART_STATES)[number];
// The part states with a built head. The loop, the PR opener, and the scheduler read this one set.
export const BUILT_PARTS: ReadonlySet<PartState> = new Set<PartState>(["self_reviewed", "pr_open", "changes_requested", "approved"]);

export const STEP_STATES = ["waiting", "running", "ok", "failed", "cancelled", "skipped"] as const;
export type StepState = (typeof STEP_STATES)[number];

export const TASK_SIZES = ["small", "medium", "large"] as const;
export type TaskSize = (typeof TASK_SIZES)[number];
export const SIZE_SOURCES = ["claude", "rule", "user"] as const;
export type SizeSource = (typeof SIZE_SOURCES)[number];

export const PART_KINDS = ["spec", "contract", "part", "cleanup", "spike", "single"] as const;
export type PartKind = (typeof PART_KINDS)[number];

export const STEP_KINDS = [
  "interview",
  "spec",
  "tests",
  "implement",
  "check",
  "fix",
  "review",
  "commit",
  "push",
  "pr",
  "retarget",
  "rebase",
  "replan",
  "question",
  "spec_change",
  "size",
  // spec.md section 6.18: Tell Claude, Update from the base branch, and the resolve step of a conflict.
  "instruct",
  "update",
  "resolve",
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

// The stop reason of a cancelled task run. A task that stops with it gives no notification.
export const RUN_CANCELLED = "The run was cancelled.";

export const TASK_EVENT_KINDS = ["needs_you", "part_ready", "spec_approved"] as const;
export type TaskEventKind = (typeof TASK_EVENT_KINDS)[number];

export const QUESTION_SOURCES = ["interview", "loop"] as const;
export type QuestionSource = (typeof QUESTION_SOURCES)[number];
// docs/plans/task-builder-v2.md section 11.3: the states of an ask (task_question.state). assumed: Claude decided it and went on.
export const ASK_STATES = ["open", "assumed", "answered", "overridden", "withdrawn"] as const;
export type AskState = (typeof ASK_STATES)[number];
// Section 7.3: the caps of one run result.
export const ASKS_MAX = 3;
export const ASSUMPTIONS_MAX = 10;
// The note of a changed assumption. The other lines of its Tell Claude text take at most 1000 characters of MAX_INSTRUCTION.
export const ASK_NOTE_MAX = MAX_QUESTION - 1000;

// The run kinds of task runs. Each task run is a review_run row with task set and pr NULL. A self-review is kind review.
export const TASK_RUN_KINDS = ["interview", "spec", "implement"] as const;
export type TaskRunKind = (typeof TASK_RUN_KINDS)[number];

// part-session.md section 2.19: card (small) and brief (medium). plan: a small plan stored before PS9.
export const TASK_DOCS = ["design", "spec", "tasks", "plan", "brief", "card"] as const;
export type TaskDoc = (typeof TASK_DOCS)[number];

// The run limits (limits.md decision 3). Settings > App "Run limits" holds reviewMinutes and runsAtOnce, Settings > Tasks the rest.
// config.json keeps only the changed ones, and the app ignores a key that is not here. def: the value while unset. reviewMinutes: the time of each Claude run that is not a task step. runsAtOnce: the slots of the
// run pool (spec.md section 6.26). part-session.md section 2.18: sessionContextCap in tokens and sessionTurns (--max-turns of one session
// run); the profile turn cap goes up to 2000 (BRIEF.md). off: NO_LIMIT is a valid value. No limit has it now.
export const RUN_LIMITS = {
  reviewMinutes: { def: 60, min: 10, max: 240 },
  interviewRounds: { def: 2, min: 1, max: 5 },
  testFixTries: { def: 3, min: 1, max: 10 },
  planTurns: { def: 80, min: 20, max: 500 },
  runsAtOnce: { def: 3, min: 1, max: 10 },
  sessionContextCap: { def: 100_000, min: 20_000, max: 500_000 },
  sessionTurns: { def: 500, min: 50, max: 1000 },
} as const;
export type RunLimitKey = keyof typeof RUN_LIMITS;
export type RunLimits = Record<RunLimitKey, number>;
export const RUN_LIMIT_KEYS = Object.keys(RUN_LIMITS) as RunLimitKey[];
// The values of a stored partial object, with the default for each missing key.
export const runLimitsOf = (stored: Partial<RunLimits> | undefined): RunLimits =>
  Object.fromEntries(RUN_LIMIT_KEYS.map((k) => [k, stored?.[k] ?? RUN_LIMITS[k].def])) as RunLimits;
export const NO_LIMIT = 0;
export const canTurnOff = (k: RunLimitKey) => "off" in (RUN_LIMITS[k] as object);
// A time limit in ms. NO_LIMIT gives Infinity, which RUN_TIME_MAX_MS caps for one Claude process.
export const minutesMs = (minutes: number) => (minutes === NO_LIMIT ? Number.POSITIVE_INFINITY : minutes * 60_000);
// true: a whole number inside the bounds of the key, or NO_LIMIT for a key that can be off.
export const runLimitOk = (k: RunLimitKey, n: number) =>
  Number.isInteger(n) && ((n === NO_LIMIT && canTurnOff(k)) || (n >= RUN_LIMITS[k].min && n <= RUN_LIMITS[k].max));
// The value of a run limit field, else null.
export function runLimitValue(k: RunLimitKey, text: string): number | null {
  const n = Number(text.trim());
  return text.trim() !== "" && runLimitOk(k, n) ? n : null;
}
// The value of a typed run limit, else null. NO_LIMIT comes only from the "No limit" box of the field.
export function typedLimit(k: RunLimitKey, text: string): number | null {
  const n = runLimitValue(k, text);
  return n === NO_LIMIT ? null : n;
}
// The hard limit of one Claude process (240 min): the largest time that a setting can give. part-session.md section 2.10: it also caps
// each session run of a task, which has no other time limit.
export const RUN_TIME_MAX_MS = RUN_LIMITS.reviewMinutes.max * 60_000;
// Round 1 asks at most 8 questions, each later round at most 4.
export const INTERVIEW_ROUNDS = RUN_LIMITS.interviewRounds.def;
export const INTERVIEW_QUESTIONS = [8, 4] as const;
// spec.md section 0, STEP_TURNS: the turn caps of the interview and spec runs.
export const INTERVIEW_TURNS = 30;
export const SPEC_TURNS = RUN_LIMITS.planTurns.def;
// spec.md section 6.3: the defaults of repo_task_settings. CHECK_TIMEOUT in seconds.
export const TASK_DEFAULTS = { specDir: "specs/{key}/", lineBudget: 400, maxOpen: 2, approvals: 1 } as const;
// spec.md section 6.7, AC-B161: the test files of a tests step while repo_task_settings.test_globs_json is NULL. gitignore(5) rules.
// Case matters: *Test.* must not match latest.go.
export const DEFAULT_TEST_GLOBS = [
  "test/",
  "tests/",
  "unittest/",
  "unittests/",
  "__tests__/",
  "spec/",
  "testing/",
  "*_test.*",
  "*_tests.*",
  "test_*.*",
  "*.test.*",
  "*.spec.*",
  "*Test.*",
  "*Tests.*",
  "*_unittest.*",
] as const;
// The limits of repoTaskSettingsInput.testGlobs: globs per list and characters per glob.
export const TEST_GLOBS_MAX = 50;
export const TEST_GLOB_MAX = 200;
// spec.md section 6.16: the whole branch name with its suffix, one prefix, the prefix list, and one page of the branch search.
export const BRANCH_MAX = 100;
export const PREFIX_MAX = 40;
export const PREFIXES_MAX = 50;
export const BRANCH_PAGE = 25;
// spec.md section 6.16.1: Settings > Tasks "Branch prefixes". The first one starts selected on the plan screen.
export const DEFAULT_BRANCH_PREFIXES = ["feature/", "bugfix/", "hotfix/"] as const;
// spec.md section 6.16.4: a taken name gets -2 to -99.
export const BRANCH_SUFFIX_MAX = 99;
// spec.md section 6.16.5: the repository list stops after 10 pages of 100. A spec run proposes at most 2 other repositories.
export const REPO_PAGE = 100;
export const REPO_LIST_MAX = 1000;
export const PROPOSALS_MAX = 2;
// spec.md section 6.22.2: a map symbol passes within SYMBOL_NEAR lines of its line. A plan keeps at most APP_CHECKS_MAX app checks.
export const SYMBOL_NEAR = 5;
export const APP_CHECKS_MAX = 40;
// spec.md section 6.22.4: the caps of context/related-work.md. COMMITS, PRS, and BRANCHES count per key, FILES per commit.
export const RELATED_COMMITS = 20;
export const RELATED_FILES = 10;
export const RELATED_PRS = 20;
export const RELATED_BRANCHES = 10;
export const RELATED_BYTES = 16 * 1024;
export const RELATED_LOG_MS = 30_000;
// spec.md section 6.22.5: the plan check run and context/plan-check.md.
export const PLAN_PROBLEMS_MAX = 15;
export const PLAN_CHECK_TURNS = 40;
export const PLAN_CHECK_BYTES = 64 * 1024;

// spec.md section 6.16.5: the repositories of a task (task_repo.role, task_repo.access) and the reasons that the plan screen shows.
export const REPO_ROLES = ["main", "submodule", "added"] as const;
export type RepoRole = (typeof REPO_ROLES)[number];
export const REPO_ACCESS = ["edit", "read", "none"] as const;
export type RepoAccess = (typeof REPO_ACCESS)[number];
export const REPO_REASON = {
  noWrite: "The token cannot push to it.",
  nested: "It is a nested submodule. Only first-level submodules are editable.",
  otherServer: "It comes from another server.",
  noMatch: "Its URL matches no repository on your Bitbucket server.",
  twice: (path: string) => `The same repository is already in the task at ${path}.`,
  noBranch: "Its pinned commit is on no branch of the server.",
  left: "The main repository no longer has this submodule.",
} as const;
// spec.md section 6.3: the time limit of one app-run command. Setup and build get more time by default, because they download and build.
export const CHECK_TIMEOUT_SEC = 600;
export const SETUP_TIMEOUT_SEC = 3600;
export const BUILD_TIMEOUT_SEC = 3600;
export const COMMAND_TIMEOUT_MAX_SEC = 4 * 3600;
export const defaultTimeoutSec = (kind: CommandKind) =>
  kind === "setup" ? SETUP_TIMEOUT_SEC : kind === "build" ? BUILD_TIMEOUT_SEC : CHECK_TIMEOUT_SEC;
// A time limit in minutes for the UI and the status text, such as "10 min" or "0.5 min".
export const limitText = (sec: number) => `${Math.round((sec / 60) * 100) / 100} min`;
// spec.md section 6.3: the env variable of the shared task folder (repo_task_settings.task_cache).
export const TASK_CACHE_ENV = "REVIEW_LOOP_TASK_CACHE";
// spec.md section 0: the turn caps of the Claude steps of a part (STEP_TURNS), and the output of one command (OUTPUT_TAIL: stored
// bytes; FAILURE_TAIL: bytes in context/failure.md). A build run of a part session takes RUN_LIMITS.sessionTurns. Old step rows can
// have the kind tests.
export const STEP_MODES = ["implement", "fix", "instruct", "resolve"] as const;
export type StepMode = (typeof STEP_MODES)[number];
export const STEP_TURNS: Record<Exclude<StepMode, "implement">, number> = { fix: 40, instruct: 80, resolve: 40 };
// part-session.md sections 2.2 and 9.3.3: why a session run runs. The phase of an open step row follows from its kind and purpose.
export const SESSION_PURPOSES = [
  "build",
  "continue",
  "checks",
  "critic",
  "review",
  "message",
  "points",
  "comments",
  "ci",
  "resolve",
  // fix-setup-checks.md section 5.2: a read-only run that looks for why a setup or check command fails.
  "repair",
  // jenkins-logs.md section 4: a read-only run that looks for the cause of a red build.
  "look",
] as const;
export type SessionPurpose = (typeof SESSION_PURPOSES)[number];
// fix-setup-checks.md section 5.3: the repair rows of one part after its restart mark that the user started.
export const REPAIR_MAX = 3;
// fix-setup-checks.md section 5.3: the reasons that offer "Let Claude find a fix".
export const REPAIR_REASONS = [
  "red/setup",
  "red/setup_time",
  "red/check_env",
  "red/check_time",
  "red/checks",
  "question/red_before",
] as const;
// The reasons of red checks of a part. Each one offers "Run the checks again", which runs the checks and starts no fix run (StepDetail
// rerun). A check row of such a reason with a command that setup can make and that was not found offers "Run setup again" too.
export const CHECK_STOPS = ["red/checks", "red/check_env", "red/check_time", "red/update", "question/red_before"] as const;
// skip-check.md section 5: the reasons that offer "Skip for this part" on a red check.
export const SKIP_STOPS = [...CHECK_STOPS, "question/no_change"] as const;
// checks.ts program(): the reason of a command that it did not find.
export const notFound = (argv0: string) => `Not found: ${argv0}`;
// checks.ts hostProgram: an argv[0] path relative to the worktree can name a file that setup makes. Returns the first such argv[0] of a
// command that did not start because program() did not find it.
export function setupMissing(commands: readonly Pick<StepDetail["commands"][number], "argv" | "notRun" | "skipped">[]): string | null {
  for (const c of commands) {
    const a = c.argv[0] ?? "";
    if (!c.skipped && c.notRun === notFound(a) && /[\\/]/.test(a) && !/^([a-zA-Z]:)?[\\/]/.test(a)) return a;
  }
  return null;
}
// fix-setup-checks.md sections 5.2 and 6.3: the command changes of one repair run, and the states of the decision of one change.
export const COMMAND_CHANGES_MAX = 3;
// find-commands.md section 2.3: the changes of one "Find the commands" run.
export const FOUND_COMMANDS_MAX = 10;
export const PROPOSAL_DECISIONS = ["open", "approved", "discarded"] as const;
export type ProposalDecision = (typeof PROPOSAL_DECISIONS)[number];
// docs/plans/review-v2/add-repo.md: the added repositories of one task, and the repository requests of one part. The states are the
// stored states of a request (section 4.1).
export const ADDED_REPOS_MAX = 10;
export const REPO_ASKS_MAX = 10;
export const REPO_ASK_STATES = ["open", "added", "refused"] as const;
export type RepoAskState = (typeof REPO_ASK_STATES)[number];
// The text of the reason. repo: the name as Claude wrote it.
export const repoAskText = (repo: string) => `Needs you: Claude needs another repository: ${repo}.`;
// part-session.md section 2.2: context/continue-diff.md of a fresh session holds at most this many bytes of the diff.
export const CONTINUE_DIFF_MAX = 2 * 1024 * 1024;
// spec.md section 6.18: the text of "Tell Claude" (MAX_QUESTION of spec.md section 0), the conflict stops of one repository in one
// update, and the least time between two base checks of one task.
export const MAX_INSTRUCTION = MAX_QUESTION;
export const RESOLVE_STOPS = 10;
// The note of a task holds whole documents, such as a spec. The cap counts UTF-8 bytes after the trim.
export const TASK_NOTE_MAX_BYTES = 512 * 1024;
export const textBytes = (s: string) => new TextEncoder().encode(s).length;
// Rounds up, so a note one byte over the cap never reads as the cap.
const kb = (bytes: number) => `${(Math.ceil((bytes * 10) / 1024) / 10).toLocaleString("en-US")} KB`;
// The size line of the note editors, and the error when the note passes the cap. null: the note fits.
export const taskNoteSize = (note: string) => `${kb(textBytes(note.trim()))} of ${kb(TASK_NOTE_MAX_BYTES)}`;
export function taskNoteOver(note: string): string | null {
  const bytes = textBytes(note.trim());
  return bytes > TASK_NOTE_MAX_BYTES
    ? `The note has ${kb(bytes)}. The limit is ${kb(TASK_NOTE_MAX_BYTES)}. Make the note shorter, or attach the document to the Jira task.`
    : null;
}
export const BASE_CHECK_AGE_MS = 60_000;
// spec.md section 6.18.5: properties.mergeResult.outcome of a PR with conflicts. Gate G18 has not verified this value.
export const MERGE_CONFLICTED = "CONFLICTED";
export const OUTPUT_TAIL = 64 * 1024;
export const FAILURE_TAIL = 32 * 1024;
// spec.md section 6.7, Excerpt: the cut line between the excerpt windows and the tail of a command output.
export const EXCERPT_CUT = "[The app cut the output here.]";
// The kept output of a command: the excerpt above the tail.
export const keptOutput = (c: { tail: string; excerpt?: string | undefined }) =>
  c.excerpt ? `${c.excerpt}\n${EXCERPT_CUT}\n${c.tail}` : c.tail;

export const sizeRank = (s: TaskSize) => TASK_SIZES.indexOf(s);

// The key rule of a Jira read. dto.ts exports it too.
export const JIRA_KEY = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;
// spec.md section 6.20: sub-tasks, one PR per part. SUBTASK_PARTS_MAX: the specResult parts cap. JIRA_*_AGE_MS: the least time between
// two Jira status reads of one task by the sync and by the Task view. FOUND_*: the changed paths of a tracked PR and the commit
// subjects of a found branch in context/subtasks.md.
export const SUBTASKS_READ = 20;
export const SUBTASK_PARTS_MAX = 30;
export const MAX_OPEN_CAP = 20;
export const MAX_OPEN_DEFAULT = 3;
// spec.md section 6.20.6 (user decision of 2026-11-02): the parts of one task that build at the same time. 1 builds one part after the
// other. Each part at once is one more Claude process.
export const BUILDS_AT_ONCE_CAP = 3;
export const BUILDS_AT_ONCE_DEFAULT = 2;
export const JIRA_STATUS_AGE_MS = 5 * 60_000;
export const JIRA_VIEW_AGE_MS = 60_000;
export const FOUND_CHANGES_MAX = 100;
export const FOUND_COMMITS_MAX = 20;
export const START_MODES = ["base", "stack", "merge"] as const;
export type StartMode = (typeof START_MODES)[number];

// spec.md section 6.20.1: "Build the sub-tasks, one PR each" starts selected when at least one sub-task is not done (design.md Q64).
export const subtasksFirst = (subtasks: readonly { category: string | null }[]) => subtasks.some((s) => s.category !== "done");

// spec.md section 6.20.15: over SUBTASKS_READ sub-tasks, the done ones go out first. The kept ones stay in Jira order.
export function subtasksKept<T extends { category: string | null }>(list: readonly T[]): T[] {
  let open = SUBTASKS_READ;
  let done = Math.max(0, SUBTASKS_READ - list.filter((s) => s.category !== "done").length);
  return list.filter((s) => (s.category === "done" ? done-- > 0 : open-- > 0));
}

// The note of a cut list, or null when the app reads every sub-task.
export function subtasksCutText(key: string, list: readonly { category: string | null }[]): string | null {
  if (list.length <= SUBTASKS_READ) return null;
  const kept = subtasksKept(list);
  const doneAll = list.filter((s) => s.category === "done").length;
  const doneOut = doneAll - kept.filter((s) => s.category === "done").length;
  const openOut = list.length - kept.length - doneOut;
  const out = [doneOut && `${doneOut} done`, openOut && `${openOut} open`].filter(Boolean).join(" and ");
  return `${key} has ${list.length} sub-tasks. The app reads ${kept.length}. It leaves out ${out} sub-tasks.`;
}

// spec.md section 6.20.2: the key as a whole token, the Jira convention that links branches and PRs to issues. ABC-1 never matches
// ABC-12.
export const namesKey = (text: string, key: string) => JIRA_KEY.test(key) && new RegExp(`(^|[^A-Za-z0-9])${key}($|[^0-9])`).test(text);

// task_subtask.found_json (spec.md section 6.20.2): a PR or a branch that names the key. pr: the Bitbucket PR number. changes: the
// changed paths of an open PR, at most FOUND_CHANGES_MAX. A branch without a PR: ref is the fetched task ref, subjects its commit
// subjects, stat its diff stat against the base. error: why the app could not read it.
export const foundItem = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pr"),
    pr: z.number().int().positive(),
    title: z.string(),
    branch: z.string(),
    target: z.string(),
    state: z.enum(["OPEN", "MERGED"]),
    head: z.string().nullable().default(null),
    changes: z.array(z.string()).default([]),
    more: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal("branch"),
    name: z.string(),
    ref: z.string().nullable().default(null),
    head: z.string().nullable().default(null),
    subjects: z.array(z.string()).default([]),
    stat: z.string().default(""),
    error: z.string().nullable().default(null),
  }),
]);
export type FoundItem = z.infer<typeof foundItem>;

// spec.md section 6.16.2: lowercase ASCII letters, digits, and hyphens from the title. No length cut here.
export function slug(title: string) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// spec.md section 6.16.2: the slug within room characters, cut at its last hyphen that fits, else at room. No trailing hyphen.
function capSlug(s: string, room: number) {
  if (s.length <= room) return s;
  const cut = s.slice(0, room + 1).lastIndexOf("-");
  return (cut > 0 ? s.slice(0, cut) : s.slice(0, room)).replace(/-+$/, "");
}

// spec.md section 6.16.2: <prefix><KEY>-spec, <prefix><KEY>-<n>-<slug>, and for a small task <prefix><KEY>-<slug>. A title without ASCII
// letters or digits gives the slug "task" or "part", so the name keeps the form that push.ts checks. The name leaves room for the
// longest suffix (-99), so every free name stays within BRANCH_MAX.
export function branchName(
  prefix: string,
  key: string,
  part: { kind: "spec" } | { kind: "small"; title: string } | { kind: "part"; n: number; title: string },
) {
  if (part.kind === "spec") return `${prefix}${key}-spec`;
  const head = part.kind === "small" ? `${prefix}${key}-` : `${prefix}${key}-${part.n}-`;
  const room = BRANCH_MAX - `-${BRANCH_SUFFIX_MAX}`.length - head.length;
  return `${head}${capSlug(slug(part.title), room) || (part.kind === "small" ? "task" : "part")}`;
}

// The sentences of a push that gives the same result again until the user acts on the server or on the branch.
// repo: "PROJ/lib" for a task with several repositories, else null.
// The app does not know yet if somebody rewrote the branch, and then the server refuses "Get their commits". The base check after the refused
// push finds it (routes.ts checkRefused).
export const staleText = (branch: string, repo: string | null = null) =>
  `Someone else pushed to ${branch}${repo ? ` of ${repo}` : ""}. The status of the task says what to do.`;
export const behindText = (branch: string) => `${branch} on the server has commits that this part does not have. Get them first.`;
// repo: "PROJ/lib" for another repository than the main one, else null.
export const blockedPush = (branch: string, taken: string, repo: string | null = null) =>
  `${repo ?? "The server"} has the branch ${taken}, so git cannot create ${branch}. Rename or delete ${taken} on the server, then try again.`;
// The sentence of TaskPartDto.grantHold for guard G7. The page shows the second one when the base has no new commits (model.ts grantOf).
export const GRANT_BASE = "Claude asked for a newer base. Update from the base branch, or open the PR.";
export const GRANT_BASE_HERE = "Claude asked for a newer base, but the base has no new commits. Look at the change, then open the PR.";

export function pushNeedsYou(error: string, branch: string): boolean {
  const repo = / of (\S+)\. The status of the task says what to do\.$/.exec(error)?.[1] ?? null;
  if (error === staleText(branch, repo) || error === behindText(branch)) return true;
  const taken = / has the branch (\S+), so git cannot create /.exec(error);
  return !!taken && error === blockedPush(branch, taken[1] as string, error.slice(0, taken.index));
}

// A server branch whose path blocks the planned name (worktree.ts pathBlock). The plan form and the plan approval say the same sentence.
// It names the same cause as the push error (blockedPush). repo: "PROJ/lib" for another repository than the main one, else null.
// found: name exists in a repository of the task, so the form offers "Start a new branch". That helps against a branch below name only.
export const blockedBranch = (name: string, by: string, repo: string | null, found: boolean) =>
  `${repo ?? "The server"} has the branch ${by}, so git cannot create ${name}. Pick ${found && by.startsWith(`${name}/`) ? '"Start a new branch" or ' : ""}another branch type.`;
// A branch rule of the server that refuses the planned name. repo: "PROJ/lib", also for the main repository.
export const ruledBranch = (name: string, repo: string, way = "Pick another branch type.") =>
  `A branch rule in ${repo} forbids pushes to ${name}. ${way}`;

// spec.md section 6.20.13: the one count base of a task with sub-tasks, for the header, the step strip, and the part labels "(k of n)".
// build: the code parts, one PR each. done: the code parts that merged or were dropped. tracker: the sub-tasks done in the tracker that
// no part builds. away: TaskPartDto.away, the target does not have the code of the part.
export function subtaskTally(
  subs: readonly { key: string; category: string | null }[],
  parts: readonly { kind: PartKind; state: PartState; keys: readonly string[]; away?: object }[],
): { build: number; done: number; tracker: number } {
  const code = parts.filter((p) => p.kind !== "spec");
  const built = new Set(code.flatMap((p) => p.keys));
  return {
    build: code.length,
    done: code.filter((p) => (p.state === "merged" && !p.away) || p.state === "abandoned").length,
    tracker: subs.filter((s) => s.category === "done" && !built.has(s.key)).length,
  };
}

// spec.md section 6.12: the step strip of the Task view. current: the index of the current step, -1 without a stoppedFrom.
// A task without a size shows the small strip. Large counts the code parts: the first one that did not merge is the current one.
// subtasks (spec.md section 6.20.13): the done and all code parts of a task that builds its Jira sub-tasks (subtaskTally). planReview
// (spec-pr-path.md section 4.7): a medium or large plan for a spec PR has the spec review step. It is the current step while the spec
// part is not approved, merged, or abandoned, and no code part has started.
export function stepStrip(t: {
  size: TaskSize | null;
  state: TaskState;
  stoppedFrom: TaskState | null;
  parts: { kind: PartKind; state: PartState; away?: object }[];
  subtasks?: { done: number; total: number } | null;
  planReview?: (typeof PLAN_REVIEWS)[number];
}): { steps: string[]; current: number } {
  const code = t.parts.filter((p) => p.kind !== "spec");
  const left = code.findIndex((p) => (p.state !== "merged" || p.away) && p.state !== "abandoned");
  // Before the approval the task has no parts, so the strip shows no count.
  const build = t.subtasks
    ? t.subtasks.total
      ? `Build sub-tasks (${t.subtasks.done} of ${t.subtasks.total})`
      : "Build sub-tasks"
    : t.size === "large" && code.length
      ? `Build parts (${left < 0 ? code.length : left + 1} of ${code.length})`
      : "Build";
  const review = (t.size === "medium" || t.size === "large") && t.planReview === "spec-pr";
  const steps = ["Questions", "Plan", ...(review ? ["Spec review"] : []), build, "Done"];
  const spec = t.parts.find((p) => p.kind === "spec");
  const reviewing =
    review && !!spec && !["approved", "merged", "abandoned"].includes(spec.state) && code.every((p) => p.state === "planned");
  const state = t.state === "stopped" ? t.stoppedFrom : t.state;
  const at: Record<TaskState, number> = {
    interview: 0,
    spec_draft: 1,
    implementing: steps.length - (reviewing ? 3 : 2),
    ready: steps.length - 2,
    done: steps.length - 1,
    stopped: -1,
  };
  return { steps, current: state === null ? -1 : at[state] };
}

// One plain sentence per state. A refused state change returns it with 409.
export const TASK_STATE_TEXT: Record<TaskState, string> = {
  interview: "Claude reads the task and asks its questions.",
  spec_draft: "The plan is not approved yet.",
  implementing: "The build runs or waits for you.",
  ready: "All PRs of the task are open.",
  done: "The task is done.",
  stopped: "The task is stopped.",
};

// The part chips of the Plan tab (spec.md section 6.12).
export const PART_STATE_TEXT: Record<PartState, string> = {
  planned: "Planned",
  implementing: "Building",
  self_reviewed: "Checked by Claude",
  pr_open: "In review",
  changes_requested: "Changes asked",
  approved: "Approved",
  merged: "Merged",
  declined: "Declined",
  abandoned: "Dropped",
};

// ---------- Stored JSON (spec.md section 6.3) ----------

export const BLOCKED_KINDS = [
  "question",
  "red",
  "blocker",
  "budget",
  "size",
  "spec_change",
  "denied_path",
  "push",
  "slot",
  "preflight",
  "update",
  "error",
  // spec.md section 6.21: Claude asks to allow a command.
  "allow",
  // part-session.md section 9.4. budget, size, and push stay for old rows: safeParse hides a reason of an unknown kind.
  "usage",
  "held",
  "stuck",
  "unfinished",
  // fix-setup-checks.md section 6.4: a repair run proposes a command change.
  "command",
  // add-repo.md section 5.2: Claude asks for another repository.
  "repo",
] as const;
export type BlockedKind = (typeof BLOCKED_KINDS)[number];
// part-session.md section 9.4: Continue decides by kind and cause, never by text. Old rows have no cause.
export const BLOCKED_CAUSES = [
  "claude",
  "red_before",
  "no_change",
  "task_done",
  "paused",
  "checks",
  "setup",
  "setup_time",
  "update",
  "path",
  "git_state",
  "commit",
  "run",
  "app",
  "restart",
  "time",
  "cost",
  "budget",
  "stall",
  "loop",
  "turns",
  // task-builder-v2.md section 6.3: a check cannot run on this computer. TB-5 makes it the ask check_env.
  "check_env",
  // spec.md section 6.7: a check reached its time limit. The part starts no fix run.
  "check_time",
  // spec-pr-path.md SP-4: an update of the spec part merged other parts or another Outside Claude list from the target.
  "plan_parts",
] as const;
export type BlockedCause = (typeof BLOCKED_CAUSES)[number];
// task.blocked_json: why the loop waits for the user. null while Claude or the app works, and while the app waits for colleagues.
// base: the pre-flight found no base branch of this task_repo (spec.md section 6.16.7), so "Pick a base branch" can change it. part: the
// task_part that the reason is about when no step names it (spec.md section 6.20.6, a part that waits before its build).
export const taskBlocked = z.object({
  kind: z.enum(BLOCKED_KINDS),
  step: z.number().int().positive().nullable(),
  text: z.string(),
  // held: a push or a PR of a part uses that branch, so no pick is possible (AC-WAR35).
  base: z.object({ taskRepo: z.number().int().nonnegative(), branch: z.string(), held: z.boolean().optional() }).optional(),
  part: z.number().int().positive().optional(),
  // An unknown cause parses as no cause: a bad cause must not hide the reason.
  cause: z.enum(BLOCKED_CAUSES).optional().catch(undefined),
  // usage only (part-session.md section 9.4, Q-SM4): the limit reset in epoch ms, and the user's click that arms the resume.
  resumeAt: z.number().int().nonnegative().optional(),
  armed: z.boolean().optional(),
});
export type TaskBlocked = z.infer<typeof taskBlocked>;
// AC-WAR44: the reason of a click that pushes or opens a PR, about a missing base branch. Only this preflight reason names a part. It does
// not stop the work that needs no base branch.
export const clickReason = (b: TaskBlocked | null | undefined): b is TaskBlocked & { part: number } =>
  b?.kind === "preflight" && b.part !== undefined;

// An exit of a reason (part-session.md section 9.4). label: the button text of the page (tests/web/tasks-model.test.ts). Claude stands for
// the runner. route: "<METHOD> <path>" of src/server/tasks/routes.ts, or a new route of section 9.3.6. option: the resume option or input
// field of the exit. planned: the package that adds the route or the option. app: the driver that takes the exit with no click.
export type ReasonExit = { label: string; route: string; option?: string; planned?: string } | { label: string; app: "loop" | "timer" };
const exit = (label: string, route: string, more: { option?: string; planned?: string } = {}): ReasonExit => ({ label, route, ...more });
const CONTINUE = exit("Continue", "POST /tasks/:id/resume");
const STOP = exit("Stop", "POST /tasks/:id/stop");
// The log tab and the PR link come from the task DTO.
const SEE_WHY = exit("See why", "GET /tasks/:id");
const LEAVE = exit("Leave it", "POST /tasks/:id/resume", { option: "leave" });
const AGAIN = exit("Start this part again", "POST /tasks/:id/parts/:part/restart");
const RUN_ENDS = { primary: CONTINUE, other: [AGAIN, SEE_WHY, STOP, LEAVE] };
const KEPT = { primary: CONTINUE, other: [AGAIN, STOP, LEAVE] };
const PATH = { primary: CONTINUE, other: [SEE_WHY, STOP, LEAVE] };
const PLAIN = { primary: CONTINUE, other: [STOP] };
// fix-setup-checks.md section 5.3: the resume option repair with the part. It hides at REPAIR_MAX.
const REPAIR = exit("Let Claude find a fix", "POST /tasks/:id/resume", { option: "repair" });
const CONTINUE_COMMANDS = exit("Continue", "POST /tasks/:id/commands/:step");
// CHECK_STOPS: the resume option checks runs the checks and starts no fix run.
const RERUN = exit("Run the checks again", "POST /tasks/:id/resume", { option: "checks" });
// skip-check.md section 5: SKIP_STOPS. It skips one red check. "Skip this part" is another exit.
const SKIP_CHECK = exit("Skip for this part", "POST /tasks/:id/parts/:part/skip-check");

// Key: "<kind>/<cause>", or "<kind>" for a kind without a cause. "usage/armed" is the usage reason with armed true.
export const REASON_EXITS = {
  "question/claude": {
    primary: exit("Send answers", "POST /tasks/:id/answers"),
    other: [exit("Use the recommended answers", "POST /tasks/:id/answers"), STOP],
  },
  "question/red_before": { primary: REPAIR, other: [CONTINUE, RERUN, SKIP_CHECK, SEE_WHY, STOP, LEAVE] },
  "question/no_change": { primary: CONTINUE, other: [AGAIN, SKIP_CHECK, SEE_WHY, STOP, LEAVE] },
  "question/task_done": PLAIN,
  "question/paused": PLAIN,
  "red/checks": { primary: CONTINUE, other: [RERUN, REPAIR, SKIP_CHECK, AGAIN, SEE_WHY, STOP, LEAVE] },
  // task-builder-v2.md section 6.3: Continue runs the checks again and starts no fix run.
  "red/check_env": { primary: exit("Run the checks again", "POST /tasks/:id/resume"), other: [REPAIR, SKIP_CHECK, SEE_WHY, STOP, LEAVE] },
  // spec.md section 6.7: "Run the checks again" runs the checks and starts no fix run.
  "red/check_time": {
    primary: exit("Change the time limit", "PUT /repos/:project/:repo/task-settings"),
    other: [exit("Run the checks again", "POST /tasks/:id/resume"), REPAIR, SKIP_CHECK, SEE_WHY, STOP, LEAVE],
  },
  "red/setup": { primary: CONTINUE, other: [REPAIR, SEE_WHY, STOP] },
  "red/setup_time": {
    primary: exit("Change the time limit", "PUT /repos/:project/:repo/task-settings"),
    other: [CONTINUE, REPAIR, SEE_WHY, STOP],
  },
  "red/update": {
    primary: CONTINUE,
    other: [
      RERUN,
      SKIP_CHECK,
      exit("Undo the update", "POST /tasks/:id/parts/:part/update/undo"),
      SEE_WHY,
      exit("Tell Claude", "POST /tasks/:id/instructions"),
      LEAVE,
    ],
  },
  blocker: {
    primary: CONTINUE,
    other: [exit("Go on without these fixes", "POST /tasks/:id/resume", { option: "without" }), SEE_WHY, STOP, LEAVE],
  },
  spec_change: {
    primary: exit("Accept the change", "POST /tasks/:id/spec-change/:step"),
    other: [exit("Reject", "POST /tasks/:id/spec-change/:step"), STOP],
  },
  allow: { primary: exit("Continue", "POST /tasks/:id/allow"), other: [STOP] },
  // fix-setup-checks.md section 6.4: Continue sends Approve or Discard for each command change.
  command: { primary: CONTINUE_COMMANDS, other: [SEE_WHY, STOP] },
  // add-repo.md section 5.2: Continue answers 409.
  repo: {
    primary: exit("Add the repository", "POST /tasks/:id/repo-ask"),
    other: [exit("Go on without it", "POST /tasks/:id/repo-ask"), STOP],
  },
  "denied_path/path": PATH,
  "denied_path/git_state": PATH,
  "denied_path/commit": { primary: CONTINUE, other: [SEE_WHY, STOP] },
  preflight: { primary: exit("Try again", "POST /tasks/:id/resume"), other: [exit("Pick a base branch", "PUT /tasks/:id/base"), STOP] },
  update: {
    primary: exit("Try again", "POST /tasks/:id/resume"),
    other: [
      exit("Go to the PR", "GET /tasks/:id"),
      exit("Show the diff", "GET /tasks/:id/parts/:part/diff"),
      // Only in implementing. In ready, LEAVE replaces it.
      STOP,
      LEAVE,
    ],
  },
  "error/run": RUN_ENDS,
  "error/app": PLAIN,
  "error/restart": KEPT,
  // spec-pr-path.md SP-4: Continue answers 409. A declined spec PR takes the drop route. An open spec PR takes no route until a decline.
  "error/plan_parts": { primary: exit("Build without a spec PR", "POST /tasks/:id/parts/:part/skip"), other: [STOP] },
  "budget/time": PLAIN,
  // Continue answers 409 while the cost is over the limit (Q-SM5). No route changes the cost limit yet.
  "budget/cost": PLAIN,
  "size/budget": PLAIN,
  push: PLAIN,
  slot: { primary: { label: "The run slot frees", app: "loop" }, other: [STOP] },
  usage: { primary: exit("Resume", "POST /tasks/:id/resume"), other: [STOP] },
  "usage/armed": {
    primary: { label: "The reset time comes", app: "timer" },
    other: [exit("Cancel the resume", "POST /tasks/:id/resume", { option: "disarm" }), STOP],
  },
  // option part: the input field part of the resume input, not an option value.
  held: {
    primary: exit("Continue", "POST /tasks/:id/resume", { option: "part" }),
    other: [exit("Skip this part", "POST /tasks/:id/parts/:part/skip"), AGAIN],
  },
  "stuck/stall": KEPT,
  "stuck/loop": KEPT,
  "stuck/turns": KEPT,
  "stuck/time": KEPT,
  unfinished: KEPT,
} satisfies Record<string, { primary: ReasonExit; other: ReasonExit[] }>;
export type ReasonKey = keyof typeof REASON_EXITS;

export const COMMAND_KINDS = ["setup", "build", "test", "lint"] as const;
export type CommandKind = (typeof COMMAND_KINDS)[number];
export const commandId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
export const MAX_TASK_COMMAND_ARGS = 32;
// repo_task_settings.commands_json. argv lists only: no shell form exists.
export const taskCommand = z.object({
  id: commandId,
  name: z.string().trim().min(1).max(60),
  kind: z.enum(COMMAND_KINDS),
  argv: z.array(z.string().min(1).max(1000)).min(1).max(MAX_TASK_COMMAND_ARGS),
  timeoutSec: z.number().int().min(1).max(COMMAND_TIMEOUT_MAX_SEC),
});
export type TaskCommand = z.infer<typeof taskCommand>;
// fix-setup-checks.md sections 5.4 and 6.3: a command change of a repair run that passed the app checks. id null adds a setup command.
// name and kind of a change to an approved command come from the store. old: the approved argv and time limit at the check, null for a
// new command. decision: the state of the proposal machine (machine.ts). remove: find-commands.md section 2.4a, a finder change that
// takes the command out of the task list. Its argv and time limit are the stored ones. Absent on every other change.
export const commandProposal = z.object({
  id: commandId.nullable(),
  kind: z.enum(COMMAND_KINDS),
  name: z.string(),
  argv: z.array(z.string()),
  timeoutSec: z.number().int(),
  why: z.string(),
  old: z.object({ argv: z.array(z.string()), timeoutSec: z.number().int() }).nullable(),
  decision: z.enum(PROPOSAL_DECISIONS),
  remove: z.literal(true).optional(),
});
export type CommandProposal = z.infer<typeof commandProposal>;

// task-builder-v2.md section 6.2 (D9): the run order of the commands is setup, build, test, lint, and the list order inside a kind.
export const byKind = <T extends { kind: CommandKind }>(list: readonly T[]): T[] =>
  [...list].sort((a, b) => COMMAND_KINDS.indexOf(a.kind) - COMMAND_KINDS.indexOf(b.kind));
// check-order.md fix 3: the first name that two commands share, or null. The proofs of a plan and the Log rows name a command.
export function nameClash(list: readonly { name: string }[]): string | null {
  const seen = new Set<string>();
  for (const c of list) {
    const name = c.name.trim();
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return null;
}
export const nameClashText = (name: string) => `Two commands have the name ${name}. Give each command its own name.`;

// fix-setup-checks.md section 5.4, env form: the NAME=value items that `env` sets before the program, by the option rules of GNU
// coreutils env and BSD env(1). split: an -S or --split-string item, which makes more arguments from one text, so the panel could not
// show each variable and switch (R2). null: argv[0] is not env.
export function envForm(argv: readonly string[]): { sets: string[]; split: boolean } | null {
  const program = (argv[0] ?? "").split(/[\\/]/).at(-1)?.toLowerCase();
  if (program !== "env" && program !== "env.exe") return null;
  let split = false;
  let i = 1;
  for (; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") {
      i++;
      break;
    }
    if (a.startsWith("--")) {
      if (/^--split-string(=|$)/.test(a)) split = true;
      if (/^--(unset|chdir|argv0|split-string)$/.test(a)) i++;
      continue;
    }
    if (a === "-") continue;
    if (!a.startsWith("-")) break;
    // A cluster of short options. The first option that takes a value takes the rest of the item, or the next item.
    const m = /[uCaSP]/.exec(a.slice(1));
    if (m) {
      if (m[0] === "S") split = true;
      if (m.index === a.length - 2) i++;
    }
  }
  const sets: string[] = [];
  for (; i < argv.length && /^[^=]+=/.test(argv[i] as string); i++) sets.push(argv[i] as string);
  return { sets, split };
}

// docs/plans/review-v2/spec.md section 6.21: the commands that Claude may run with the Bash tool. allowlist: the rules Bash(<pattern>).
// any: every command except the fixed deny list. unrestricted: every command except git and the Bitbucket and Jira hosts
// (src/server/tasks/shell.ts).
export const SHELL_MODES = ["allowlist", "any", "unrestricted"] as const;
export type ShellMode = (typeof SHELL_MODES)[number];
export const ALLOW_PATTERN_MAX = 200;
export const BASH_TIMEOUT_MAX_SEC = 3600;
export const BASH_TIMEOUT_DEFAULT_SEC = 600;
// D1 to D3: the entries of one repository, the proposals of one plan, the requests of one step, and the allow blocks of one part.
export const ALLOW_MAX = 50;
export const ALLOW_PROPOSALS_MAX = 15;
export const ALLOW_REQUESTS_MAX = 3;
export const ALLOW_BLOCKS_MAX = 10;
const ALLOW_REASON_MAX = 300;
export const ALLOW_SOURCES = ["plan", "request", "user"] as const;
export const ALLOW_CHOICES = ["once", "repo", "refuse"] as const;
export type AllowChoice = (typeof ALLOW_CHOICES)[number];
export const allowId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
// repo_task_settings.allow_json. pattern: the inner pattern of the rule Bash(<pattern>).
export const allowEntry = z.object({
  id: allowId,
  pattern: z.string().min(1).max(ALLOW_PATTERN_MAX),
  reason: z.string().max(ALLOW_REASON_MAX),
  source: z.enum(ALLOW_SOURCES),
  addedAt: z.number().int(),
});
export type AllowEntry = z.infer<typeof allowEntry>;
// A cut pattern or command would allow other commands, so the app never cuts them (limits.md decision 4).
export const allowProposal = z.object({ pattern: exact(z.string().max(ALLOW_PATTERN_MAX)), reason: z.string().max(ALLOW_REASON_MAX) });
export type AllowProposal = z.infer<typeof allowProposal>;
// command: the command that Claude Code refused.
export const allowRequest = allowProposal.extend({ command: exact(z.string().max(1000)) });
export type AllowRequest = z.infer<typeof allowRequest>;
export const ASK_TEXT = "Needs you: Claude asks to allow a command.";
export const TOO_MANY_ASKS = "Needs you: Claude asked for too many commands.";
export const SHELL_WARNING_FIRST = "Accept the warning for commands that Claude runs first.";
export const refusedLine = (pattern: string) => `The user refused ${pattern}. Do the step without it, or set question.`;
const SHELLS = ["bash", "sh", "zsh", "dash", "fish", "cmd", "wsl", "env", "eval", "exec", "xargs", "sudo", "su", "doas", "runas"];
const RUNNERS = ["watch", "setsid", "flock"];
export const CREDENTIAL_TOOLS = ["secret-tool", "security", "cmdkey", "kwallet-query", "keyring"];
// The network programs of the deny list. In allowlist mode, a saved pattern lifts the deny rule of its program. In Most commands mode,
// only a saved pattern for ssh lifts its deny rule: deny rules cannot except one host, so that lets every ssh command run.
export const NETWORK_TOOLS = ["curl", "wget", "nc", "ncat", "netcat", "socat", "telnet", "ftp", "tftp", "sftp", "scp", "ssh", "rsync"];
export const ANY_LIFTS = ["ssh"];
const INTERPRETERS = ["python", "python3", "node", "bun", "deno", "perl", "ruby", "npx", "uvx", "make"];

// The program of a pattern or a command: its first word without a folder, ".exe", or case. Windows file names ignore case.
export function programOf(pattern: string) {
  const first = pattern.trim().split(/\s+/)[0] ?? "";
  return (first.split(/[\\/]/).at(-1) ?? "").toLowerCase().replace(/\.exe$/, "");
}

const anyShell = (p: string) => SHELLS.includes(p) || RUNNERS.includes(p) || p.startsWith("powershell") || p.startsWith("pwsh");

// The reason why the app refuses an allowlist pattern, or null. hosts: the Bitbucket and Jira host names.
export function allowProblem(pattern: string, hosts: readonly string[]): string | null {
  const p = pattern.trim();
  const program = programOf(p);
  if (!p) return "Enter a pattern.";
  if (p.length > ALLOW_PATTERN_MAX) return `A pattern can have at most ${ALLOW_PATTERN_MAX} characters.`;
  if (/[\r\n]/.test(p)) return "Write the pattern on one line.";
  if (/[()`;&|<>]/.test(p)) return "A pattern cannot contain ( ) ` ; & | < or >. Add one pattern for each command.";
  if ((p.split(/\s+/)[0] ?? "").includes("*")) return "Start the pattern with a program name. The first word cannot contain *.";
  if (anyShell(program)) return "A shell or a command runner can run any command. Use Most commands instead.";
  if (program === "git") return "Claude cannot run git commands.";
  if (CREDENTIAL_TOOLS.includes(program)) return "This program reads stored passwords and keys. Claude cannot run it.";
  const low = p.toLowerCase();
  if (hosts.some((h) => h && low.includes(h.toLowerCase()))) return "A pattern cannot name the Bitbucket or Jira host.";
  return null;
}

// The warning for a pattern that the app accepts, or null.
export const allowWarning = (pattern: string) =>
  INTERPRETERS.includes(programOf(pattern)) ? "This pattern lets Claude run any code." : null;

export const allowPattern = (hosts: readonly string[]) =>
  z
    .string()
    .trim()
    .superRefine((p, ctx) => {
      const problem = allowProblem(p, hosts);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    });

// self-approved-plans.md section 3.2 and spec-pr-path.md section 2: who reviews a medium or large plan. "self": the user approves it
// alone. "spec-pr": colleagues review it in a spec PR first.
export const PLAN_REVIEWS = ["self", "spec-pr"] as const;

// task.settings_json: the overrides of one task. Absent keys take the repository settings.
export const taskSettings = z.object({
  lineBudget: z.number().int().positive().optional(),
  maxOpen: z.number().int().positive().optional(),
  // spec.md section 6.20.6: a task with sub-tasks only. Absent: BUILDS_AT_ONCE_DEFAULT.
  buildsAtOnce: z.number().int().min(1).max(BUILDS_AT_ONCE_CAP).optional(),
  approvals: z.number().int().nonnegative().optional(),
  autoOpen: z.boolean().optional(),
  reviewers: z.array(z.string().min(1).max(255)).max(20).optional(),
  // USD. It applies only when the CLI reports a cost (spec.md section 6.7).
  partCost: z.number().positive().optional(),
  // spec.md section 6.1, "Keep one PR": the line limit stops the task no more.
  keepOnePr: z.boolean().optional(),
  // spec.md section 6.16: the branch prefix of the plan approval, and the pick for a branch that exists on the server.
  branchPrefix: z.string().min(1).max(PREFIX_MAX).optional(),
  existing: z.enum(["continue", "new"]).optional(),
  // A medium or large plan only. The plan screen picks the stored value, else "self".
  planReview: z.enum(PLAN_REVIEWS).optional(),
});
export type TaskSettings = z.infer<typeof taskSettings>;

// docs/plans/review-v2/ps6-ps7-plan.md section 1 item 1: why an instruct step runs. message: the text of "Tell Claude". comments: the
// sorted PR comments of a task PR. ci: the log of a failed build of a task PR.
export const INSTRUCT_PURPOSES = ["message", "comments", "ci"] as const;
// The causes of a red build in a ci row from before jenkins-logs.md JL-1.
export const CI_CAUSES = ["code", "test", "infra", "unknown"] as const;
export type CiCause = (typeof CI_CAUSES)[number];
// jenkins-logs.md section 5, JL-1: what broke a red build. change: this PR. other: something else. unclear: the log does not show it.
export const CI_CAUSED = ["change", "other", "unclear"] as const;
export type CiCaused = (typeof CI_CAUSED)[number];
export const CI_LINES_MAX = 3;
// ps6-ps7-plan.md section 3: the characters of one pasted build log. The run keeps only its last OUTPUT_TAIL bytes.
export const CI_PASTE_MAX = 1_000_000;
// ps6-ps7-plan.md section 5, PS7a: the red build of a ci run. head: the pushed commit whose build failed. build: the failed status.
// look: the step of the finding that the user chose to fix; its look detail names the log file, so text is null. null: a row from before
// jenkins-logs.md JL-1, with the end of the log in text and Claude's cause in result.
export const instructCi = z.object({
  pr: z.number().int(),
  head: z.string(),
  build: z.object({ name: z.string(), url: z.string().nullable() }).nullable(),
  source: z.enum(["paste", "server"]),
  text: z.string().nullable(),
  result: z
    .object({ cause: z.enum(CI_CAUSES), quote: z.string(), found: z.boolean() })
    .nullable()
    .default(null),
  look: z.number().int().nullable().default(null),
});
export type InstructCi = z.infer<typeof instructCi>;
// jenkins-logs.md section 4: a look, the read-only run that finds the cause of one red build. pr: the pull_request row. head: its pushed
// commit. log: the file name of the log in the ci folder of the task. facts: the lines of the app for context/ci-log.md. target: the
// builds of the target branch as one sentence. result: the finding; lines holds only lines that the log holds. error: why it failed. read:
// the app read the log from the CI server, the whole log or its end; absent, the user pasted it (JL-3).
export const ciLook = z.object({
  pr: z.number().int(),
  head: z.string(),
  build: z.object({ key: z.string().optional(), name: z.string(), url: z.string().nullable() }),
  log: z.string(),
  read: z.enum(["whole", "tail"]).optional(),
  facts: z.array(z.string()),
  target: z.string().nullable(),
  result: z
    .object({ caused: z.enum(CI_CAUSED), why: z.string(), lines: z.array(z.string()) })
    .nullable()
    .default(null),
  error: z.string().nullable().default(null),
});
export type CiLook = z.infer<typeof ciLook>;
// pushback.md section 6.23.2: why Claude pushes back on a review point.
export const PUSHBACK_WHYS = ["already", "invalid", "plan", "scope"] as const;
// The comments of a comment run. run: the reply run that sorted them; it owns the drafts. group: the group of the sort, null for none.
// verdicts: Claude's verdict per thread, null before the run ended. cannot: Claude could not fix the thread, and the user decides again.
// pushback: only a run before 2026-12-22 stored it, with its reason as the reply draft. drafted: the run wrote its "Fixed in" drafts, or never will.
// why, cite: as in implementResult.points. citeFound: the path check of loop.ts citeFound; null in a row from before 2026-12-21, which
// kept no why and no cite (docs/plans/review-v2/build-record.md section 14).
// build-record.md section 15: more holds the sorted runs of the other PRs of the part in the same send. pr of a thread or a verdict:
// its PR; absent, the pr of the run. shown: the number of the thread in comments.md, when another PR of the run has the same thread ID.
// task-comments.md section 3.7: objection: Claude found new proof against the fix, and citeFound checks its quote. anyway: the user saw an
// objection and chose Fix anyway.
export const instructComments = z.object({
  pr: z.number().int(),
  run: z.number().int(),
  more: z.array(z.object({ pr: z.number().int(), run: z.number().int() })).optional(),
  threads: z.array(
    z.object({
      thread: z.number().int(),
      replyTo: z.number().int(),
      group: z.number().int().nullable(),
      pr: z.number().int().optional(),
      shown: z.number().int().optional(),
      anyway: z.boolean().optional(),
    }),
  ),
  verdicts: z
    .array(
      z.object({
        thread: z.number().int(),
        pr: z.number().int().optional(),
        verdict: z.enum(["fixed", "cannot", "objection", "pushback"]),
        reason: z.string(),
        why: z.enum(PUSHBACK_WHYS).nullable().default(null),
        cite: z.string().default(""),
        citeFound: z.boolean().nullable().default(null),
        quote: z.string().optional(),
      }),
    )
    .nullable()
    .default(null),
  drafted: z.boolean().default(false),
});
export type InstructComments = z.infer<typeof instructComments>;

// spec.md section 6.18.2: an instruct step. blockedBefore: the reason that the task had at the send; a stop or a failure restores it.
// committed: the step made its commit.
export const instructDetail = z.object({
  text: z.string(),
  part: z.number().int(),
  blockedBefore: taskBlocked.nullable(),
  result: z.enum(["done", "no_change", "stopped", "failed"]).nullable().default(null),
  committed: z.boolean().default(false),
  purpose: z.enum(INSTRUCT_PURPOSES).default("message"),
  comments: instructComments.nullable().default(null),
  ci: instructCi.nullable().default(null),
});
export type InstructDetail = z.infer<typeof instructDetail>;

const repoHead = z.object({ taskRepo: z.number().int(), head: z.string() });
// spec.md section 6.18.3: an update step. preHeads: the head, base_commit, and pinned commit of every repository of the part before any
// git command; an abort and Undo restore them. postHeads: the heads after the update. result: green or red checks, an abort with its
// reason, or a restart of the app during the update (recovered: the app reset the repositories after that restart).
export const updateDetail = z.object({
  repos: z.array(z.object({ taskRepo: z.number().int(), base: z.string(), mode: z.enum(["rebase", "merge"]), newBaseHead: z.string() })),
  // baseChanged: the flag of "Pick a base branch" (spec.md section 6.16.7), which an abort and Undo restore. baseCommit and pinned are of
  // the task_repo row, which all parts share. partBase: task_pr.base_commit of this part, absent without a row and in an older update.
  // pushed: the last pushed commit, only in an update from the task branch (updateFrom), because that update moves it.
  preHeads: z.array(
    repoHead.extend({
      baseCommit: z.string().nullable(),
      pinned: z.string().nullable(),
      baseChanged: z.boolean().default(false),
      partBase: z.string().optional(),
      pushed: z.string().optional(),
    }),
  ),
  postHeads: z.array(repoHead).default([]),
  stops: z.number().int().default(0),
  resolved: z.boolean().default(false),
  result: z.enum(["green", "red", "aborted", "restart"]).nullable().default(null),
  reason: z.string().nullable().default(null),
  undone: z.boolean().default(false),
  recovered: z.boolean().default(false),
});
export type UpdateDetail = z.infer<typeof updateDetail>;

// docs/plans/task-builder-v2.md section 7.6: the caps of the files that one run leaves in ./out.
export const OUT_FILES_MAX = 20;
export const OUT_FILE_BYTES = 10 * 1024 * 1024;
// dir: the folder name under <task dir>/files/claude/. files: the copied files by path under ./out, sorted. skipped: at most
// OUT_FILES_MAX entries; more counts the rest.
export const outDetail = z.object({
  dir: z.string(),
  files: z.array(z.object({ path: z.string(), size: z.number().int() })),
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })),
  more: z.number().int().default(0),
});
export type OutDetail = z.infer<typeof outDetail>;

// spec.md section 6.18.2: the note of a follow-up that does not run again, because its PR merged or was declined.
export const LEFT_CHANGES = "The last changes of Claude are not committed, and they are in the folder under “Folders on this computer”.";

// task_step.detail_json. Every key has a default, so an older row still parses.
export const stepDetail = z.object({
  commands: z
    .array(
      z.object({
        // The ID of the command in commands_json. null in a row from before task-builder-v2.md section 6.2.
        id: z.string().nullable().default(null),
        name: z.string(),
        argv: z.array(z.string()),
        exit: z.number().int().nullable(),
        ms: z.number(),
        tail: z.string(),
        // spec.md section 6.7, Excerpt: the first error lines of an output that is longer than OUTPUT_TAIL, from the part that tail does
        // not hold. Absent: the tail holds the whole output, or the row is older.
        excerpt: z.string().optional(),
        // The reason when the command never started, such as "Not found: .venv/bin/python". null: it started.
        notRun: z.string().nullable().default(null),
        // task-builder-v2.md section 6.2: the app did not start the command, because a build before it failed. notRun names the build.
        skipped: z.boolean().default(false),
        // running: the command runs now, and tail is its output so far. timedOut: the command reached its time limit timeoutSec.
        running: z.boolean().default(false),
        timedOut: z.boolean().default(false),
        timeoutSec: z.number().int().nullable().default(null),
        // skip-check.md section 7. Not skipped above, which the app sets after a red build. userSkip: the command is red, and a skip of the
        // user accepts its failure. before: a command with a skip, compared with the failure of the skip when the checks ended: the same
        // failure, another failure, or a green run, which ends the skip. unsure: the app cannot compare the outputs, because one shows no
        // failure or is cut, so the skip holds only until the next change of the files. Absent: the command had no skip.
        userSkip: z.boolean().optional(),
        before: z.enum(["same", "other", "passed"]).optional(),
        unsure: z.boolean().optional(),
        // The newest step of the part when the user skipped this failure. StepDetail.skips holds the mark.
        skipAt: z.number().int().optional(),
        // skip-check.md section 7: a red command compared with its run on the part base, by the rule of the skips. other: its errors
        // differ. red: it also failed there, and the app cannot compare the outputs. none: the app has no result of this command from
        // before the part. Absent: a green command, or an old row. It does not decide the stop red_before.
        base: z.enum(["same", "other", "red", "passed", "none"]).optional(),
        // The output of this red command cannot be compared, so a skip of it holds only until the next change of the files. no_line: it
        // names no failure. cut: the app kept only a part of it.
        noCompare: z.enum(["no_line", "cut"]).optional(),
      }),
    )
    .default([]),
  // skip-check.md section 7: the IDs of the commands of this row whose failure the user skipped for the part. Undo takes an ID out.
  skips: z.array(z.string()).default([]),
  // skip-check.md section 7: the files of the part before and after the commands of this row (worktree.ts contentOf). null: git could not
  // tell. Absent: no failure of the row or skip of the part needs it.
  content: z.object({ start: z.string().nullable(), end: z.string().nullable() }).optional(),
  diffStat: z
    .object({ files: z.number().int(), added: z.number().int(), removed: z.number().int(), lines: z.number().int() })
    .nullable()
    .default(null),
  findings: z.array(z.number().int()).default([]),
  question: z.number().int().nullable().default(null),
  specChange: z
    .object({ paths: z.array(z.string()) })
    .nullable()
    .default(null),
  deniedPaths: z.array(z.string()).default([]),
  patch: z.string().nullable().default(null),
  notes: z.array(z.string()).default([]),
  // The checks of the old tests step, whose new tests had to fail (AC-B10). Only old rows set it.
  expectRed: z.boolean().default(false),
  // The checks on the part base before the first Claude step of the part. The fix steps compare with them (spec.md section 6.7).
  baseline: z.boolean().default(false),
  // A baseline row (spec.md section 6.7, Baseline): the setupHash of the setup commands and APP_BUILD of the app that ran it. null: an
  // older row. The row is stale when either value differs now. A row of another app build with the same setupHash still serves the
  // red_before ask (loop.ts greenOrFix).
  setupHash: z.string().nullable().default(null),
  app: z.string().nullable().default(null),
  // The app stopped at these checks, because each failing command had the same failure on the part base, or on a base row of another
  // app build with the same setup commands. Continue then lets the fix steps run.
  redBefore: z.boolean().default(false),
  // spec.md section 6.7: Continue on red/check_env or red/check_time ("Run the checks again") marks the step of the reason. The next
  // checks of the part clear the mark, and red checks then stop with red/checks before any fix run.
  rerun: z.boolean().default(false),
  // A check step that started on a clean worktree: its HEAD, and the setupHash of its command list. The final checks skip on a green
  // record with both equal (spec.md section 6.7). null: the worktree had changes, or the row is older.
  head: z.string().nullable().default(null),
  commandsHash: z.string().nullable().default(null),
  // A Claude step (build-redesign.md section 2.3). checked: after the run, the git state check and the path check found no problem, so
  // Continue keeps its changes. false in a row from before the rule. dirtyBefore: the changed paths at the start of the first attempt of
  // the step, without the files of the setup mark, so a continuation counts the kept changes as its own.
  checked: z.boolean().default(false),
  dirtyBefore: z.array(z.string()).default([]),
  // spec.md section 6.18.2: a run of a follow-up that ended with the same files as at its start. false also in a row that an app stop cut.
  same: z.boolean().default(false),
  // An old tests step whose refused changes the loop reset (AC-B10). Only old rows set it.
  redo: z.boolean().default(false),
  // part-session.md section 2.2: a session run. id: the session ID of its init, null when the run sent none. resumed: the run forked the
  // kept transcript. why: the reason for a fresh session, null for a resume. purpose: why the run ran (section 9.3.3).
  session: z
    .object({
      id: z.string().nullable(),
      resumed: z.boolean(),
      why: z.string().nullable(),
      purpose: z.enum(SESSION_PURPOSES),
    })
    .nullable()
    .default(null),
  // A Claude step: its summary, and needsBase with its reason (spec.md section 6.18.2).
  summary: z.string().nullable().default(null),
  needsBase: z.object({ reason: z.string() }).nullable().default(null),
  // A Claude step: the targets of its Write and Edit calls that ended without an error, from the part folder. The next commit takes the
  // new files among them (spec.md section 6.7, Commit).
  written: z.array(z.string()).default([]),
  // A shell step that ended ok: the new files that git does not ignore and that its Bash commands wrote, from the part folder. The commit
  // leaves them out. The next Claude step reads them in context/failure.md (spec.md section 6.21.5).
  bashFiles: z.array(z.string()).default([]),
  // fix-setup-checks.md section 4.1: a check step. The tracked paths, from the main repository root, that the commands of the step made
  // new in git status or whose content they changed. The commit leaves them out, unless a later Claude step wrote them.
  made: z.array(z.string()).default([]),
  // fix-setup-checks.md section 4.1: a check step that is not setup. The new untracked paths, from the main repository root, that its
  // commands made. The backup patches and the views of Claude's work leave them out, unless a Claude step wrote them.
  madeNew: z.array(z.string()).default([]),
  // spec.md AC-PRG33: a check step. The untracked paths, from the main repository root, that were on disk before its commands ran, less the
  // files of the app and of the setup and check commands.
  newFiles: z.array(z.string()).default([]),
  // spec.md AC-PRG39: a follow-up. asks: the decisions (task_question IDs) that its text changes. undone: a Stop undid its work.
  asks: z.array(z.number().int()).default([]),
  undone: z.boolean().default(false),
  // spec.md AC-PRG50: a commit or update row. The repositories ("<project>/<repo>") whose commits something other than the app changed
  // before the row recorded them.
  foreign: z.array(z.string()).default([]),
  // spec.md AC-PRG50: the commits that the app made after this row and that no commit row holds yet. A lock or an app end can stop the app
  // between such a commit and its row.
  ownCommits: z.array(z.string()).default([]),
  // spec.md AC-PRG246: a commit row. A merge by hand moved the base commit of the part. base: the one before, while the row had head.
  starts: z.array(z.object({ taskRepo: z.number().int(), head: z.string(), base: z.string() })).optional(),
  // spec.md AC-PRG69: a pr or retarget row. The line of TaskPrDto.otherHead. It is in notes too.
  otherHead: z.string().optional(),
  // no-main-pr.md rule 1: a failed push row. The commit onto of the target branch to has the change of head already, so a PR would be empty.
  // The base check compares again. end: over = the target does not have the change now, final = it had the change when the part ended.
  landed: z.object({ head: z.string(), to: z.string(), onto: z.string(), end: z.enum(["over", "final"]).optional() }).optional(),
  // spec.md AC-PRG194: the check of a merged part whose commit head is not on the server. text: the sentence, null for nothing to tell.
  unsent: z.object({ head: z.string(), text: z.string().nullable() }).optional(),
  // spec.md AC-PRG122: a pr row. The PR grant opened this PR, not a click. In a failed row: its create can have reached the server.
  byApp: z.boolean().optional(),
  // spec.md AC-PRG83: a push row. The commit that the app sent, also when the push looked failed.
  sent: z.string().optional(),
  // spec.md AC-PRG118: a push row. The app got no answer, so nobody knows if sent is on the server. An answer removes it.
  lost: z.literal(true).optional(),
  // docs/plans/review-v2/library-again.md: a push row of a later round. The branch name of that round. Absent: the branch of the part.
  branch: z.string().optional(),
  // spec.md AC-PRG84: a push row. The line of TaskPrDto.movedBack. It is in notes too.
  movedBack: z.string().optional(),
  // task-builder-v2.md section 7.6: the files that the run left in ./out and the app kept. null: none, or a row from before.
  out: outDetail.nullable().default(null),
  // spec.md section 6.18.6.
  instruct: instructDetail.nullable().default(null),
  update: updateDetail.nullable().default(null),
  // get-commits.md: an update row that takes the commits of the task branch on the server. Absent: "Update from <base>".
  updateFrom: z.literal("branch").optional(),
  // An update row: the sentences of the files that the update or its Undo moved into patches. The Task view shows them.
  aside: z.array(z.string()).default([]),
  // jenkins-logs.md section 4: a row of kind question with item ci.
  look: ciLook.nullable().default(null),
  resolve: z
    .object({ taskRepo: z.number().int(), paths: z.array(z.string()) })
    .nullable()
    .default(null),
  // spec.md section 6.21: a Claude step with the Bash tool. rules: the allow patterns of the run. checks: the approved checks that the
  // step could run. commands: at most 50, in run order. running: only while the run goes on. output: the last OUTPUT_BYTES of the output.
  // refused: the number of refused commands.
  shell: z
    .object({
      mode: z.enum(SHELL_MODES),
      rules: z.array(z.string()),
      checks: z.array(z.string()).default([]),
      commands: z.array(
        z.object({
          command: z.string(),
          state: z.enum(["ok", "error", "refused", "stopped", "running"]),
          ms: z.number(),
          output: z.string().optional(),
        }),
      ),
      refused: z.number().int(),
    })
    .nullable()
    .default(null),
  // spec.md section 6.21: the commands that the step asks to allow, and the user's choice for each pattern.
  allowAsk: z
    .object({
      requests: z.array(allowRequest),
      decisions: z.array(z.object({ pattern: z.string(), choice: z.enum(ALLOW_CHOICES) })).default([]),
    })
    .nullable()
    .default(null),
  // add-repo.md section 5.2: the repository that the step asks for. repo, why: the words of Claude. project, slug: the repository that
  // the user added, which can differ from repo. Absent until then.
  repoAsk: z
    .object({
      repo: z.string(),
      why: z.string(),
      state: z.enum(REPO_ASK_STATES),
      project: z.string().optional(),
      slug: z.string().optional(),
    })
    .nullable()
    .default(null),
  // ps5-plan.md D5: a build, fix, or instruct run row holds the task IDs that the tasks file ticks against HEAD at the run end. A commit
  // row holds the ticks of its commit.
  ticked: z.array(z.string()).default([]),
  // ps5-plan.md D5: the try of a fix run of the checks ("Test-fix tries"), or the round of a judging run (REVIEW_FIX_TRIES). The loop
  // writes it at the run start, so the running row has it.
  tries: z.object({ n: z.number().int(), of: z.number().int() }).nullable().default(null),
  // fix-setup-checks.md section 6.2: a repair row. from: the REPAIR_REASONS key of the reason. step: the failed check row. before: the
  // reason that the click cleared. again: the loop wrote the row for one more run of the same click, so the cap does not count it.
  // cause, quote: the checkCause of the result. set: the reason that the run left.
  repair: z
    .object({
      from: z.string(),
      step: z.number().int(),
      before: taskBlocked,
      again: z.boolean().optional(),
      cause: z.enum(["env", "code"]).nullable().optional(),
      quote: z.string().nullable().optional(),
      set: taskBlocked.nullable().optional(),
    })
    .nullable()
    .default(null),
  // fix-setup-checks.md section 6.3: a repair row. The command changes that passed the app checks, with their decisions.
  proposals: z.array(commandProposal).default([]),
});
export type StepDetail = z.infer<typeof stepDetail>;
// The keys with a default can be left out of a patch.
export type StepDetailInput = z.input<typeof stepDetail>;
// StepDetail.patch of a reset that saved no patch file. It still marks the reset for the Continue rule (build-redesign.md section 2.2).
// The loop compares the stored value, so it never changes.
export const PATCH_LOST = "no file: the app could not save them";

// ---------- Run results (spec.md section 6.5) ----------

const option = z.object({ label: z.string().max(120), detail: z.string().max(300) });

// docs/plans/task-builder-v2.md section 7.3: the details that Claude decided itself, and a decision of Claude. A non-blocking ask records
// the option that Claude took.
const assumptions = z
  .array(z.object({ text: z.string().max(300), why: z.string().max(300).default(""), instead: z.string().max(300) }))
  .max(ASSUMPTIONS_MAX)
  .default([])
  .describe("The details that you decided yourself. In why, give your reason in one sentence. In instead, give the other way.");
const claudeAsk = z.object({
  decision: z.string().max(300),
  why: z.string().max(300),
  options: z
    .array(z.object({ label: z.string().max(120), effect: z.string().max(300) }))
    .min(2)
    .max(5),
  recommended: z.number().int().min(0),
  blocking: z.boolean(),
});

export const interviewResult = z.object({
  done: z.boolean().describe("true when no question would change the plan."),
  summary: z.string().max(1500).describe("What the task asks for and what you plan to build, in plain words."),
  questions: z
    .array(
      z.object({
        id: z.string().regex(/^q[0-9]{1,2}$/),
        text: z.string().max(300),
        why: z.string().max(300),
        kind: z.enum(["choice", "text"]),
        options: z.array(option).max(5),
        recommended: z.number().int().min(0).nullable(),
      }),
    )
    .max(8),
  unknowns: z.array(z.string().max(300)).max(10).default([]),
  assumptions,
  coverage,
});
export type InterviewResult = z.infer<typeof interviewResult>;
export const interviewJsonSchema = (): Record<string, unknown> => aiJsonSchema(interviewResult);

// docs/plans/task-builder-v2.md section 5.1: the kinds of a step outside Claude and their owner. The owner follows from the kind. D3 is
// deferred and D4 is not built, so ci_rebuild and remote_check stay user steps.
export const EXTERNAL_KINDS = [
  "submodule_pointer",
  "jira_move",
  "ci_rebuild",
  "remote_check",
  "merge",
  "approve",
  "tracker_comment",
  "secret",
  "ci_job",
  "manual_verify",
  "other",
] as const;
export type ExternalKind = (typeof EXTERNAL_KINDS)[number];
export type ExternalOwner = "app" | "user";
export const externalOwner = (kind: ExternalKind): ExternalOwner => (kind === "submodule_pointer" || kind === "jira_move" ? "app" : "user");
// Section 11.4: the states of a checklist row (task_external.state).
export const EXTERNAL_STATES = ["open", "done", "waived"] as const;
export type ExternalState = (typeof EXTERNAL_STATES)[number];
export const EXTERNAL_MAX = 20;
export const OUTSIDE_MAX = 10;

const specPart = z.object({
  n: z.number().int().min(1),
  kind: z.enum(["contract", "part", "cleanup", "prep", "spike"]),
  title: z.string().max(120),
  goal: z.string().max(300),
  lines: z.number().int().min(1),
  acceptance: z
    .array(z.object({ id: z.string(), text: z.string().max(500) }))
    .min(1)
    .max(20),
  // limits.md decision 4: test IDs, paths, symbols, part references, and commands stay exact. The app never cuts them.
  tests: z.array(z.object({ test: exact(z.string().max(300)), proves: z.array(z.string()).min(1) })).max(30),
  tasks: z
    .array(
      z.object({
        id: z.string(),
        title: z.string().max(200),
        files: z.array(z.string()).max(30),
        run: z
          .array(exact(z.string().max(300)))
          .min(1)
          .max(10),
        done: z.string().max(300),
        // task-builder-v2.md section 5.1. A plan stored before has neither: the defaults.
        proof: z
          .object({
            command: exact(z.string().max(60).describe("The exact name of a command in testing.commands or of a saved command.")),
            test: exact(z.string().max(400).describe("The path of a test file that an approved command runs.")),
          })
          .default({ command: "", test: "" })
          .describe("Set at least one of command and test."),
        where: exact(z.string().max(60)).default("local").describe('"local", or the name of a build host that the manifest lists.'),
      }),
    )
    .min(1)
    .max(15),
  // spec.md section 6.20.4: sub-task mode only. after: a part number such as "2", or the key of a tracked sub-task. A part without a start
  // builds on the part before it (user decision of 2026-11-02).
  keys: z.array(z.string().regex(JIRA_KEY)).max(5).default([]),
  start: z.enum(START_MODES).default("stack"),
  after: exact(z.string().max(40)).nullable().default(null),
  startReason: z.string().max(300).default(""),
});

// spec.md section 6.22.7: the contracts and risks of a spec result.
const contract = z.object({
  name: z.string().max(200).describe("The route, table, column, type, function signature, event, config key, or CLI flag."),
  path: exact(z.string().max(400)).default("").describe("The file at the base commit that defines it. Empty for a new contract."),
  change: z.enum(["add", "change", "remove"]),
  users: z.string().max(300).describe("The callers, clients, or stored data that depend on it."),
  compat: z.string().max(300).describe("How the current users keep working, or why the change breaks them."),
  part: z.number().int().min(1).nullable().default(null).describe("The part that makes the change. null: the whole task."),
});
const risk = z.object({
  text: z.string().max(300).describe("What can break."),
  check: z.string().max(300).describe("The test, check, or review step that catches it."),
  part: z.number().int().min(1).nullable().default(null),
});
const problemId = z.string().regex(/^[ap][0-9]{1,2}$/);

export const PLAN_SEVERITIES = ["blocker", "major", "minor", "info"] as const;
export type PlanSeverity = (typeof PLAN_SEVERITIES)[number];
// An app check (a<n>) or a problem of the plan check run (p<n>).
export const planProblem = z.object({
  id: problemId,
  severity: z.enum(PLAN_SEVERITIES),
  part: z.number().int().min(1).nullable(),
  path: z.string().max(400),
  line: z.number().int().min(1).nullable(),
  text: z.string().max(500),
  fix: z.string().max(500),
});
export type PlanProblem = z.infer<typeof planProblem>;

export const specResult = z.object({
  title: z.string().max(200),
  size: z.enum(TASK_SIZES),
  estimate: z.object({
    parts: z.number().int().min(1).max(SUBTASK_PARTS_MAX),
    lines: z.number().int().min(1),
    files: z.number().int().min(1),
    modules: z.array(z.string().max(60)).max(20),
    db: z.boolean(),
    api: z.boolean(),
    unknowns: z.array(z.string().max(300)).max(10),
  }),
  map: z
    .array(
      z.object({
        path: exact(z.string().max(400)),
        line: z.number().int().min(1).nullable(),
        symbol: exact(z.string().max(200)).default(""),
        kind: z.enum(["change", "pattern", "test", "caller", "migration", "api"]),
        what: z.string().max(300),
      }),
    )
    .min(1)
    .max(40)
    .describe("The integration map: code that exists at the base commit."),
  // Small: change holds the Change section, and design and spec stay null. Medium and large: change stays empty.
  change: z.string().max(2000).default(""),
  design: z
    .object({
      decision: z.string().max(2000),
      alternatives: z.string().max(1000).default(""),
      risks: z.string().max(1500).describe("The Rollout section: only the flag, or the expand, migrate, and contract steps."),
    })
    .nullable()
    .default(null),
  spec: z
    .object({ behavior: z.string().max(3000), edgeCases: z.string().max(2000), outOfScope: z.string().max(1000) })
    .nullable()
    .default(null),
  parts: z.array(specPart).min(1).max(SUBTASK_PARTS_MAX),
  testing: z.object({
    commands: z
      .array(
        z.object({
          name: exact(z.string().max(60)),
          kind: z.enum(COMMAND_KINDS),
          argv: exact(
            z
              .array(exact(z.string().max(1000)))
              .min(1)
              .max(32),
          ),
          // spec.md section 6.3: a longer time limit in seconds and its reason. toPlan caps it, so a large value does not fail the plan.
          timeoutSec: z.number().nullable().default(null),
          timeoutReason: z.string().max(300).default(""),
        }),
      )
      .max(10),
    // task-builder-v2.md section 6.1: the saved commands of ./context/commands.md that the plan keeps. null: a result from before.
    keep: z
      .array(exact(z.string().max(40)))
      .max(20)
      .nullable()
      .default(null)
      .describe("The IDs of the saved commands in ./context/commands.md that the plan needs."),
    services: z.array(z.string().max(200)).max(10),
    notes: z.string().max(2000),
    // spec.md section 6.21 (D2): the command patterns that the implement steps run themselves.
    allow: z.array(allowProposal).max(ALLOW_PROPOSALS_MAX).default([]),
  }),
  flag: z
    .object({ name: exact(z.string().max(120)), removal: z.string().max(300) })
    .nullable()
    .default(null),
  questions: z.array(z.string().max(300)).max(10).default([]),
  assumptions,
  // spec.md section 6.16.5, Proposals: other repositories from context/repo-list.md that the change needs.
  repos: z
    .array(z.object({ project: exact(z.string().max(100)), repo: exact(z.string().max(100)), reason: z.string().max(300) }))
    .max(PROPOSALS_MAX)
    .default([]),
  // spec.md section 6.20.4: the open PRs at once that Claude proposes in sub-task mode.
  maxOpen: z.number().int().min(1).max(MAX_OPEN_CAP).nullable().default(null),
  maxOpenReason: z.string().max(300).default(""),
  contracts: z.array(contract).max(12).default([]),
  risks: z.array(risk).max(8).default([]),
  // spec.md section 6.22.6: the answers of a repair run.
  repairs: z
    .array(z.object({ id: problemId, fixed: z.boolean(), note: z.string().max(300) }))
    .max(APP_CHECKS_MAX + PLAN_PROBLEMS_MAX)
    .default([])
    .describe("Only when ./context/plan-check.md exists: one entry for each problem ID in it. Else empty."),
  // task-builder-v2.md section 5.1: the steps that need the app or the user. They are never plan tasks.
  external: z
    .array(
      z.object({
        id: z.string().regex(/^E[0-9]{1,2}$/),
        kind: z.enum(EXTERNAL_KINDS),
        title: z.string().max(200),
        after: z.number().int().min(1).nullable().describe("The part that the step follows. null: the whole task."),
        host: exact(z.string().max(60)).default("").describe("The build host of the step, or empty."),
        why: z.string().max(300).describe("Why Claude cannot do this step in its sandbox."),
      }),
    )
    .max(EXTERNAL_MAX)
    .default([])
    .describe("The steps for the app or the user, such as a merge, a Jira move, a CI job, or a secret."),
  coverage,
});
export type SpecResult = z.infer<typeof specResult>;
export const specJsonSchema = (): Record<string, unknown> => aiJsonSchema(specResult);

// spec.md section 6.22.7: the result of the plan check run.
export const planCheckResult = z.object({
  summary: z.string().max(500).describe("One or two lines: does the plan fit the code?"),
  problems: z
    .array(
      z.object({
        id: z.string().regex(/^p[0-9]{1,2}$/),
        severity: z.enum(["blocker", "major", "minor"]),
        part: z.number().int().min(1).nullable().describe("The plan part that the problem concerns, else null."),
        path: exact(z.string().max(400))
          .default("")
          .describe("The file at the base commit that shows the problem. Empty when no file shows it."),
        line: z.number().int().min(1).nullable().default(null),
        text: z.string().max(500).describe("What is wrong, in one or two sentences."),
        fix: z.string().max(500).describe("What the plan must say instead."),
      }),
    )
    .max(PLAN_PROBLEMS_MAX),
  coverage,
});
export type PlanCheckResult = z.infer<typeof planCheckResult>;
export const planCheckJsonSchema = (): Record<string, unknown> => aiJsonSchema(planCheckResult);

// task.docs_json.check (spec.md section 6.22.7). machine.ts planCheckMachine holds the transitions. version: docs.version of the plan
// that the state belongs to. sent: the problems of the repair run. text: the reason of failed or stopped, or a note.
export const PLAN_CHECK_STATES = ["pending", "clean", "shown", "repairing", "repaired", "failed", "stopped"] as const;
export type PlanCheckState = (typeof PLAN_CHECK_STATES)[number];
export type PlanCheck = {
  state: PlanCheckState;
  version: number;
  summary: string;
  problems: PlanProblem[];
  sent: PlanProblem[];
  repairs: SpecResult["repairs"];
  text: string;
};

// fix-setup-checks.md section 8: one command change of a repair run. find-commands.md section 2.3 extends it.
const commandChangeItem = z.object({
  id: exact(z.string().max(40)).nullable().describe("The ID of an approved command in ./context/step.md. null adds a setup command."),
  kind: z.enum(COMMAND_KINDS),
  name: z.string().describe("The name of a new setup command. A change of an approved command keeps its name."),
  // describe() gives a new schema, so it comes inside exact().
  argv: exact(
    z
      .array(exact(z.string().max(1000)))
      .max(MAX_TASK_COMMAND_ARGS)
      .describe("The full new argument list. The first item is the program. No shell runs."),
  ),
  timeoutSec: z.number().describe("The time limit in seconds."),
  why: z.string().max(300),
});

const resultPoint = z.object({
  id: z.number().int().describe("The point number from ./context/failure.md."),
  verdict: z.enum(["fixed", "pushback"]),
  why: z.enum(PUSHBACK_WHYS).nullable(),
  reason: z.string().min(1).max(500),
  cite: z.string().max(300).default(""),
});
export const implementResult = z.object({
  summary: z.string().max(1000),
  done: z.boolean().describe("true only when the step is complete."),
  tests: z.array(z.string()).max(50).default([]).describe("The test files that this step added or changed."),
  question: z
    .object({
      text: z.string().max(300),
      why: z.string().max(300),
      options: z.array(option).max(5),
      recommended: z.number().int().min(0).nullable(),
    })
    .nullable()
    .default(null),
  asks: z
    .array(claudeAsk)
    .max(ASKS_MAX)
    .default([])
    .describe(
      "Choices that change behavior that users see, a contract, data, or the scope. With blocking false, you took the recommended option.",
    ),
  assumptions,
  specChange: z.string().max(1000).default("").describe("Why you changed a plan file. Empty when you did not."),
  // spec.md section 6.18.2.
  needsBase: z.boolean().default(false).describe("true when the change needs the newest base branch."),
  needsBaseReason: z.string().max(300).default(""),
  // spec.md section 6.21 (D3).
  allowRequest: z
    .array(allowRequest)
    .max(ALLOW_REQUESTS_MAX)
    .default([])
    .describe("The commands to allow, when Claude Code refused a command that the step needs."),
  notes: z.array(z.string().max(500)).max(20).default([]),
  // part-session.md section 2.3: the task IDs that the run ticked in the tasks file, the verdict on each review point (pushback.md
  // section 6.23.2), and what broke a red CI build (jenkins-logs.md section 2).
  ticked: z.array(z.string().max(40)).max(30).default([]).describe("The task IDs that you ticked in this run."),
  points: z.array(resultPoint).max(MAX_FINDINGS).default([]),
  // "Description may be out of date": a comment run names a reviewer request about the PR title or description.
  descriptionAsk: z.string().max(300).default("").describe("A reviewer request about the PR title or description. Empty when none."),
  ci: z
    .object({
      caused: z.enum(CI_CAUSED).describe("change: this PR broke the build. other: something else did. unclear: the log does not show it."),
      why: z.string().max(300),
      lines: z
        .array(z.string().max(500))
        .max(CI_LINES_MAX)
        .describe("The lines of ./context/ci-log.md that show the cause, copied exactly."),
    })
    .nullable()
    .default(null)
    .describe("Only in a run that looks for the cause of a red build. Else null."),
  // task-builder-v2.md section 6.3: a fix run of red checks says that the fault is outside the code. quote: a line of the check output.
  checkCause: z
    .object({ cause: z.enum(["env", "code"]), quote: z.string().max(500) })
    .nullable()
    .default(null)
    .describe("env: a broken command, a missing tool, or a fault of the computer or the network. null: no check failure to judge."),
  // fix-setup-checks.md section 8: the command changes of a repair run. The app checks each one (section 5.4) and drops a bad one with a
  // note, so the name, the kind rules, and the time limit range are no schema caps. The argument list is exact: a cut list is wrong.
  commandChange: z
    .array(commandChangeItem)
    .max(COMMAND_CHANGES_MAX)
    .default([])
    .describe("Only in a repair run: the changes of approved commands that make them work."),
  // task-builder-v2.md section 5.4 (D10): the open plan tasks that need the app or the user. The app moves each one to the checklist.
  outside: z
    .array(
      z.object({
        task: exact(z.string().max(40).describe("The ID of an open task of the plan, such as T2.3.")),
        kind: z.enum(EXTERNAL_KINDS),
        why: z.string().max(300),
        blocking: z.boolean().describe("true only when the part cannot go on before the step is done."),
      }),
    )
    .max(OUTSIDE_MAX)
    .default([])
    .describe("The open tasks that need the app or the user. Do not tick them."),
  // add-repo.md section 5.2. The name only fills the form of the user, so the app can cut it.
  needsRepo: z
    .object({ repo: z.string().min(1).max(200).describe("The repository as PROJECT/repo."), why: z.string().max(300) })
    .nullable()
    .default(null)
    .describe("The repository that the task must change too and that ./context/repos.md does not list. Else null."),
  // delete-conflicts.md: the app takes an entry only for a path that conflicts.md lists as changed by the task and deleted by the other side.
  deletedFiles: z
    .array(
      z.object({
        path: exact(z.string().max(1000).describe("The path exactly as ./context/conflicts.md lists it.")),
        action: z.enum(["delete", "keep"]),
        why: z.string().max(300),
      }),
    )
    .max(100)
    .default([])
    .describe("Only in a resolve step: each file that the other side deleted and the task changed."),
  coverage,
});
// The notes of update.ts stageResolved about a file that ends with one side of a conflict (AC-PRG175, AC-PRG275 to AC-PRG278, AC-PRG287). A path can
// hold a line end.
export const isVersionNote = (note: string) =>
  /^(In .+, the result has the version of |.+ (is gone|stays|is a new file now): .+, and .+ had (changed|deleted) it\.)/s.test(note);
// The result of a comment run. The schema for the CLI has no pushback, because the user chose Fix (task-comments.md section 3.6). The app
// still reads one, and loop.ts judgeComments stores it as cannot.
const commentPoints = <const V extends readonly [string, ...string[]]>(verdicts: V) => {
  const quote = z.string().max(500).optional().describe("Only for objection: the line at cite, copied verbatim.");
  return z
    .array(resultPoint.extend({ verdict: z.enum(verdicts), quote }))
    .max(MAX_FINDINGS)
    .default([]);
};
export const commentsResult = implementResult.extend({ points: commentPoints(["fixed", "cannot", "objection", "pushback"]) });
export type ImplementResult = z.infer<typeof commentsResult>;
// askRepo: the run may ask for a repository (add-repo.md section 4.1). Other runs do not see needsRepo.
export const implementJsonSchema = (comments = false, askRepo = false): Record<string, unknown> => {
  const s = comments ? implementResult.extend({ points: commentPoints(["fixed", "cannot", "objection"]) }) : implementResult;
  return aiJsonSchema(askRepo ? s : s.omit({ needsRepo: true }));
};

// find-commands.md sections 2.3 and 2.4a: one change of a "Find the commands" run. The app checks each one (proposals.ts checkFound),
// so the kind rules are no schema caps. null timeoutSec keeps the stored limit, or takes the default of the kind.
export const foundCommand = commandChangeItem.extend({
  op: z.enum(["add", "change", "remove"]).describe("add: a new command, with id null. change or remove: a command of the list."),
  id: exact(z.string().max(40)).nullable().describe("The ID of a command in ./context/commands.md. null for add."),
  name: z.string().describe("The name of a new command. A change or a removal keeps the stored name."),
  timeoutSec: z.number().nullable().describe("The time limit in seconds. null keeps the stored limit or the default of the kind."),
  why: z.string().max(300).describe("The file and the line that show the command."),
});
export type FoundCommand = z.infer<typeof foundCommand>;
export const findCommandsResult = z.object({
  summary: z.string().max(1000).describe("One or two lines: which files you read, and what you found."),
  changes: z.array(foundCommand).max(FOUND_COMMANDS_MAX),
  coverage,
});
export type FindCommandsResult = z.infer<typeof findCommandsResult>;
export const findCommandsJsonSchema = (): Record<string, unknown> => aiJsonSchema(findCommandsResult);

// A Claude ask in the shape of a task_question row. recommended null on an assumption: Claude took the text itself.
export type AskRow = { text: string; why: string; options: { label: string; detail: string }[]; recommended: number | null };
export const INSTEAD_LABEL = "Instead";
// why: absent in a result of before the field.
export const assumptionRows = (list: { text: string; why?: string; instead: string }[]): AskRow[] =>
  list.map((a) => ({ text: a.text, why: a.why ?? "", options: [{ label: INSTEAD_LABEL, detail: a.instead }], recommended: null }));
// task-builder-v2.md section 7.3: the old question is one blocking ask. A non-blocking ask that names no valid option records no
// choice of Claude, so it waits for the user as a blocking ask.
export function asksOf(r: Pick<ImplementResult, "question" | "asks" | "assumptions">): { blocking: AskRow[]; assumed: AskRow[] } {
  const blocking: AskRow[] = r.question ? [{ ...r.question }] : [];
  const assumed: AskRow[] = [];
  for (const a of r.asks) {
    const recommended = a.recommended < a.options.length ? a.recommended : null;
    const row = { text: a.decision, why: a.why, options: a.options.map((o) => ({ label: o.label, detail: o.effect })), recommended };
    (a.blocking || recommended === null ? blocking : assumed).push(row);
  }
  return { blocking, assumed: [...assumed, ...assumptionRows(r.assumptions)] };
}

export const replanResult = z.object({
  changed: z.boolean(),
  reason: z.string().max(1000),
  // spec.md section 6.5 reuses specResult.shape.parts, but its min(1) would refuse the empty list of changed false.
  parts: z.array(specPart).max(SUBTASK_PARTS_MAX).describe("The remaining parts. Empty when changed is false."),
  questions: z.array(z.string().max(300)).max(10).default([]),
  coverage,
});
export type ReplanResult = z.infer<typeof replanResult>;

// The profile of a task step (spec.md section 6.2): the stored profile while it exists and is no Explain profile, else the shipped
// default profile (DEFAULT_PROFILE in src/server/review/catalog.ts), else the first review profile.
export function taskProfileId(profiles: readonly { id: string; explain: boolean }[], want: string | null): string {
  const ok = (id: string | null): id is string => id !== null && profiles.some((p) => p.id === id && !p.explain);
  if (ok(want)) return want;
  if (ok("general")) return "general";
  return profiles.find((p) => !p.explain)?.id ?? profiles[0]?.id ?? "general";
}
