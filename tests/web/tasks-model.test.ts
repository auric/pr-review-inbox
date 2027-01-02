// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 6.12 and 7.1 (WP-B5, AC-UX1, AC-UX3, AC-UX9): one test per state row of the Task view table for
// small tasks, the status line of a Tasks row, and the plain-word helpers. WP-MR3 adds the rows of several repositories (section 6.16).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { noMergeText } from "../../src/server/tasks/pointer";
import type {
  AttachmentDto,
  AttachmentMeta,
  BranchCheckDto,
  BuildDto,
  PartCiDto,
  PartCommentsDto,
  PartHold,
  PartWait,
  SubtaskDto,
  TaskDto,
  TaskPartDto,
  TaskPrDto,
  TaskQuestionDto,
  TaskRepoDto,
  TaskRowDto,
  TaskStepDto,
} from "../../src/shared/dto";
import {
  type CiLook,
  type CommandProposal,
  LEFT_CHANGES,
  PATCH_LOST,
  REASON_EXITS,
  REPAIR_REASONS,
  type ReasonExit,
  type StepDetail,
  stepDetail,
  stepStrip,
  subtaskTally,
  type TaskBlocked,
  taskProfileId,
} from "../../src/shared/task";
import { otherState, type PartFacts, partWait, phaseRow, type RowPhase, rowPhase } from "../../src/shared/task-status";
import { COMMAND_HOLD, CommandProposalForm } from "../../src/web/tasks/CommandProposal";
import { LogTab } from "../../src/web/tasks/LogTab";
import {
  ACCESS_TEXT,
  type ActionKind,
  addPlanSentence,
  alsoPushed,
  argvDiff,
  basePicks,
  branchApproval,
  branchesError,
  branchNote,
  checkLine,
  childPushes,
  choiceOf,
  closeConfirm,
  commentsLine,
  currentPart,
  defaultFocus,
  defaultTask,
  elapsed,
  existsIn,
  type FileChoice,
  fileChoiceState,
  fileChoices,
  fileGroups,
  fileMeta,
  findingToast,
  firstPick,
  firstPicks,
  fixThreads,
  goneBase,
  groupChoice,
  inTask,
  keepsFocus,
  leaveConfirm,
  leftPoints,
  listText,
  logRows,
  NO_MERGE,
  noPrText,
  objected,
  openQuestions,
  otherChecksLine,
  overLimit,
  parentHint,
  partLabel,
  partRef,
  partRows,
  partsHeader,
  partsPlan,
  patchText,
  pickedPrefix,
  plannedBranch,
  plannedTasks,
  planPush,
  planSentence,
  pointerRow,
  prBuild,
  prefixProblem,
  problemPart,
  proposals,
  prRowLook,
  prTarget,
  prTitle,
  questionPart,
  questionSource,
  questionsMarkdown,
  REPAIR_CAP_LINE,
  REPOS_SHOWN,
  readyNotes,
  redBuilds,
  repairAnswer,
  repairsOf,
  replies,
  replyPosts,
  repoChoices,
  repoMatches,
  repoName,
  resetText,
  reviewChoice,
  roleText,
  rowSize,
  rowStatus,
  type SendGroup,
  STEP_TEXT,
  sameWords,
  sendOf,
  sendResult,
  sessionNote,
  sessionRows,
  sessionRuns,
  sessionTitle,
  shownView,
  showRepos,
  skipsPr,
  sortOffered,
  stageBadge,
  startCycle,
  startNowConfirm,
  stepLook,
  stoppedAt,
  stoppedSend,
  subPlanSentence,
  subtaskCount,
  subtaskRows,
  subtaskView,
  type TaskView,
  taskView,
  tellBox,
  ticks,
  timedOutCommand,
  toSort,
  uncommittedText,
  unsentLines,
  unsorted,
  verdictText,
  WITHOUT_SPEC_CONFIRM,
  withoutSpecConfirm,
  withSetup,
} from "../../src/web/tasks/model";
import { answersOf, QuestionsForm } from "../../src/web/tasks/Questions";
import { TellClaude } from "../../src/web/tasks/TellClaude";
import { draft, MIN, NOW, PLAN, part, prComments, prRow, step, task, thread } from "../support/task-samples";

// src/web/api.ts reads the session token when it loads, so the Task view loads under this stub. The test files share one global object.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { Content } = await import("../../src/web/tasks/TaskView");
const { PLAN_FORM } = await import("../../src/web/tasks/PlanTab");
if (stub) delete g.document;

console.log(`tasks-model.test.ts imported from ${Bun.resolveSync("../../src/web/tasks/model", import.meta.dir)}`);

const R = "Claude";

const question = (o: Partial<TaskQuestionDto> = {}): TaskQuestionDto => ({
  id: 1,
  source: "interview",
  round: 1,
  ord: 0,
  text: "Keep the old behavior?",
  why: "It changes the tests.",
  kind: "choice",
  options: [
    { label: "Keep it", detail: "" },
    { label: "Drop it", detail: "" },
  ],
  recommended: 0,
  answer: null,
  state: "open",
  step: 1,
  point: null,
  advice: null,
  askedAt: NOW,
  answeredAt: null,
  ...o,
});

const ESTIMATE: NonNullable<TaskDto["estimate"]> = { parts: 1, lines: 80, files: 1, modules: [], db: false, api: false, unknowns: [] };

const view = (t: TaskDto) => taskView(t, { runner: R, forge: "Bitbucket", now: NOW });
const HELD = { kind: "held" as const, step: 9, part: 7, text: "Part 1 is on hold. Its work is kept." };
const shape = (v: TaskView) => ({
  status: v.status,
  primary: v.primary?.label ?? null,
  more: v.more.map((a) => a.label),
  screen: v.screen,
});
const building = (o: Partial<TaskDto> = {}) =>
  task({ state: "implementing", size: "small", plan: { ...PLAN, approved: true }, estimate: ESTIMATE, parts: [part()], ...o });

describe("the Task view table (spec.md section 6.12, small rows)", () => {
  test("interview, running: Claude reads, no primary, Stop", () => {
    const v = view(task({ steps: [step({ id: 1, kind: "interview", state: "running", startedAt: NOW - 2 * MIN, endedAt: null })] }));
    expect(shape(v)).toEqual({ status: "Claude is reading the task and the code.", primary: null, more: ["Stop"], screen: "questions" });
    expect(v.detail).toBe("Running for 2 minutes.");
    expect(v.running).toBe(true);
  });

  test("interview, questions: the count, Answer N questions, and the recommended answers in More", () => {
    const v = view(
      task({
        blocked: { kind: "question", step: 1, text: "Claude has 2 questions before it writes the plan." },
        questions: [question(), question({ id: 2, ord: 1, kind: "text", options: [], recommended: null })],
        steps: [step({ id: 1, kind: "interview" })],
      }),
    );
    expect(shape(v)).toEqual({
      status: "Claude has 2 questions before it writes the plan.",
      primary: "Send answers",
      more: ["Use the recommended answers", "Stop"],
      screen: "questions",
    });
    expect(v.needsYou).toBe(true);
  });

  test("spec_draft, running: Claude writes the plan", () => {
    const v = view(task({ state: "spec_draft", steps: [step({ id: 2, kind: "spec", state: "running", endedAt: null })] }));
    expect(shape(v)).toEqual({ status: "Claude is writing the plan.", primary: null, more: ["Stop"], screen: "plan" });
  });

  test("spec_draft, ready: the size, the PR count, the lines, and Approve the plan", () => {
    const v = view(task({ state: "spec_draft", size: "small", plan: PLAN, estimate: ESTIMATE, docs: { plan: "# Plan", version: 1 } }));
    expect(shape(v)).toEqual({
      status: "The plan is ready: small, 1 PR, about 80 changed lines.",
      primary: "Approve the plan",
      more: ["Edit", "Change size", "Stop"],
      screen: "plan",
    });
  });

  test("Ask Claude again stands beside Approve the plan for each size, for an old approved plan, and for a task with sub-tasks", () => {
    const again = { kind: "ask-again" as const, label: "Ask Claude again" };
    const at = (o: Partial<TaskDto>) =>
      task({ state: "spec_draft", size: "small", plan: PLAN, estimate: ESTIMATE, docs: { plan: "# Plan", version: 1 }, ...o });
    for (const size of ["small", "medium", "large"] as const) {
      expect([size, view(at({ size })).second]).toEqual([size, again]);
      // The plan waits for a spec PR (spec-pr-path.md section 4.8).
      expect([size, view(at({ size, plan: { ...PLAN, approved: true } })).second]).toEqual([size, again]);
    }
    const sub = subtaskView(at({ subtasks: [] }), null, SUB_OPTS);
    expect([sub.primary?.kind, sub.second]).toEqual(["approve", again]);
    // The server refuses while no plan is ready, while the plan check waits, and after the approval.
    expect(view(at({ plan: null })).second).toBeUndefined();
    expect(view(at({ plan: { ...PLAN, check: { state: "pending" } as never } })).second).toBeUndefined();
    expect(view(building()).second).toBeUndefined();
  });

  test("spec.md section 6.1: a minimum of large hides Change size; a lower minimum shows it", () => {
    const t = task({
      state: "spec_draft",
      size: "large",
      plan: { ...PLAN, minimum: "large", rules: ["Set to large: the estimate is over 400 changed lines."] },
      estimate: { ...ESTIMATE, lines: 900 },
    });
    expect(shape(view(t)).more).toEqual(["Edit", "Stop"]);
    const medium = task({ state: "spec_draft", size: "medium", plan: { ...PLAN, minimum: "medium" }, estimate: ESTIMATE });
    expect(shape(view(medium)).more).toEqual(["Edit", "Change size", "Stop"]);
    // The plan screen has no size field with sub-tasks.
    const sub = task({ state: "spec_draft", size: "small", plan: PLAN, estimate: ESTIMATE, subtasks: [] });
    expect(shape(view(sub)).more).toEqual(["Edit", "Stop"]);
  });

  test("spec-pr-path.md section 4.8: an old plan approved for a spec PR waits in spec_draft and offers Approve the plan again", () => {
    for (const size of ["medium", "large"] as const) {
      const v = view(task({ state: "spec_draft", size, plan: { ...PLAN, approved: true }, estimate: ESTIMATE }));
      expect(v.primary).toEqual({ kind: "approve", label: "Approve the plan" });
      expect(v.status).toBe(`The plan is ready: ${size}, ${size === "medium" ? "1 code PR" : "1 part"}, about 80 changed lines.`);
      expect(v.status).not.toContain("cannot open");
      expect(v.needsYou).toBe(true);
    }
  });

  test("spec-pr-path.md section 4.8: the plan screen of that old plan has the form that Approve the plan sends", () => {
    const t = task({ state: "spec_draft", size: "large", plan: { ...PLAN, approved: true }, estimate: ESTIMATE });
    const none = () => {};
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(Content, {
          t,
          card: false,
          shown: false,
          runner: R,
          screen: view(t).screen,
          running: false,
          busy: false,
          limitOpen: false,
          limit: "",
          onLimit: none,
          onSend: none,
          onBase: async () => {},
          onRun: none,
          onPr: none,
          part: null,
          tracker: "Tracker",
          onMove: none,
          onHold: none,
          problem: { text: "Pick at least one test command.", field: "plan-cmd-add" },
          onProblem: none,
          onRunLog: none,
        }),
      ),
    );
    expect(html).toContain(`<form id="${PLAN_FORM}"`);
    // ux-audit-2026-12-22.md finding 8: the problem of the approval shows at its field too, one time.
    expect(html.split("Pick at least one test command.")).toHaveLength(2);
  });

  test("implementing, running: the step sentence names Claude and your change, with Hold", () => {
    const v = view(building({ steps: [step({ id: 9, kind: "tests", part: 7, item: "P1", state: "running", endedAt: null })] }));
    expect(shape(v)).toEqual({
      status: "Claude builds your change.",
      primary: null,
      more: ["Hold", "Stop"],
      screen: "build",
    });
  });

  test("implementing, checks: the app runs the checks, Stop only", () => {
    const v = view(building({ steps: [step({ id: 9, kind: "check", part: 7, item: "T1.1", state: "running", endedAt: null })] }));
    expect(shape(v)).toEqual({ status: "The app runs the checks of your change.", primary: null, more: ["Stop"], screen: "build" });
  });

  test("implementing, own review: a second Claude run reviews your change", () => {
    const v = view(building({ steps: [step({ id: 9, kind: "review", part: 7, state: "running", endedAt: null })] }));
    expect(v.status).toBe("A second Claude run reviews your change.");
  });

  test("implementing, ready: Your change is ready with its facts, Open the PR, Fix these too, and Start this part again", () => {
    const v = view(
      building({
        parts: [
          part({
            state: "self_reviewed",
            points: [{ id: 3, severity: "minor", path: "src/a.ts", line: 2, text: "Name the lock." }],
          }),
        ],
      }),
    );
    expect(shape(v)).toEqual({
      status: "Your change is ready: 80 lines.",
      primary: "Push and open the PR…",
      more: ["Show the diff", "Fix the point", "Start this part again"],
      screen: "ready",
    });
  });

  test("spec.md section 6.7: Run setup again stands before Stop for a part with a worktree, and never while a step runs", () => {
    // loop.ts setupAgainOf: a reason of the task refuses it, except a red setup of this part.
    const red = building({
      blocked: { kind: "red", cause: "setup", step: 4, text: "Needs you: the setup of part 1 failed." },
      steps: [step({ id: 4, kind: "check", part: 7, item: "setup", state: "failed" })],
      canSetup: true,
    });
    const at = (t: TaskDto) => withSetup(t, t.parts[0] ?? null, view(t)).more.map((a) => a.label);
    expect(at(red)).toEqual(["Let Claude find a fix", "See why", "Run setup again", "Commands of this task", "Stop"]);
    const checks = { ...red, blocked: { kind: "red" as const, cause: "checks" as const, step: 5, text: "Needs you: red." } };
    expect(at({ ...checks, steps: [step({ id: 5, kind: "check", part: 7, item: "checks", state: "failed" })] })).not.toContain(
      "Run setup again",
    );
    expect(at({ ...red, steps: [step({ id: 4, kind: "check", part: 8, item: "setup", state: "failed" })] })).not.toContain(
      "Run setup again",
    );
    const ready = building({ parts: [part({ state: "self_reviewed" })], canSetup: true });
    expect(at(ready)).toEqual(["Show the diff", "Start this part again", "Run setup again", "Commands of this task"]);
    expect(at({ ...ready, canSetup: false })).toEqual(["Show the diff", "Start this part again", "Commands of this task"]);
    expect(at({ ...ready, parts: [part({ state: "planned" })] })).not.toContain("Run setup again");
    const running = building({ steps: [step({ id: 9, kind: "tests", part: 7, state: "running", endedAt: null })], canSetup: true });
    expect(at(running)).toEqual(["Hold", "Stop"]);
  });

  test("CHECK_STOPS: a red check stop offers Run the checks again; a command that setup makes and that was not found adds Run setup again", () => {
    const tool = ".venv/Scripts/python.exe";
    const cmd = (argv0: string) => ({
      name: "test",
      argv: [argv0, "-m", "pytest"],
      exit: null,
      ms: 1,
      tail: "",
      notRun: `Not found: ${argv0}`,
    });
    const red = (argv0: string, owner = 7) =>
      building({
        blocked: { kind: "red", cause: "update", step: 5, text: "Needs you: the tests fail after the update from main." },
        steps: [
          step({ id: 5, kind: "check", part: owner, item: "U1", state: "failed", detail: stepDetail.parse({ commands: [cmd(argv0)] }) }),
        ],
        canSetup: true,
      });
    const shape2 = (t: TaskDto) => {
      const v = withSetup(t, t.parts[0] ?? null, view(t));
      return { primary: v.primary?.label, more: v.more.map((a) => a.label), detail: v.detail };
    };
    // The user's stop, also one from before this rule: the rows hold the failure.
    expect(shape2(red(tool))).toEqual({
      primary: "Continue",
      more: ["Run the checks again", "See why", "Run setup again", "Commands of this task", "Stop"],
      detail: `The check did not find ${tool}. If setup makes this file, click “Run setup again”.`,
    });
    expect(sendOf("rerun", null)).toEqual({ kind: "resume", option: "checks" });
    // A bare name, an absolute path, a skipped command, another part, and a repository with no setup command get no Run setup again.
    for (const t of [
      red("python"),
      red("C:/Python/python.exe"),
      red("/usr/bin/python3"),
      red(tool, 8),
      { ...red(tool), canSetup: false },
      {
        ...red(tool),
        steps: [
          step({
            id: 5,
            kind: "check",
            part: 7,
            item: "U1",
            state: "failed",
            detail: stepDetail.parse({ commands: [{ ...cmd(tool), skipped: true }] }),
          }),
        ],
      },
    ])
      expect(shape2(t)).toMatchObject({ more: ["Run the checks again", "See why", "Commands of this task", "Stop"], detail: null });
    // The check_env stop that Continue gives on the same row gets the button too.
    const env = { ...red(tool), blocked: { kind: "red" as const, cause: "check_env" as const, step: 5, text: "Needs you: x." } };
    expect(shape2(env)).toMatchObject({
      primary: "Run the checks again",
      more: ["Let Claude find a fix", "See why", "Run setup again", "Commands of this task", "Stop"],
    });
  });

  test("task-commands.md sections 3.4 and 3.5: a built part offers Run the checks again before Run setup again; the task offers its commands", () => {
    const at = (t: TaskDto) => withSetup(t, t.parts[0] ?? null, view(t)).more;
    const built = building({ parts: [part({ state: "self_reviewed" })], canSetup: true, canChecks: true });
    expect(at(built).map((a) => a.label)).toEqual([
      "Show the diff",
      "Start this part again",
      "Run the checks again",
      "Run setup again",
      "Commands of this task",
    ]);
    expect(at(built).find((a) => a.kind === "rerun")?.part).toBe(7);
    // The part action sends its part. The reason action sends none (TaskView.tsx run).
    expect(sendOf("rerun", 7)).toEqual({ kind: "resume", option: "checks", part: 7 });
    for (const state of ["pr_open", "changes_requested", "approved"] as const)
      expect(at({ ...built, state: "ready", parts: [part({ state, remotePr: 4 })] }).map((a) => a.kind)).toContain("rerun");
    // No check command, a part with no finished build, the spec part, an adopted part, a running step, or a waiting reason: no part action.
    for (const t of [
      { ...built, canChecks: false },
      { ...built, parts: [part({ state: "implementing" })] },
      { ...built, parts: [part({ state: "self_reviewed", kind: "spec" })] },
      { ...built, parts: [part({ state: "self_reviewed", adopted: true })] },
      { ...built, working: true },
    ])
      expect(at(t).filter((a) => a.kind === "rerun")).toEqual([]);
    // A red check reason keeps its own action, with no part, and gets no second one.
    const red = {
      ...built,
      blocked: { kind: "red" as const, cause: "checks" as const, step: 5, text: "Needs you: red." },
      steps: [step({ id: 5, kind: "check", part: 7, item: "checks", state: "failed" })],
    };
    expect(at(red).filter((a) => a.kind === "rerun")).toEqual([{ kind: "rerun", label: "Run the checks again" }]);
    // Commands of this task: only while the task builds or is ready and nothing runs.
    expect(at({ ...built, working: true }).map((a) => a.kind)).not.toContain("task-commands");
    expect(at({ ...built, state: "spec_draft" }).map((a) => a.kind)).not.toContain("task-commands");
  });

  test("implementing, ready while the loop works between steps: no Open the PR", () => {
    const v = view(building({ parts: [part({ state: "self_reviewed" })], working: true }));
    expect(v.primary).toBeNull();
    expect(v.status).toBe("The app prepares the next step.");
  });

  test("spec.md section 6.7: a red setup with a command at its time limit offers Change the time limit first", () => {
    const text = 'Needs you: the setup command "venv" of part 1 reached its time limit of 10 min.';
    const late = { name: "venv", argv: ["python"], exit: null, ms: 600_000, tail: "", timedOut: true, timeoutSec: 600 };
    const setupStep = (timedOut: boolean) =>
      step({
        id: 4,
        kind: "check",
        part: 7,
        item: "setup",
        state: "failed",
        detail: stepDetail.parse({ commands: [{ ...late, timedOut }] }),
      });
    const t = building({ blocked: { kind: "red", cause: "setup_time", step: 4, text }, steps: [setupStep(true)], canSetup: true });
    expect(shape(view(t))).toEqual({
      status: text,
      primary: "Change the time limit",
      more: ["See why", "Continue", "Let Claude find a fix", "Stop"],
      screen: "build",
    });
    expect(timedOutCommand(t)).toMatchObject({ name: "venv", timeoutSec: 600 });
    expect(withSetup(t, t.parts[0] ?? null, view(t)).more.map((a) => a.label)).toEqual([
      "See why",
      "Continue",
      "Let Claude find a fix",
      "Run setup again",
      "Commands of this task",
      "Stop",
    ]);
    // A failed setup without a time limit, and a check that is no setup, take Continue.
    expect(view({ ...t, steps: [setupStep(false)] }).primary?.label).toBe("Continue");
    expect(view({ ...t, steps: [{ ...setupStep(true), item: "T1.1" }] }).primary?.label).toBe("Continue");
  });

  test("spec.md section 6.7: a check at its time limit offers Change the time limit first, then Run the checks again", () => {
    const text =
      'Needs you: the check "build" of part 1 reached its time limit of 10 min. Change the time limit, then run the checks again.';
    const late = { id: "b", name: "build", argv: ["make"], exit: null, ms: 600_000, tail: "", timedOut: true, timeoutSec: 600 };
    const gate = (timedOut: boolean) =>
      step({
        id: 4,
        kind: "check",
        part: 7,
        item: "checks",
        state: "failed",
        detail: stepDetail.parse({ commands: [{ ...late, timedOut }] }),
      });
    const t = building({ blocked: { kind: "red", cause: "check_time", step: 4, text }, steps: [gate(true)] });
    expect(shape(view(t))).toEqual({
      status: text,
      primary: "Change the time limit",
      more: ["See why", "Run the checks again", "Let Claude find a fix", "Stop"],
      screen: "build",
    });
    expect(timedOutCommand(t)).toMatchObject({ name: "build", timeoutSec: 600 });
    // A red/checks reason keeps Continue, also with a timed-out command in its step.
    expect(view({ ...t, blocked: { kind: "red", cause: "checks", step: 4, text } }).primary?.label).toBe("Continue");
  });

  test("blocked red: the server sentence, Continue, then See why and Stop", () => {
    const text = "Needs you: the tests of part 1 stay red after 3 tries.";
    const v = view(building({ blocked: { kind: "red", step: 4, text } }));
    expect(shape(v)).toEqual({ status: text, primary: "Continue", more: ["See why", "Stop"], screen: "build" });
    expect(v.primary?.kind).toBe("resume");
  });

  test("spec.md section 6.21.4: blocked allow: the server sentence, Continue, and Stop; no Resume and no Tell box", () => {
    const text = "Needs you: Claude asks to allow a command.";
    const allowAsk = { step: 4, requests: [{ pattern: "make build", command: "make build", reason: "It builds." }], warning: false };
    const t = building({ blocked: { kind: "allow", step: 4, text }, allowAsk });
    expect(shape(view(t))).toEqual({ status: text, primary: "Continue", more: ["Stop"], screen: "build" });
    expect(view(t).primary?.kind).toBe("allow");
    expect(tellBox(t)).toBe("none");
    // Without the request the page cannot send a choice, so no primary button shows.
    expect(view({ ...t, allowAsk: null }).primary).toBeNull();
  });

  test("add-repo.md section 5.4: blocked repo: the server sentence, Add the repository, Go on without it, and Stop; no Tell box", () => {
    const text = "Needs you: Claude needs another repository: PROJ/lib.";
    const t = building({ blocked: { kind: "repo", step: 4, text }, repoAsk: { step: 4, repo: "PROJ/lib", why: "The parser is there." } });
    expect(shape(view(t))).toEqual({ status: text, primary: "Add the repository", more: ["Stop"], screen: "build" });
    expect([view(t).primary?.kind, view(t).needsYou]).toEqual(["add-repo", true]);
    // Beside the main button, so the refusal is one click.
    expect(view(t).second).toEqual({ kind: "refuse-repo", label: "Go on without it" });
    expect(tellBox(t)).toBe("none");
    expect(rowStatus(t)).toEqual({ text: "Needs you: Claude asks for another repository", needsYou: true });
    // Without the request the page cannot send a choice.
    expect(shape(view({ ...t, repoAsk: null }))).toMatchObject({ primary: null, more: ["Stop"] });
  });

  test("add-repo.md section 12.6: the request keeps its form in a ready task, also after a merge or a decline", () => {
    const text = "Needs you: Claude needs another repository: PROJ/lib.";
    const at = (state: "pr_open" | "merged" | "declined", prState: "OPEN" | "MERGED" | "DECLINED") =>
      building({
        ...{ state: "ready", parts: [part({ state, remotePr: 101, prState })] },
        ...{ blocked: { kind: "repo", step: 4, text }, repoAsk: { step: 4, repo: "PROJ/lib", why: "The parser is there." } },
      });
    const open = view(at("pr_open", "OPEN"));
    expect([open.status, open.primary?.kind, open.second?.kind, open.needsYou]).toEqual([text, "add-repo", "refuse-repo", true]);
    // The server refuses the add then (loop.ts repoAsk), and the refusal ends the request.
    for (const t of [at("merged", "MERGED"), at("declined", "DECLINED")]) {
      const v = view(t);
      expect([v.status, v.detail, v.primary, v.second, v.needsYou]).toEqual([
        text,
        "The PR of this part ended, so the part takes no new repository.",
        { kind: "refuse-repo", label: "Go on without it" },
        undefined,
        true,
      ]);
      expect(tellBox(t)).toBe("none");
    }
  });

  test("spec.md section 6.18.2: a question, a command request, and a plan change keep their form after a merge or a decline", () => {
    const ended = [
      part({ state: "merged", remotePr: 101, prState: "MERGED" }),
      part({ state: "declined", remotePr: 101, prState: "DECLINED" }),
    ];
    const allowAsk = { step: 4, requests: [], shellWarned: true } as unknown as TaskDto["allowAsk"];
    for (const p of ended) {
      const at = (kind: "question" | "allow" | "spec_change", o: Partial<TaskDto> = {}) =>
        view(building({ state: "ready", parts: [p], blocked: { kind, step: 4, text: "Needs you." }, ...o }));
      expect(at("question", { questions: [question({ id: 9, source: "loop", step: 4 })] }).primary?.kind).toBe("send-answers");
      expect(at("allow", { allowAsk }).primary?.kind).toBe("allow");
      expect(at("spec_change").primary?.kind).toBe("accept-change");
      // The app question with no open question row has no form, so the end of the PR comes first.
      expect(at("question").primary?.kind).toBe(p.state === "merged" ? undefined : "go-pr");
    }
  });

  test("spec.md section 6.18.2: the page names the folder of the changes that an ended part left, and only then", () => {
    const at = (p: Parameters<typeof part>[0], o: Partial<TaskDto> = {}, notes = [LEFT_CHANGES]) =>
      view(
        building({
          ...{ state: "ready", parts: [part({ remotePr: 101, ...p })] },
          ...{ steps: [step({ id: 4, kind: "instruct", state: "ok", part: part().id, detail: stepDetail.parse({ notes }) })] },
          ...o,
        }),
      ).detail;
    expect(at({ state: "merged", prState: "MERGED" })).toBe(LEFT_CHANGES);
    expect(at({ state: "declined", prState: "DECLINED" })).toBe(LEFT_CHANGES);
    expect(at({ state: "merged", prState: "MERGED" }, { state: "done" })).toBe(LEFT_CHANGES);
    expect(at({ state: "merged", prState: "MERGED" }, {}, [])).toBeNull();
    // A declined PR that opened again can take the next run.
    expect(at({ state: "pr_open", prState: "OPEN" })).toBeNull();
  });

  test("AC-B375: blocked blocker: Continue, then Go on without these fixes, See why, and Stop", () => {
    const v = view(building({ blocked: { kind: "blocker", step: 4, text: "Needs you: Claude's review of part 1 still finds 1 point." } }));
    expect(shape(v)).toMatchObject({ primary: "Continue", more: ["Go on without these fixes", "See why", "Stop"] });
    expect([v.primary?.kind, v.more[0]?.kind]).toEqual(["resume", "without"]);
  });

  test("AC-PRG305, blocked question with a question row: one Send answers, and Use the recommended answers in More", () => {
    const v = view(
      building({
        blocked: { kind: "question", step: 5, text: "Needs you: Claude asks: how to handle empty input?" },
        questions: [question({ id: 9, source: "loop", round: 2, step: 5 })],
      }),
    );
    expect(shape(v)).toEqual({
      status: "Needs you: Claude asks: how to handle empty input?",
      primary: "Send answers",
      more: ["Use the recommended answers", "Stop"],
      screen: "questions",
    });
  });

  test("blocked question without a question row (pause): Continue", () => {
    const v = view(building({ blocked: { kind: "question", step: null, text: "Building is paused after the step. Continue?" } }));
    expect(shape(v)).toMatchObject({ primary: "Continue", more: ["Stop"] });
  });

  test("check-fix.md: a question of the app that names a step, such as a fix step that changed no file, adds See why", () => {
    const text = "Needs you: the fix step of part 1 changed no file. See why.";
    const v = view(building({ blocked: { kind: "question", step: 7, text } }));
    expect(shape(v)).toEqual({ status: text, primary: "Continue", more: ["See why", "Stop"], screen: "build" });
  });

  test("ps5-plan.md section 4.6: a legacy size reason takes the plain Continue row", () => {
    const text = "Needs you: this PR would have 520 changed lines, over your 400 limit.";
    const v = view(building({ blocked: { kind: "size", step: 6, text } }));
    expect(shape(v)).toEqual({ status: text, primary: "Continue", more: ["See why", "Stop"], screen: "build" });
    // large-repos.md table 7.2: the old large task reason has no step.
    const large = view(building({ blocked: { kind: "size", step: null, text: "Needs you: x." } }));
    expect(shape(large)).toMatchObject({ primary: "Continue", more: ["Stop"] });
  });

  test("AC-PRG306, blocked spec_change: Accept the change, and Reject beside it", () => {
    const v = view(building({ blocked: { kind: "spec_change", step: 6, text: "Needs you: Claude proposes a change to the spec." } }));
    expect(shape(v)).toEqual({
      status: "Needs you: Claude proposes a change to the spec.",
      primary: "Accept the change",
      more: ["Stop"],
      screen: "change",
    });
  });

  test("blocked budget, a legacy kind: Continue and Stop", () => {
    const v = view(
      building({ blocked: { kind: "budget", step: null, text: "Needs you: part 1 used its 120 min. Continue with 60 more min?" } }),
    );
    expect(shape(v)).toMatchObject({ primary: "Continue", more: ["Stop"] });
  });

  test("blocked denied_path: the sentence with the paths, Continue, See why, and Stop", () => {
    const text = "Needs you: the step changed .claude/settings.json, which the app does not commit.";
    const v = view(building({ blocked: { kind: "denied_path", step: 6, text } }));
    expect(shape(v)).toEqual({ status: text, primary: "Continue", more: ["See why", "Stop"], screen: "build" });
  });

  test("blocked error: one sentence with the cause, Continue", () => {
    const v = view(
      building({ blocked: { kind: "error", step: null, text: "Needs you: set user.name and user.email in your git config." } }),
    );
    expect(shape(v)).toMatchObject({ primary: "Continue", more: ["Stop"] });
  });

  test("blocked slot: the wait, no primary, Stop", () => {
    const text = "Waiting for your review of PR 12 to finish.";
    const v = view(
      building({ blocked: { kind: "slot", step: 6, text }, steps: [step({ id: 6, kind: "tests", state: "waiting", endedAt: null })] }),
    );
    expect(shape(v)).toEqual({ status: text, primary: null, more: ["Stop"], screen: "build" });
    expect(v.needsYou).toBe(false);
  });

  test("stopped in the build: the work is kept, Continue, Start this part again while unpushed, and Close the task", () => {
    const v = view(
      building({
        state: "stopped",
        stoppedFrom: "implementing",
        blocked: { kind: "error", step: null, text: "The run was cancelled." },
        steps: [step({ id: 9, kind: "check", part: 7, item: "T1.1", state: "failed" })],
      }),
    );
    expect(shape(v)).toEqual({
      status: "Stopped. The work is kept.",
      primary: "Continue",
      more: ["Start this part again", "Finish the task"],
      screen: "build",
    });
    expect([v.primary?.kind, v.more[0]?.part, v.detail]).toEqual(["resume", 7, "The run was cancelled."]);
  });

  test("ready: waiting for the named reviewers, Go to the PR, Close the task", () => {
    const v = view(
      building({ state: "ready", parts: [part({ state: "pr_open", remotePr: 101, prState: "OPEN", waiting: ["Anna Lee"] })] }),
    );
    expect(shape(v)).toEqual({
      status: "Waiting for Anna Lee's review. Nothing to do.",
      primary: "Go to the PR",
      more: ["Finish the task"],
      screen: "pr",
    });
  });

  // docs/plans/ci-builds.md, Layer A: the build rows come after the "not pushed" row.
  test("ready with a build: failed needs you, running and passed wait; Go to the PR stays", () => {
    // jenkins-logs.md section 2: a failed build offers "Let Claude find the cause" first.
    const b = (state: BuildDto["state"], builds: BuildDto["builds"]): BuildDto => ({
      head: "a".repeat(40),
      state,
      counts: { successful: 1, inProgress: state === "running" ? 1 : 0, failed: state === "failed" ? 1 : 0, cancelled: 0, unknown: 0 },
      builds,
      readAt: NOW,
    });
    const at = (build: BuildDto | null) => view(building({ state: "ready", parts: [part({ ...PR_PART, build })] }));
    const failed = at(b("failed", [{ name: "unit tests", state: "FAILED", url: null }]));
    expect(shape(failed)).toEqual({
      status: "The build of your PR failed: unit tests.",
      primary: "Let Claude find the cause",
      more: ["Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect(failed.needsYou).toBe(true);
    expect(at(b("failed", null)).status).toBe("The build of your PR failed.");
    const running = at(b("running", []));
    expect(running.status).toBe("Waiting for Anna Lee's review. The build runs.");
    expect(running.needsYou).toBe(false);
    expect(at(b("passed", [])).status).toBe("Waiting for Anna Lee's review. The build passed.");
    expect(at(b("other", [])).status).toBe("Waiting for Anna Lee's review. Nothing to do.");
    // A part without a PR has no build row.
    const unopened = building({ state: "ready", parts: [part({ state: "pr_open", build: b("failed", []) })] });
    expect(prBuild(unopened)).toBeNull();
  });

  test("ready with a merged PR: Done, and the ends are in More only", () => {
    const v = view(building({ state: "ready", parts: [part({ state: "pr_open", remotePr: 101, prState: "MERGED" })] }));
    expect(shape(v)).toMatchObject({ status: "Done. The PR merged.", primary: null, more: ["Finish the task"] });
  });

  test("task-builder-v2.md section 11.1: ready with a merged PR and an open checklist step names the wait, with no primary", () => {
    const row = (state: "open" | "done" | "waived", id: number) => ({
      id,
      part: 1,
      kind: "merge" as const,
      owner: "user" as const,
      title: "Merge the lib PR",
      why: "",
      host: "",
      planTask: null,
      state,
      by: null,
      at: null,
    });
    const merged = [part({ state: "pr_open", remotePr: 101, prState: "MERGED" })];
    const v = view(building({ state: "ready", parts: merged, external: [row("open", 1), row("done", 2), row("open", 3)] }));
    expect(shape(v)).toEqual({
      status: "The PR merged. Finish your checklist: 2 steps are open.",
      primary: null,
      more: ["Finish the task"],
      screen: "end",
    });
    expect(v.needsYou).toBe(true);
    const one = view(building({ state: "ready", parts: merged, external: [row("open", 1), row("waived", 2)] }));
    expect(one.status).toBe("The PR merged. Finish your checklist: 1 step is open.");
    const none = view(building({ state: "ready", parts: merged, external: [row("done", 1), row("waived", 2)] }));
    expect(shape(none)).toMatchObject({ status: "Done. The PR merged.", primary: null });
  });

  test("AC-LG62: a merged task whose folder has changes that no commit holds needs the user, and Finish asks first", () => {
    const text = "PROJ/repo has changes in the folder /data/tasks/1/part-1/repo that no commit holds. Undo them, or finish the task.";
    const head = "a".repeat(40);
    const merged = part({ state: "merged", remotePr: 101, prState: "MERGED", head, pushed: head, hold: { kind: "uncommitted", text } });
    const at = (o: Partial<TaskDto> = {}) => building({ state: "ready", parts: [merged], ...o });
    const v = view(at());
    expect(shape(v)).toEqual({ status: `The PR merged. ${text}`, primary: "Check again", more: ["Finish the task"], screen: "end" });
    expect(v.needsYou).toBe(true);
    // The hold comes before the checklist, as in the list row.
    const steps = { id: 1, part: 1, kind: "merge" as const, owner: "user" as const, title: "Merge it", why: "", host: "", planTask: null };
    const both = view(at({ external: [{ ...steps, state: "open", by: null, at: null }] }));
    expect(shape(both)).toEqual(shape(v));
    expect(both.detail).toBe("Finish your checklist: 1 step is open.");
    const o = { runner: R, forge: "Bitbucket", live: false };
    expect(closeConfirm(at(), "finished", o)?.confirm).toBe("Finish the task");
    // A folder that the app cannot read needs nobody.
    const unread = view(at({ parts: [{ ...merged, hold: { kind: "unread", text: "Cannot read it." } }] }));
    expect([unread.primary, unread.needsYou]).toEqual([null, false]);
    expect(closeConfirm(at({ parts: [{ ...merged, hold: undefined }] }), "finished", o)).toBeNull();
  });

  test("a done task has no button when its PRs merged or when it closed before migration 063", () => {
    expect(shape(view(building({ state: "done" })))).toMatchObject({ status: "Done. The PR merged.", primary: null, more: [] });
    expect(shape(view(building({ state: "done", closedAt: NOW })))).toMatchObject({ primary: null, screen: "end" });
  });

  test("AC-B472, AC-PRG315: a task that the user ended before its merge says how, and it offers Reopen the task", () => {
    const words = [
      [null, "Closed"],
      ["finished", "Finished"],
      ["abandoned", "Abandoned"],
    ] as const;
    for (const closedFrom of ["ready", "stopped"] as const)
      for (const [closedAs, word] of words) {
        const t = building({ state: "done", closedAt: NOW, closedFrom, closedAs });
        expect(rowStatus(t)).toEqual({ text: word, needsYou: false });
        expect(shape(view(t))).toMatchObject({
          status: `${word}. The branches and PRs stay as they are.`,
          primary: "Reopen the task",
          more: [],
          screen: "end",
        });
      }
    expect(sendOf("reopen", null)).toEqual({ kind: "reopen" });
  });
});

describe("rules over every row (spec.md section 7.1)", () => {
  const all = (): TaskDto[] => [
    task(),
    task({ blocked: { kind: "question", step: 1, text: "x" }, questions: [question()] }),
    task({ state: "spec_draft", size: "small", plan: PLAN, estimate: ESTIMATE }),
    ...(["red", "blocker", "question", "budget", "size", "spec_change", "denied_path", "push", "slot", "error"] as const).map((kind) =>
      building({ blocked: { kind, step: null, text: `Needs you: ${kind}.` } }),
    ),
    building({ parts: [part({ state: "self_reviewed" })] }),
    building({ state: "stopped", stoppedFrom: "implementing" }),
    building({ state: "ready", parts: [part({ state: "pr_open", remotePr: 1 })] }),
    building({ state: "done" }),
    // spec.md section 6.18.5.
    ...Object.values(tellRows()),
    // ps5-plan.md sections 3, 4.2, and 4.3.
    building({ parts: [part({ blocked: HELD })] }),
    building({ state: "stopped", stoppedFrom: "implementing", parts: [part({ blocked: HELD })] }),
    building({ blocked: { kind: "usage", step: 4, text: "x", resumeAt: NOW + 30 * MIN, armed: false } }),
    building({ blocked: { kind: "usage", step: 4, text: "x", resumeAt: NOW + 30 * MIN, armed: true } }),
    building({ blocked: { kind: "usage", step: 4, text: "x" } }),
    ...(
      [
        ["red", "checks"],
        ["question", "no_change"],
        ["error", "run"],
        ["stuck", "stall"],
      ] as const
    ).map(([kind, cause]) => building({ blocked: { kind, cause, step: 4, text: `Needs you: ${kind}.` } })),
    // ps5-plan.md section 3: the rows in ready with Leave it, the push row, and a build stop.
    ...(["red", "blocker", "denied_path", "question", "update", "preflight", "error"] as const).map((kind) =>
      building({
        state: "ready",
        parts: [part({ ...PR_PART })],
        canUndoUpdate: kind === "red",
        blocked: { kind, step: 4, text: `Needs you: ${kind}.` },
      }),
    ),
    building({ state: "ready", parts: [part({ ...PR_PART, head: "d".repeat(40) })] }),
    building({ state: "stopped", stoppedFrom: "implementing", parts: [part({ id: 6, state: "self_reviewed" }), part({ ord: 2 })] }),
  ];

  test("AC-UX1: at most one primary action, and no primary action also in More", () => {
    for (const t of all()) {
      const v = view(t);
      expect(v.more.some((a) => a.kind === v.primary?.kind)).toBe(false);
    }
  });

  test("AC-UX3: every state has one status sentence that ends with a full stop or a question mark", () => {
    for (const t of all()) expect(view(t).status).toMatch(/^\S.*[.?]$/);
  });
});

// ---------- Tell Claude and Update from the base branch (spec.md section 6.18, WP-TU2) ----------

const REL = "release/2.1";
const PR_PART = { state: "pr_open" as const, pr: 5, remotePr: 101, prState: "OPEN", pushed: "a".repeat(40), waiting: ["Anna Lee"] };
const moved = (n = 5, o: Partial<TaskDto["bases"][number]> = {}) => [
  { taskRepo: 1, branch: REL, newCommits: n, conflicted: false, changed: false, ...o },
];
const instruct = (o: Partial<TaskStepDto> & { result?: "done" | "no_change" | "stopped" | "failed" | null; notes?: string[] }) =>
  step({
    id: 30,
    kind: "instruct",
    part: 7,
    item: "I1",
    // A send that ran has its run. A message that waits for its run has none (ps4-plan.md WP-7).
    run: 300,
    ...o,
    detail: stepDetail.parse({
      instruct: { text: "Rename the flag to useNewParser.", part: 7, blockedBefore: null, result: o.result ?? null },
      notes: o.notes ?? [],
      summary: "Echo: the flag is named well.",
    }),
  });
const updateStep = (o: Partial<TaskStepDto> = {}) =>
  step({
    id: 40,
    kind: "update",
    part: 7,
    item: "U1",
    state: "running",
    endedAt: null,
    detail: stepDetail.parse({
      update: { repos: [{ taskRepo: 1, base: REL, mode: "merge", newBaseHead: "c".repeat(40) }], preHeads: [] },
    }),
    ...o,
  });

// One task per row of the spec.md section 6.18.5 table, and the waits with the box.
function tellRows() {
  const ready = building({ parts: [part({ state: "self_reviewed" })], targetBranch: REL, canInstruct: true });
  const open = building({ state: "ready", parts: [part(PR_PART)], targetBranch: REL, canInstruct: true });
  return {
    ready,
    open,
    baseMoved: { ...ready, bases: moved() },
    conflicts: { ...open, bases: moved(0, { conflicted: true }) },
    openMoved: { ...open, bases: moved() },
    asks: { ...ready, bases: moved(), needsBase: { reason: "the new parser API is only on release/2.1" } },
    updating: { ...open, canInstruct: false, steps: [updateStep()] },
    resolving: {
      ...open,
      canInstruct: false,
      steps: [
        step({
          id: 41,
          kind: "resolve",
          part: 7,
          item: "U1",
          state: "running",
          endedAt: null,
          detail: stepDetail.parse({ resolve: { taskRepo: 1, paths: ["src/a.ts"] } }),
        }),
        updateStep(),
      ],
    },
    updateRed: {
      ...open,
      canUndoUpdate: true,
      blocked: { kind: "red" as const, step: 42, text: `Needs you: the tests fail after the update from ${REL}.` },
    },
    updateStopped: {
      ...open,
      blocked: {
        kind: "update" as const,
        step: 40,
        text: `The update from ${REL} stopped: conflict markers remain in src/a.ts. The branch is as it was.`,
      },
    },
    instructRunning: { ...open, canInstruct: false, steps: [instruct({ state: "running", endedAt: null })] },
    notPushed: { ...open, parts: [part({ ...PR_PART, head: "d".repeat(40) })] },
  };
}

describe("the rows of Update from the base branch and Tell Claude (spec.md section 6.18.5)", () => {
  const rows = tellRows();

  test("implementing, base moved (before the PR): the count, Update from <base>, and Open the PR as is in More", () => {
    expect(shape(view(rows.baseMoved))).toEqual({
      status: "release/2.1 has 5 new commits since the branch point.",
      primary: "Update from release/2.1",
      more: ["Push and open the PR as is…", "Show the diff", "Start this part again"],
      screen: "ready",
    });
  });

  test("waiting, PR conflicts: the forge reports conflicts, Update from <base>, Go to the PR in More", () => {
    expect(shape(view(rows.conflicts))).toEqual({
      status: "Bitbucket reports conflicts between your PR and release/2.1.",
      primary: "Update from release/2.1",
      more: ["Go to the PR", "Finish the task"],
      screen: "pr",
    });
  });

  test("waiting, base moved (PR open): the review wait first, Update from <base> in More", () => {
    expect(shape(view(rows.openMoved))).toEqual({
      status: "Waiting for Anna Lee's review. release/2.1 has 5 new commits.",
      primary: "Go to the PR",
      more: ["Update from release/2.1", "Finish the task"],
      screen: "pr",
    });
  });

  test("Claude asks for the base: the reason, Update from <base>, and the More items of the state before", () => {
    expect(shape(view(rows.asks))).toEqual({
      status: "Claude says the branch needs the newest release/2.1: the new parser API is only on release/2.1.",
      primary: "Update from release/2.1",
      more: ["Push and open the PR as is…", "Show the diff", "Start this part again"],
      screen: "ready",
    });
  });

  test("AC-B55: Claude asks, but the base did not move: the line under the status and no Update button", () => {
    const v = view({ ...rows.asks, bases: moved(0) });
    expect(v.detail).toBe("Claude asked for the newest release/2.1. The branch already has it.");
    expect(v.primary?.label).toBe("Push and open the PR…");
    expect([v.primary, ...v.more].some((a) => a?.kind === "update")).toBe(false);
  });

  test("updating: the mode of the update, then the files of a resolve step; Stop only", () => {
    expect(shape(view(rows.updating))).toEqual({
      status: "Updating your change from release/2.1: merging.",
      primary: null,
      more: ["Stop"],
      screen: "build",
    });
    expect(shape(view(rows.resolving))).toMatchObject({ status: "Claude resolves the conflicts in src/a.ts.", more: ["Stop"] });
    // Before the update step writes its repositories, the bases of the task name the label.
    const early = updateStep({ detail: stepDetail.parse({}) });
    expect(view({ ...rows.updating, bases: moved(), steps: [early] }).status).toBe("Updating your change from release/2.1.");
  });

  test("ps5-plan.md D8: update red: Continue, then Undo the update, See why, Stop, and Leave it in ready", () => {
    expect(shape(view(rows.updateRed))).toEqual({
      status: "Needs you: the tests fail after the update from release/2.1.",
      primary: "Continue",
      more: ["Undo the update", "See why", "Stop", "Leave it"],
      screen: "build",
    });
  });

  // part-session.md section 9.4 rule 9: "Leave it" replaces Dismiss. loop.ts leaveReason refuses only in implementing and for a reason
  // with its own form: a plan change, an allow request, and an open question.
  test("ps5-plan.md section 3: a reason in ready takes Continue, and Leave it stands last in More", () => {
    const of = (kind: NonNullable<TaskDto["blocked"]>["kind"], step: number | null, o: Partial<TaskDto> = {}) =>
      shape(view({ ...rows.open, blocked: { kind, step, text: `Needs you: ${kind}.` }, ...o }));
    expect(of("red", 42)).toMatchObject({ primary: "Continue", more: ["See why", "Stop", "Leave it"] });
    expect(of("blocker", 43)).toMatchObject({ primary: "Continue", more: ["Go on without these fixes", "See why", "Stop", "Leave it"] });
    expect(of("denied_path", null)).toMatchObject({ primary: "Continue", more: ["Stop", "Leave it"] });
    expect(of("size", 44)).toMatchObject({ primary: "Continue", more: ["See why", "Stop", "Leave it"] });
    expect(of("question", 45)).toMatchObject({ primary: "Continue", more: ["See why", "Stop", "Leave it"] });
    expect(of("preflight", null)).toMatchObject({ primary: "Try again", more: ["Stop", "Leave it"] });
    const asked = { questions: [question({ source: "loop", step: 45 })] };
    expect(of("question", 45, asked)).toMatchObject({ primary: "Send answers", more: ["Use the recommended answers", "Stop"] });
    expect(of("spec_change", 46).more).not.toContain("Leave it");
    const allowAsk = { step: 47, requests: [{ pattern: "make", command: "make", reason: "It builds." }], warning: false };
    expect(of("allow", 47, { allowAsk }).more).toEqual(["Stop"]);
    const leave = view({ ...rows.open, blocked: { kind: "red", step: 42, text: "Needs you: red." } }).more.at(-1);
    expect(leave).toEqual({ kind: "leave", label: "Leave it" });
    // The same reason during the build has no Leave it: the server takes it in ready only.
    expect(shape(view(building({ blocked: { kind: "denied_path", step: null, text: "Needs you: x." } })))).toMatchObject({
      primary: "Continue",
      more: ["Stop"],
    });
  });

  test("update stopped: the reason with 'The branch is as it was.', Try again, Go to the PR in More", () => {
    expect(shape(view(rows.updateStopped))).toEqual({
      status: "The update from release/2.1 stopped: conflict markers remain in src/a.ts. The branch is as it was.",
      primary: "Try again",
      more: ["Go to the PR", "Leave it"],
      screen: "pr",
    });
    // The server takes Leave it in ready only. Stop, then Continue, clears the reason while the task builds.
    expect(shape(view({ ...rows.updateStopped, state: "implementing" })).more).toEqual(["Go to the PR", "Stop"]);
  });

  test("instruct running: Claude works on your instructions, with the part when the task has more; Stop only", () => {
    expect(shape(view(rows.instructRunning))).toEqual({
      status: "Claude works on your instructions for your change.",
      primary: null,
      more: ["Stop"],
      screen: "build",
    });
    const two = { ...rows.instructRunning, parts: [part({ ...PR_PART, id: 6 }), part({ ...PR_PART, id: 7, ord: 2 })] };
    expect(view(two).status).toBe("Claude works on your instructions for part 2.");
    // The checks of a send also end by themselves: no Hold.
    const checks = step({ id: 31, kind: "check", part: 7, item: "I1", state: "running", endedAt: null });
    expect(view({ ...rows.ready, canInstruct: false, steps: [checks, instruct({})] }).more.map((a) => a.label)).toEqual(["Stop"]);
  });

  test("ps5-plan.md section 3: not pushed: Push to <branch> sends POST /parts/:part/push, and Show the diff stays in More", () => {
    const v = view(rows.notPushed);
    expect(shape(v)).toEqual({
      status: "Your change has new commits that are not on the server yet.",
      primary: "Push to feature/ABC-12-trim-spaces-in-user-names",
      more: ["Show the diff", "Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect([v.primary?.kind, v.needsYou, sendOf("push", 7)]).toEqual(["push", true, { kind: "push", part: 7 }]);
  });

  test("several repositories: one label for two bases, and one line per repository, deepest first", () => {
    const repos: TaskDto["repos"] = [
      {
        id: 1,
        role: "main",
        project: "PROJ",
        repo: "app",
        path: null,
        depth: 0,
        access: "edit",
        reason: null,
        baseBranch: REL,
        proposal: null,
        proposalReason: null,
      },
      {
        id: 2,
        role: "submodule",
        project: "PROJ",
        repo: "lib",
        path: "lib",
        depth: 1,
        access: "edit",
        reason: null,
        baseBranch: "develop",
        proposal: null,
        proposalReason: null,
      },
    ];
    const bases = [...moved(5), { taskRepo: 2, branch: "develop", newCommits: 1, conflicted: false, changed: false }];
    const v = view({ ...rows.baseMoved, repos, bases });
    expect(v.primary?.label).toBe("Update from 2 base branches");
    expect(v.status).toBe("The base branches have new commits since the branch point.");
    expect(v.lines).toEqual(["PROJ/lib from develop · 1 new commit", "PROJ/app from release/2.1 · 5 new commits"]);
    // The same base in both repositories names it once.
    const same = view({ ...rows.baseMoved, repos, bases: bases.map((b) => ({ ...b, branch: REL })) });
    expect(same.primary?.label).toBe("Update from release/2.1");
    expect(same.status).toBe("release/2.1 has new commits in 2 repositories since the branch point.");
  });

  test("AC-B344: a reason after the PR opened takes Continue, because the server takes it in ready too; Leave it is the way back", () => {
    const red = view({ ...rows.open, blocked: { kind: "red", step: 4, text: "Needs you: the tests of part 1 stay red after 3 tries." } });
    expect(shape(red)).toMatchObject({ primary: "Continue", more: ["See why", "Stop", "Leave it"] });
    const denied = view({ ...rows.open, blocked: { kind: "denied_path", step: 4, text: "Needs you: the step changed .env." } });
    expect(shape(denied)).toMatchObject({ primary: "Continue", more: ["See why", "Stop", "Leave it"] });
    expect(denied.needsYou).toBe(true);
  });

  test("AC-B56: a stopped send gives its text back, and the status line says so; a later send replaces it", () => {
    const note = "Stopped. Your instructions changed nothing. The text is back in the box.";
    const stopped = { ...rows.ready, steps: [instruct({ state: "cancelled", result: "stopped", notes: [note] })] };
    expect(stoppedSend(stopped)).toEqual({ id: 30, text: "Rename the flag to useNewParser." });
    expect(view(stopped).detail).toBe(note);
    expect(view(stopped).primary?.label).toBe("Push and open the PR…");
    const later = { ...stopped, steps: [instruct({ id: 32, item: "I2", result: "done" }), ...stopped.steps] };
    expect(stoppedSend(later)).toBeNull();
    expect(view(later).detail).toBeNull();
  });
});

describe("AC-B52: the Tell Claude box shows in the states of spec.md section 6.18.1 and in no other state", () => {
  const rows = tellRows();
  const blockedAs = (kind: NonNullable<TaskDto["blocked"]>["kind"], o: Partial<TaskDto> = {}) =>
    building({
      parts: [part({ state: "self_reviewed" })],
      canInstruct: true,
      blocked: { kind, step: 4, text: `Needs you: ${kind}.` },
      ...o,
    });

  test("the waits after the build started and the reasons red, size, blocker, denied_path, and update: the box can send", () => {
    const withBox: Record<string, TaskDto> = {
      "implementing, ready": rows.ready,
      "implementing, waiting (an earlier part in review)": building({ parts: [part(PR_PART)], canInstruct: true }),
      "implementing, lower merged": building({
        parts: [part({ id: 6, state: "merged" }), part({ ...PR_PART, id: 7, ord: 2 })],
        canInstruct: true,
      }),
      "implementing, base moved": rows.baseMoved,
      "implementing, not pushed": rows.notPushed,
      ready: rows.open,
      "waiting, PR conflicts": rows.conflicts,
      "Claude asks for the base": rows.asks,
      "update red": rows.updateRed,
      "update stopped": rows.updateStopped,
      "blocked red": blockedAs("red"),
      "blocked size": blockedAs("size"),
      "blocked blocker": blockedAs("blocker"),
      "blocked denied_path": blockedAs("denied_path"),
      // A reason of the build itself: the part has a worktree, but is not built yet.
      "blocked red in the build": blockedAs("red", { parts: [part()] }),
    };
    for (const [name, t] of Object.entries(withBox)) expect([name, tellBox(t)]).toEqual([name, "open"]);
    // AC-WAR44: the reason of a PR click names its part. The same reason at a start names none, and it stops every part.
    const click = { kind: "preflight" as const, step: null, text: "Needs you: x.", base: { taskRepo: 2, branch: "main" } };
    const at = (part?: number) => ({ ...rows.ready, canChecks: true, canSetup: true, blocked: { ...click, ...(part && { part }) } });
    const more = (t: TaskDto) => withSetup(t, t.parts[0] ?? null, view(t)).more.map((a) => a.label);
    expect([tellBox(at(7)), tellBox(at())]).toEqual(["open", "none"]);
    expect(more(at(7))).toEqual(expect.arrayContaining(["Run the checks again", "Run setup again"]));
    expect(more(at())).not.toEqual(expect.arrayContaining(["Run the checks again"]));
    expect(more(at())).not.toEqual(expect.arrayContaining(["Run setup again"]));
  });

  test("while a send, an update, or a check of them runs, the box stays and waits", () => {
    for (const t of [rows.instructRunning, rows.updating, rows.resolving]) expect(tellBox(t)).toBe("busy");
    // A send from a reason of the build: the part is not built, and the send runs.
    const fromBuild = building({ parts: [part()], steps: [instruct({ state: "running", endedAt: null })] });
    expect(tellBox(fromBuild)).toBe("busy");
    // ps5-plan.md section 4.10: the first build has the box too. The checks keep it busy.
    const checks = building({ steps: [step({ id: 9, kind: "check", part: 7, item: "T1.1", state: "running", endedAt: null })] });
    expect(tellBox(checks)).toBe("busy");
  });

  test("no box before a worktree exists, for the other reasons, in a stopped, failed, or done task, and in the first build", () => {
    const without: Record<string, TaskDto> = {
      interview: task({ canInstruct: false }),
      spec_draft: task({ state: "spec_draft", plan: PLAN }),
      "blocked question": blockedAs("question"),
      "blocked spec_change": blockedAs("spec_change"),
      "blocked budget": blockedAs("budget"),
      "blocked slot": blockedAs("slot"),
      "blocked preflight": blockedAs("preflight"),
      "blocked push": blockedAs("push"),
      "blocked error": blockedAs("error"),
      stopped: building({ state: "stopped", stoppedFrom: "implementing", parts: [part({ state: "self_reviewed" })] }),
      done: building({ state: "done", parts: [part({ ...PR_PART, state: "merged" })] }),
      "ready, every PR merged": building({ state: "ready", parts: [part({ ...PR_PART, state: "merged", prState: "MERGED" })] }),
      "implementing, no part yet": building({ parts: [] }),
      // A held part goes on by Continue only, and the server refuses a send there.
      "implementing, on hold": building({ parts: [part({ blocked: HELD })], canInstruct: true }),
    };
    for (const [name, t] of Object.entries(without)) expect([name, tellBox(t)]).toEqual([name, "none"]);
  });
});

describe("AC-B57: the 'Your instructions' group of the Log tab (spec.md section 6.18.1, Step history)", () => {
  const commit = step({
    id: 33,
    kind: "commit",
    part: 7,
    item: "I1",
    detail: stepDetail.parse({ diffStat: { files: 3, added: 9, removed: 2, lines: 11 } }),
  });
  const steps = [
    step({ id: 35, kind: "push", part: 7, item: null }),
    step({ id: 34, kind: "review", part: 7, item: "review" }),
    commit,
    step({ id: 32, kind: "fix", part: 7, item: "I1" }),
    step({ id: 31, kind: "check", part: 7, item: "I1" }),
    instruct({ result: "done" }),
    step({ id: 29, kind: "review", part: 7, item: "review" }),
    step({ id: 28, kind: "implement", part: 7, item: "T1" }),
  ];
  const group = (rows: ReturnType<typeof logRows>) => rows.find((r): r is SendGroup => "send" in r) as SendGroup;

  test("the send holds its checks, fixes, commit, and own review; the steps before and after it stay rows", () => {
    const rows = logRows(steps);
    expect(rows.map((r) => ("send" in r ? `group ${r.send.id}` : `step ${r.step.id}`))).toEqual([
      "step 35",
      "group 30",
      "step 29",
      "step 28",
    ]);
    expect(group(rows).steps.map((s) => s.id)).toEqual([34, 33, 32, 31]);
  });

  test("the result line of each end of a send", () => {
    expect(sendResult(group(logRows(steps)), R)).toBe("Done: 3 files changed. Checks green. Checked by Claude.");
    const one = (o: Parameters<typeof instruct>[0]) => ({ send: instruct(o), steps: [] });
    expect(sendResult(one({ result: "no_change" }), R)).toBe("Claude changed no file: Echo: the flag is named well.");
    expect(sendResult(one({ result: "stopped" }), R)).toBe("Stopped");
    expect(sendResult(one({ result: "failed", notes: ["Failed: the usage limit is reached."] }), R)).toBe(
      "Failed: the usage limit is reached.",
    );
    expect(sendResult(one({ state: "running", endedAt: null }), R)).toBe("Running");
  });
});

test("the page names each patch until the part gets new work, also after a push and a pointer move (spec.md section 6.18.4, Copy)", () => {
  const cmd = 'The app moved the uncommitted files into a patch, and git -C "r" apply "p" brings them back.';
  const at = (id: number, kind: TaskStepDto["kind"], aside: string[] = [], item: string | null = null) =>
    step({ id, kind, part: 7, item, detail: stepDetail.parse({ aside }) });
  const steps = [at(39, "push"), at(38, "commit", ["Of the pointer move."], "pointer"), at(37, "update", [cmd]), at(36, "check")];
  const of = (rows: TaskStepDto[]) =>
    shownView(building({ state: "ready", parts: [part({ state: "self_reviewed" })], steps: rows }), 7, SUB_OPTS).view.detail ?? "";
  const help =
    "If git refuses a patch, add --3way after apply, and solve each conflict that git marks. Then run git restore --staged . in that folder.";
  expect(of([...steps, at(35, "commit", ["Of the last work."]), at(34, "update", ["Old."])])).toEndWith(
    `Of the pointer move. ${cmd} Of the last work. ${help}`,
  );
  expect(of([at(40, "commit"), ...steps])).not.toContain("patch");
});

test("AC-PRG281: a note about one side of a conflict stays after a fix step and a request, until the next good push", () => {
  const gone =
    "a.md is gone: main deleted it, and this task had changed it. Check that no change of this task is missing. Claude: Its patch brings them back.";
  const text = "In b.md, the result has the version of main. Check that no change of this task is missing.";
  const at = (id: number, kind: TaskStepDto["kind"], o: { aside?: string[]; item?: string; state?: "ok" | "failed" } = {}) =>
    step({ id, kind, part: 7, item: o.item ?? null, state: o.state ?? "ok", detail: stepDetail.parse({ aside: o.aside ?? [] }) });
  const of = (rows: TaskStepDto[]) =>
    shownView(building({ state: "ready", parts: [part({ state: "self_reviewed" })], steps: rows }), 7, SUB_OPTS).view.detail ?? "";
  const update = at(30, "update", { aside: ["Patch note.", gone, text] });
  // The reason of Claude is no patch, so the help for a patch does not show.
  expect(of([update])).toEndWith(`${gone} ${text} Patch note.`);
  const later = [at(34, "push", { state: "failed" }), at(33, "commit"), at(32, "instruct"), at(31, "fix"), update];
  expect(of(later)).toEndWith(`${gone} ${text}`);
  expect(of(later)).not.toContain("Patch note.");
  for (const end of [at(35, "push"), at(35, "implement"), at(35, "commit", { item: "restart" })])
    expect(of([end, ...later])).not.toContain("a.md");
});

describe("the plan check rows (spec.md section 6.22.9)", () => {
  type Check = NonNullable<NonNullable<TaskDto["plan"]>["check"]>;
  const p = (id: string, severity: "blocker" | "major" | "minor" | "info", part: number | null = null) => ({
    id,
    severity,
    part,
    path: "src/a.ts",
    line: 3,
    text: `Text ${id}.`,
    fix: `Fix ${id}.`,
  });
  const check = (o: Partial<Check>): Check => ({ state: "clean", summary: "", problems: [], sent: [], repairs: [], text: "", ...o });
  const draft = (c: Check | null, o: Partial<TaskDto> = {}) =>
    task({ state: "spec_draft", size: "small", plan: { ...PLAN, check: c }, estimate: ESTIMATE, ...o });

  test("the check waits or runs: the status names it, there is no primary, and More has Stop", () => {
    expect(shape(view(draft(check({ state: "pending" }))))).toEqual({
      status: "Claude is checking the plan against the code.",
      primary: null,
      more: ["Stop"],
      screen: "plan",
    });
    const run = draft(check({ state: "pending" }), {
      steps: [step({ id: 4, kind: "spec", item: "check", state: "running", endedAt: null })],
    });
    expect(shape(view(run)).status).toBe("Claude is checking the plan against the code.");
  });

  test("the repair waits or runs: the status counts the sent problems, with no primary", () => {
    const v = view(draft(check({ state: "repairing", sent: [p("a1", "major"), p("p1", "major"), p("p2", "minor")] })));
    expect(shape(v)).toEqual({
      status: "Claude is writing the plan again to fix 3 problems of the check.",
      primary: null,
      more: ["Stop"],
      screen: "plan",
    });
  });

  test("stopped during the check: Stopped at: checking the plan, and Continue", () => {
    const t = task({
      state: "stopped",
      stoppedFrom: "spec_draft",
      plan: { ...PLAN, check: check({ state: "stopped" }) },
      steps: [step({ id: 4, kind: "spec", item: "check", state: "cancelled" })],
    });
    expect(stoppedAt(t)).toBe("Stopped at: checking the plan.");
    expect(shape(view(t)).primary).toBe("Continue");
    const repair = { ...t, steps: [step({ id: 5, kind: "spec", item: "repair", state: "cancelled" })] };
    expect(stoppedAt(repair)).toBe("Stopped at: writing the plan again.");
  });

  test("after the check the plan waits for the approval again", () => {
    expect(shape(view(draft(check({ state: "shown", problems: [p("p1", "minor")] })))).primary).toBe("Approve the plan");
  });

  test("the plan screen line of each end state, and the other app checks", () => {
    expect(checkLine(draft(null), R)).toBeNull();
    expect(checkLine(draft(check({ state: "pending" })), R)).toBeNull();
    expect(checkLine(draft(check({})), R)).toBe("Claude checked the plan against the code and found no problem.");
    const shown = draft(check({ state: "shown", problems: [p("p1", "major"), p("p2", "minor"), p("p3", "minor")] }));
    expect(checkLine(shown, R)).toBe("The plan check found 3 problems: 1 major, 2 minor. The Plan tab lists them.");
    expect(checkLine(shown, R, false)).toBe("The plan check found 3 problems: 1 major, 2 minor.");
    const lost = draft(check({ state: "shown", problems: [p("p1", "major")], text: "Claude could not write the plan again: no result" }));
    expect(checkLine(lost, R)).toBe(
      "The plan check found 1 problem: 1 major. The Plan tab lists it. Claude could not write the plan again: no result. You can still approve the plan.",
    );
    expect(checkLine(draft(check({ state: "repaired", sent: [p("p1", "major"), p("a1", "major")] })), R)).toBe(
      "Claude wrote the plan again to fix 2 problems of the check. The Plan tab shows the result.",
    );
    expect(checkLine(draft(check({ state: "failed", text: "The run failed." })), R)).toBe(
      "The plan check failed: The run failed. You can still approve the plan.",
    );
    expect(checkLine(draft(check({ state: "stopped" })), R)).toBe("You stopped the plan check. You can still approve the plan.");
    const checks = [p("a1", "major"), p("a2", "major"), p("a3", "minor"), p("a4", "info")];
    expect(otherChecksLine(draft(null, { plan: { ...PLAN, checks, missing: 1 } }))).toBe(
      "The app found 2 other problems in the plan. The Plan tab lists them.",
    );
    expect(otherChecksLine(draft(null, { plan: { ...PLAN, checks: [p("a1", "major")], missing: 1 } }))).toBeNull();
  });

  test("a problem shows its part label: the sub-task key in sub-task mode; the repair answer of each sent problem", () => {
    expect(problemPart(draft(null), 2)).toBe("Part 2");
    expect(problemPart(draft(null), null)).toBeNull();
    const sub = draft(null, {
      subtasks: [],
      plan: {
        ...PLAN,
        starts: [{ n: 2, keys: ["ABC-13"], start: "stack", after: null, reason: "", skip: false, title: "T", lines: null }],
      },
    });
    expect(problemPart(sub, 2)).toBe("ABC-13");
    expect(problemPart(sub, 3)).toBe("Part 3");
    const done = draft(
      check({
        state: "repaired",
        repairs: [
          { id: "p1", fixed: true, note: "Moved." },
          { id: "p2", fixed: false, note: "" },
        ],
      }),
    );
    expect(repairAnswer(done, "p1", R)).toBe("Claude: fixed. Moved.");
    expect(repairAnswer(done, "p2", R)).toBe("Claude: not changed.");
    expect(repairAnswer(done, "p3", R)).toBe("Claude gave no answer for this problem.");
  });
});

describe("plain-word helpers", () => {
  test("elapsed says the time so far, never a time left", () => {
    expect(elapsed(20_000)).toBe("Started less than a minute ago.");
    expect(elapsed(MIN)).toBe("Running for 1 minute.");
    expect(elapsed(9 * MIN)).toBe("Running for 9 minutes.");
  });

  test("stoppedAt names the part only when the task has more parts", () => {
    const two = building({
      parts: [part(), part({ id: 8, ord: 2, title: "Second" })],
      steps: [step({ id: 3, kind: "implement", part: 8, item: "T2.3", state: "failed" })],
    });
    expect(stoppedAt(two)).toBe("Stopped at: part 2, task T2.3, writing the code.");
    expect(stoppedAt(task())).toBe("Stopped.");
  });

  test("planSentence counts PRs by size", () => {
    expect(planSentence(task({ size: "medium", estimate: { ...ESTIMATE, lines: 300 } }))).toBe(
      "The plan is ready: medium, 1 code PR, about 300 changed lines.",
    );
    expect(planSentence(task({ size: "large", estimate: { ...ESTIMATE, parts: 4, lines: 1300 } }))).toBe(
      "The plan is ready: large, 4 parts, about 1,300 changed lines.",
    );
  });
});

describe("the Log tab state of a step (spec.md section 6.7, AC-B10)", () => {
  const look = (o: Partial<TaskStepDto>) => STEP_TEXT[stepLook(step({ id: 4, kind: "check", item: "P1", ...o }))];

  test("the red checks of the tests step read as expected", () => {
    expect(look({ state: "failed", detail: stepDetail.parse({ expectRed: true }) })).toBe("Red as expected");
  });

  test("a red check that no step expects stays a failure, and an old row without the flag too", () => {
    expect(look({ state: "failed", item: "T1.1", detail: stepDetail.parse({ expectRed: false }) })).toBe("Failed");
    expect(look({ state: "failed", detail: stepDetail.parse({}) })).toBe("Failed");
    expect(look({ state: "ok", detail: stepDetail.parse({ expectRed: true }) })).toBe("Done");
    expect(look({ state: "cancelled", detail: stepDetail.parse({ expectRed: true }) })).toBe("Cancelled");
  });

  test("the red checks on the part base read as red before this task; green ones are done", () => {
    expect(look({ state: "failed", item: "base", detail: stepDetail.parse({ baseline: true }) })).toBe("Red before this task");
    expect(look({ state: "ok", item: "base", detail: stepDetail.parse({ baseline: true }) })).toBe("Done");
    expect(stepLook(step({ id: 4, kind: "check", item: "base", state: "failed", detail: stepDetail.parse({ baseline: true }) }))).toBe(
      "before",
    );
  });
});

describe("the branch line of the plan (spec.md section 6.8)", () => {
  test("a small task names its branch; a larger one names the start of its branches", () => {
    expect(plannedBranch("feature/", task(), "small")).toBe("feature/ABC-12-trim-spaces-in-user-names");
    expect(plannedBranch("", task(), "small")).toBe("ABC-12-trim-spaces-in-user-names");
    expect(plannedBranch("task/", task({ title: "Додати прапор" }), "small")).toBe("task/ABC-12-task");
    expect(plannedBranch("feature/", task(), "medium")).toBe("feature/ABC-12-trim-spaces-in-user-names");
    expect(plannedBranch("feature/", task(), "large")).toBe("feature/ABC-12-");
  });

  test("the prefix rule of the task settings route, with its sentence", () => {
    for (const ok of ["feature/", "task/", "users/ada/", "fix-"]) expect(prefixProblem(ok)).toBeNull();
    // spec.md section 6.16.1: a prefix has 1 to 40 characters.
    for (const bad of ["", "x".repeat(41), "bad..", "a b", "/task/", "-x", "x~", "a/.b", "a.lock/"])
      expect(prefixProblem(bad)).toBe("Invalid branch prefix.");
  });
});

describe("the branch picks of the plan screen (spec.md sections 6.16.1 to 6.16.4, AC-B25, AC-B27)", () => {
  const LIST = ["feature/", "bugfix/", "hotfix/"];
  const check = (o: Partial<BranchCheckDto> = {}): BranchCheckDto => ({
    name: "task/ABC-12-trim-spaces-in-user-names",
    exists: [{ taskRepo: null, project: "PROJ", repo: "repo", head: "c".repeat(40) }],
    openPr: null,
    nextFree: "task/ABC-12-trim-spaces-in-user-names-2",
    blockedBy: null,
    blockedRepo: null,
    ...o,
  });

  test("the first chip starts selected; a stored prefix comes back, under Other when the list lost it", () => {
    expect(firstPick(undefined, LIST)).toEqual({ chip: "feature/", other: "", existing: "continue" });
    expect(firstPick("bugfix/", LIST)).toEqual({ chip: "bugfix/", other: "", existing: "continue" });
    expect(firstPick("task/", LIST)).toEqual({ chip: null, other: "task/", existing: "continue" });
    expect(pickedPrefix({ chip: "hotfix/", other: "task/", existing: "continue" })).toBe("hotfix/");
    expect(pickedPrefix({ chip: null, other: "task/", existing: "continue" })).toBe("task/");
  });

  test("the approval sends the picked prefix, and the existing-branch choice only for a found name of that prefix", () => {
    const other = { chip: null, other: "task/", existing: "new" } as const;
    expect(branchApproval(other, { checked: "task/", data: check() })).toEqual({ prefix: "task/", existing: "new" });
    expect(branchApproval({ ...other, existing: "continue" }, { checked: "task/", data: check() })).toEqual({
      prefix: "task/",
      existing: "continue",
    });
    // A free name, a check of an earlier prefix, and a check without an answer send no choice.
    expect(branchApproval(other, { checked: "task/", data: check({ exists: [] }) })).toEqual({ prefix: "task/" });
    expect(branchApproval(other, { checked: "feature/", data: check() })).toEqual({ prefix: "task/" });
    expect(branchApproval(other, { checked: "task/", data: undefined })).toEqual({ prefix: "task/" });
    expect(branchApproval({ chip: "feature/", other: "bad..", existing: "continue" }, { checked: null, data: undefined })).toEqual({
      prefix: "feature/",
    });
  });

  test("a server branch whose path blocks the planned name holds the approval back, for the checked prefix only", () => {
    const pick = { chip: "feature/", other: "", existing: "continue" } as const;
    const data = check({ name: "feature/ABC-12-trim", exists: [], blockedBy: "feature" });
    expect(branchApproval(pick, { checked: "feature/", data })).toEqual({
      problem: "The server has the branch feature, so git cannot create feature/ABC-12-trim. Pick another branch type.",
    });
    expect(branchApproval({ ...pick, chip: "task/" }, { checked: "feature/", data })).toEqual({ prefix: "task/" });
    // add-repo.md WAR-0: the sentence names another repository than the main one, also when the user continues a branch.
    const found = check({ blockedBy: "task", blockedRepo: "PROJ/lib" });
    expect(branchApproval({ ...pick, chip: "task/" }, { checked: "task/", data: found })).toEqual({
      problem: "PROJ/lib has the branch task, so git cannot create task/ABC-12-trim-spaces-in-user-names. Pick another branch type.",
    });
  });

  test("AC-PRG301: a branch below the planned name blocks Continue, and not a new branch with a suffix", () => {
    const pick = { chip: "task/", other: "", existing: "continue" } as const;
    const name = "task/ABC-12-trim-spaces-in-user-names";
    const below = { checked: "task/", data: check({ blockedBy: `${name}/old`, blockedRepo: "PROJ/lib" }) };
    expect(branchApproval(pick, below)).toEqual({
      problem: `PROJ/lib has the branch ${name}/old, so git cannot create ${name}. Pick "Start a new branch" or another branch type.`,
    });
    expect(branchApproval({ ...pick, existing: "new" }, below)).toEqual({ prefix: "task/", existing: "new" });
    // The page offers no new branch for a name that no repository has. A branch above the name blocks each suffix.
    const free = { checked: "task/", data: check({ exists: [], blockedBy: `${name}/old`, blockedRepo: "PROJ/lib" }) };
    expect(branchApproval({ ...pick, existing: "new" }, free)).toEqual({
      problem: `PROJ/lib has the branch ${name}/old, so git cannot create ${name}. Pick another branch type.`,
    });
    expect(branchApproval({ ...pick, existing: "new" }, { checked: "task/", data: check({ blockedBy: "task" }) })).toEqual({
      problem: `The server has the branch task, so git cannot create ${name}. Pick another branch type.`,
    });
    // A branch rule still holds a new branch back.
    const ruled = { checked: "task/", data: check({ blockedBy: `${name}/old`, ruled: "PROJ/lib" }) };
    expect(branchApproval({ ...pick, existing: "new" }, ruled)).toEqual({
      problem: `A branch rule in PROJ/lib forbids pushes to ${name}. Pick another branch type.`,
    });
  });

  test("a branch rule of a repository holds the approval back with its sentence", () => {
    const pick = { chip: null, other: "task/", existing: "continue" } as const;
    expect(branchApproval(pick, { checked: "task/", data: check({ ruled: "PROJ/lib" }) })).toEqual({
      problem: "A branch rule in PROJ/lib forbids pushes to task/ABC-12-trim-spaces-in-user-names. Pick another branch type.",
    });
  });

  test("the line before a push names the repositories with changes that are not committed", () => {
    expect(uncommittedText([])).toBeNull();
    expect(uncommittedText(["PROJ/lib"], ["close"])).toBe("PROJ/lib has changes that are not committed. They stay on this computer.");
    expect(uncommittedText(["PROJ/lib"])).toBe("PROJ/lib has changes that are not committed. They stay out of the PR.");
    expect(uncommittedText(["PROJ/lib"], ["update"])).toBe(
      "PROJ/lib has changes that are not committed. The update moves these files into a patch.",
    );
    expect(uncommittedText(["PROJ/lib"], ["push", "update"])).toBe(
      "PROJ/lib has changes that are not committed. They stay out of the PR. The update moves these files into a patch.",
    );
    expect(uncommittedText(["PROJ/lib", "PROJ/app"])).toBe(
      "PROJ/lib and PROJ/app have changes that are not committed. They stay out of the PR.",
    );
  });

  test("the found name says which repositories have it, unless only the main one does", () => {
    const at = (taskRepo: number | null, repo: string) => ({ taskRepo, project: "PROJ", repo, head: "c".repeat(40) });
    expect(existsIn([at(null, "app")])).toBe("on the server");
    expect(existsIn([at(2, "lib")])).toBe("in PROJ/lib");
    expect(existsIn([at(null, "app"), at(2, "lib")])).toBe("in PROJ/app and PROJ/lib");
  });

  test("an invalid Other prefix holds the approval back with the prefix sentence", () => {
    for (const other of ["", "bad..", "x".repeat(41)])
      expect(branchApproval({ chip: null, other, existing: "continue" }, { checked: null, data: undefined })).toEqual({
        problem: "Invalid branch prefix.",
      });
  });

  test("the line under the branch list: more branches, no match, and an empty repository", () => {
    const b = (name: string, isDefault = false) => ({ name, isDefault });
    expect(branchNote({ branches: [b("develop", true), b("main")], more: false }, "")).toBeNull();
    expect(branchNote({ branches: [b("develop", true)], more: true }, "")).toBe("Type to see more branches.");
    expect(branchNote({ branches: [], more: false }, "zzz")).toBe("No branch matches “zzz”.");
    expect(branchNote({ branches: [], more: false }, "")).toBe("The repository has no branches.");
  });

  test("a failed branch read names the repository once", () => {
    expect(branchesError("Cannot read the branches of PROJ/repo. HTTP 500", "PROJ", "repo")).toBe(
      "Cannot read the branches of PROJ/repo. HTTP 500",
    );
    expect(branchesError("Failed to fetch", "PROJ", "repo")).toBe("Cannot read the branches of PROJ/repo. Failed to fetch");
  });
});

describe("the Tasks row status (spec.md section 6.12, Inbox; AC-UX9)", () => {
  const row = (o: Partial<TaskRowDto>): TaskRowDto => {
    const { interview: _i, plan: _p, ...r } = task();
    return { ...r, ...o };
  };
  const progress = (o: Partial<TaskRowDto["progress"]>): TaskRowDto["progress"] => ({
    planReady: false,
    checking: false,
    part: 0,
    parts: 0,
    waits: [],
    working: false,
    merged: false,
    building: [],
    held: 0,
    checklist: 0,
    spec: null,
    ...o,
  });

  test("one meta line per state", () => {
    expect(rowStatus(row({ state: "interview" }))).toEqual({ text: "Reading the task", needsYou: false });
    expect(rowStatus(row({ state: "implementing", blocked: { kind: "question", cause: "red_before", step: 1, text: "x" } })).text).toBe(
      "Needs you: a check is red",
    );
    expect(rowStatus(row({ state: "interview", blocked: { kind: "question", step: 1, text: "x" } })).text).toBe(
      "Needs you: answer the questions",
    );
    expect(rowStatus(row({ state: "spec_draft", progress: progress({ planReady: true }) }))).toEqual({
      text: "Needs you: approve the plan",
      needsYou: true,
    });
    expect(rowStatus(row({ state: "implementing", progress: progress({ part: 1, parts: 1 }) })).text).toBe("Building part 1 of 1");
    expect(rowStatus(row({ state: "implementing", progress: progress({ part: 1, parts: 4, building: [1] }) })).text).toBe(
      "Building part 1 of 4",
    );
    expect(rowStatus(row({ state: "implementing" })).text).toBe("Building");
    expect(
      rowStatus(
        row({
          state: "implementing",
          progress: progress({ part: 1, parts: 1, waits: [{ part: 1, kind: "open-pr", n: null, head: null }] }),
        }),
      ).text,
    ).toBe("Needs you: push and open the PR");
    // AC-PRG38: the PR grant opens the PR of part 1 by itself.
    const auto = { part: 1, kind: "open-pr", n: null, head: null, auto: true } as const;
    const granted = (waits: PartWait[], building: number[] = []) =>
      rowStatus(row({ state: "implementing", progress: progress({ part: 1, parts: 2, waits, building }) }));
    expect(granted([auto])).toEqual({ text: "Opening the PR", needsYou: false });
    expect(granted([auto], [2])).toEqual({ text: "Building part 2 of 2", needsYou: false });
    expect(granted([auto, { part: 2, kind: "base", n: null, head: null }])).toEqual({
      text: "Needs you: update from the base branch",
      needsYou: true,
    });
    expect(rowStatus(row({ state: "implementing", blocked: { kind: "red", step: 1, text: "x" } })).text).toBe("Needs you: tests stay red");
    expect(rowStatus(row({ state: "implementing", blocked: { kind: "slot", step: 1, text: "x" } }))).toEqual({
      text: "Waiting for a free run slot",
      needsYou: false,
    });
    expect(rowStatus(row({ state: "ready" })).text).toBe("Waiting for review");
    // task-builder-v2.md section 11.1: a merged task waits for its open checklist steps.
    expect(rowStatus(row({ state: "ready", progress: progress({ merged: true, checklist: 2 }) }))).toEqual({
      text: "Needs you: finish your checklist",
      needsYou: true,
    });
    expect(rowStatus(row({ state: "ready", progress: progress({ merged: true, checklist: 0 }) })).text).toBe("Merged");
    // AC-LG62: the Task view of this task says the same (the test with that number above).
    const left = progress({ merged: true, checklist: 1, waits: [{ part: 1, kind: "uncommitted", n: null, head: null }] });
    expect(rowStatus(row({ state: "ready", progress: left }))).toEqual({
      text: "Needs you: check the folder and the branch of the part",
      needsYou: true,
    });
    expect(rowStatus(row({ state: "ready", progress: progress({ merged: false, checklist: 2 }) })).text).toBe("Waiting for review");
    expect(rowStatus(row({ state: "stopped" })).text).toBe("Stopped");
    expect(rowStatus(row({ state: "done", closedAt: NOW })).text).toBe("Closed");
  });

  test("the default task stays on screen when another task moves to the top, and the next default applies after it closes", () => {
    const list = (...ids: number[]) => ids.map((id) => row({ id, state: "ready" }));
    expect(defaultTask(list(2, 1), null)).toBe(2);
    expect(defaultTask(list(1, 2), 2)).toBe(2);
    expect(defaultTask([...list(1, 3), row({ id: 2, state: "done", closedAt: NOW })], 2)).toBe(1);
    expect(defaultTask(list(3, 1), 2)).toBe(3);
    expect(defaultTask([row({ id: 2, state: "done", closedAt: NOW })], null)).toBe(2);
    expect(defaultTask([], 2)).toBeNull();
  });

  test("keepsFocus: a field, a dialog, and the run log keep the focus; a button of the view and the page do not", () => {
    // closest() of an element whose own selector and ancestors match these selectors.
    const at = (...matches: string[]) => ({
      closest: (list: string) => (list.split(", ").some((s) => matches.includes(s)) ? ({} as Element) : null),
    });
    const field = '[contenteditable]:not([contenteditable="false"])';
    for (const s of ["input", "textarea", "select", field, '[role="dialog"]', "dialog", "#run-log", "[data-tell]"])
      expect([s, keepsFocus(at(s))]).toEqual([s, true]);
    // verdict-talk.md section 4.1: the end of a talk changes the primary button, and the user stays in the row.
    expect(keepsFocus(at("[data-thread]"))).toBe(true);
    expect(keepsFocus(at("button"))).toBe(false);
    expect(keepsFocus(at("body"))).toBe(false);
    expect(keepsFocus(null)).toBe(false);
  });

  test("AC-B241: the row names every part in its build, not only the first open part", () => {
    const building = (part: number, ns: number[]) =>
      rowStatus(row({ state: "implementing", progress: progress({ part, parts: 4, building: ns }) }));
    expect(building(2, [2, 3])).toEqual({ text: "Building parts 2 and 3 of 4", needsYou: false });
    expect(building(2, [2, 3, 4]).text).toBe("Building parts 2, 3, and 4 of 4");
    // Part 2 is in review and part 3 builds.
    expect(building(2, [3]).text).toBe("Building part 3 of 4");
  });

  // ps5-plan.md D6 (AC-B381): held lives in the part rows, and an armed usage reason goes on by itself.
  test("On hold for a task whose only reason is held; Resumes after the usage limit for an armed usage reason", () => {
    const usage = { kind: "usage" as const, step: 1, text: "x", resumeAt: NOW + MIN };
    expect(rowStatus(row({ state: "implementing", progress: progress({ part: 1, parts: 2, held: 1 }) }))).toEqual({
      text: "On hold",
      needsYou: false,
    });
    // A first reason of another part comes first.
    expect(rowStatus(row({ state: "implementing", blocked: usage, progress: progress({ held: 1 }) }))).toEqual({
      text: "Needs you: the usage limit",
      needsYou: true,
    });
    expect(rowStatus(row({ state: "implementing", blocked: { ...usage, armed: true } }))).toEqual({
      text: "Resumes after the usage limit",
      needsYou: false,
    });
    expect(rowStatus(row({ state: "ready", blocked: { ...usage, armed: true }, queued: 1 }))).toEqual({
      text: "Resumes after the usage limit, and 1 more",
      needsYou: false,
    });
    expect(rowStatus(row({ state: "ready", blocked: { ...usage, armed: false } })).needsYou).toBe(true);
    expect(rowStatus(row({ state: "stopped", progress: progress({ held: 1 }) })).text).toBe("Stopped");
  });

  // part-session.md section 9.4: error/restart has its own status. Another cause of error keeps the status of its kind.
  test("error/restart says the app restarted; error/run says an error", () => {
    const error = (cause: "restart" | "run") => ({ kind: "error" as const, cause, step: 1, text: "x" });
    expect(rowStatus(row({ state: "implementing", blocked: error("restart"), queued: 1 }))).toEqual({
      text: "Needs you: the app restarted, and 1 more",
      needsYou: true,
    });
    expect(rowStatus(row({ state: "implementing", blocked: error("run") })).text).toBe("Needs you: an error");
  });
});

describe("the attachments of a task (spec.md section 6.17)", () => {
  const MB = 1024 * 1024;
  const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const meta = (id: string, filename: string, mimeType: string | null, size = 2048): AttachmentMeta => ({
    id,
    filename,
    mimeType,
    size,
    created: null,
  });
  const file = (id: string, o: Partial<AttachmentDto> = {}): AttachmentDto => ({
    id,
    filename: `f${id}`,
    size: 2048,
    sha256: "0".repeat(64),
    image: false,
    text: false,
    pdf: false,
    include: false,
    downloadedAt: 1,
    ...o,
  });
  const LISTING = [
    meta("1", "screen.png", "image/png"),
    meta("2", "run.log", "text/plain; charset=UTF-8", 512),
    meta("3", "spec.pdf", "application/pdf"),
    meta("4", "plan.docx", DOCX),
    meta("5", "logs.zip", "application/zip"),
    meta("6", "huge.png", "image/png", 5 * MB + 1),
    meta("7", "data.json", "application/json"),
    meta("8", "unknown.bin", null),
  ];

  test("before the download, the listed type and size give the box; office files and archives stay listed only", () => {
    const rows = fileChoices(LISTING, []);
    expect(rows.map((r) => [r.id, r.kind, r.why])).toEqual([
      ["1", "image", null],
      ["2", "text", null],
      ["3", "pdf", null],
      ["4", "file", "Listed only: only images, PDFs, and text files go to runs."],
      ["5", "file", "Listed only: only images, PDFs, and text files go to runs."],
      ["6", "image", "Listed only: runs get images up to 5 MB."],
      ["7", "text", null],
      ["8", "file", "Listed only: only images, PDFs, and text files go to runs."],
    ]);
    expect(fileMeta(rows[0] as FileChoice)).toBe("2 KB, image/png");
    expect(fileMeta({ ...(rows[7] as FileChoice), size: 10 })).toBe("10 B, file");
  });

  test("with the setting off every box starts ticked; asking starts with none", () => {
    const rows = fileChoices(LISTING, []);
    expect(firstPicks(rows, false)).toEqual(["1", "2", "3", "7"]);
    expect(firstPicks(rows, true)).toEqual([]);
    expect(firstPicks([], false)).toEqual([]);
  });

  test("after the download the bytes decide, and the state line says what the runner gets", () => {
    const rows = fileChoices(LISTING, [
      file("1", { image: true, include: true }),
      // A listed PNG that is an HTML login page: no box.
      file("6", { size: 100 }),
      file("2", { text: true, size: 300 * 1024, include: true }),
      file("3", { pdf: true }),
      file("9", { filename: "old.txt", text: true }),
    ]);
    const by = (id: string) => rows.find((r) => r.id === id) as FileChoice;
    expect(by("6")).toMatchObject({ kind: "file", why: "Listed only: only images, PDFs, and text files go to runs." });
    expect(by("3")).toMatchObject({ kind: "pdf", why: null });
    // A downloaded file that the listing no longer names keeps its box.
    expect(by("9")).toMatchObject({ kind: "text", why: null });
    expect(fileChoiceState(by("1"), R)).toBe("Claude gets it in each step.");
    expect(fileChoiceState(by("2"), R)).toBe("Claude gets it, cut at 256 KB.");
    expect(fileChoiceState(by("3"), R)).toBe("Downloaded. Claude does not get it.");
    expect(fileChoiceState(by("7"), R)).toBe("Not downloaded. A tick downloads it.");
    expect(fileChoiceState(by("4"), R)).toBe("Listed only: only images, PDFs, and text files go to runs.");
  });

  test("spec.md section 6.20.3: the tab groups the files by issue, the parent first and the sub-tasks in plan order", () => {
    const groups = (t: TaskDto) => fileGroups(t)?.map((g) => [g.key, g.summary, g.rows.map((r) => r.id)]);
    expect(fileGroups(task({ attachments: [meta("1", "a.png", "image/png")], files: [file("1")] }))).toBeNull();
    const t = subTask(
      // The plan builds ABC-14 before ABC-13.
      [part({ id: 1, ord: 1, keys: ["ABC-14"] }), part({ id: 2, ord: 2, keys: ["ABC-13"] })],
      {
        attachments: [meta("1", "parent.png", "image/png")],
        files: [file("1"), file("2", { issue: "ABC-13" }), file("9", { issue: "ABC-99" })],
      },
    );
    t.subtasks = (t.subtasks ?? []).map((s) =>
      s.key === "ABC-13"
        ? { ...s, attachments: [meta("2", "a.log", "text/plain"), meta("3", "b.png", "image/png")] }
        : s.key === "ABC-14"
          ? { ...s, attachments: [meta("5", "d.png", "image/png")] }
          : s,
    );
    t.subtasks.push(sub("ABC-15", { attachments: [meta("4", "c.pdf", "application/pdf")] }));
    // ABC-11 and ABC-12 have no files, so they get no group. A stored key that the task no longer lists keeps its files.
    expect(groups(t)).toEqual([
      ["ABC-10", "Split the cache work", ["1"]],
      ["ABC-14", "Summary of ABC-14", ["5"]],
      ["ABC-13", "Summary of ABC-13", ["2", "3"]],
      ["ABC-15", "Summary of ABC-15", ["4"]],
      ["ABC-99", "", ["9"]],
    ]);
    // Without a plan, the sub-tasks follow the tracker order; a parent without files gets no group.
    expect(groups({ ...t, parts: [], attachments: [], files: [] })).toEqual([
      ["ABC-13", "Summary of ABC-13", ["2", "3"]],
      ["ABC-14", "Summary of ABC-14", ["5"]],
      ["ABC-15", "Summary of ABC-15", ["4"]],
    ]);
  });
});

describe("taskProfileId (spec.md section 6.2)", () => {
  const p = (id: string, explain = false) => ({ id, explain });
  test("the stored review profile, else general, else the first review profile; never an Explain profile", () => {
    expect(taskProfileId([p("general"), p("strict")], "strict")).toBe("strict");
    expect(taskProfileId([p("general"), p("explain", true)], "explain")).toBe("general");
    expect(taskProfileId([p("general"), p("strict")], "gone")).toBe("general");
    expect(taskProfileId([p("general")], null)).toBe("general");
    expect(taskProfileId([p("explain", true), p("strict")], null)).toBe("strict");
  });
});

// ---------- Several repositories (spec.md sections 6.12, 6.16.5, and 6.16.8; WP-MR3) ----------

const repoRow = (o: Partial<TaskRepoDto> & Pick<TaskRepoDto, "id" | "role">): TaskRepoDto => ({
  project: "PROJ",
  repo: "repo",
  path: null,
  depth: 0,
  access: "edit",
  reason: null,
  baseBranch: "main",
  proposal: null,
  proposalReason: null,
  ...o,
});
// PROJ/repo holds lib (an editable submodule) and vendor (another server). The spec run proposed PROJ/client, and the user skipped
// PROJ/old.
const REPOS: TaskRepoDto[] = [
  repoRow({ id: 1, role: "main" }),
  repoRow({ id: 2, role: "submodule", repo: "lib", path: "lib", depth: 1, baseBranch: "develop" }),
  repoRow({
    id: 3,
    role: "submodule",
    project: null,
    repo: null,
    path: "vendor",
    depth: 1,
    access: "none",
    reason: "It comes from another server.",
    baseBranch: null,
  }),
  repoRow({
    id: 4,
    role: "added",
    repo: "client",
    access: "none",
    baseBranch: null,
    proposal: "proposed",
    proposalReason: "The client calls the changed API.",
  }),
  repoRow({ id: 5, role: "added", repo: "old", access: "none", baseBranch: null, proposal: "skipped" }),
];
const LIB = prRow({ taskRepo: 2, repo: "lib" });
const MAIN = prRow({ taskRepo: 1, repo: "repo" });
const opened = (r: TaskPrDto, remotePr: number): TaskPrDto => ({
  ...r,
  pushed: r.head,
  remotePr,
  pr: remotePr + 1000,
  state: "pr_open",
  pointer: r.role === "submodule" ? "task_branch" : null,
});
const multi = (prs: TaskPrDto[], o: Partial<TaskDto> = {}) =>
  building({ parts: [part({ state: "self_reviewed" })], repos: REPOS, prs, ...o });
const READY_OPEN = { state: "ready" as const, parts: [part(PR_PART)] };

describe("the rows of several repositories (spec.md sections 6.12 and 6.16.8)", () => {
  test("implementing, ready: the repository count, and Open 2 PRs; the moved base keeps Open the PR as is", () => {
    expect(shape(view(multi([LIB, MAIN])))).toEqual({
      status: "Your change in 2 repositories is ready: 80 lines.",
      primary: "Push and open 2 PRs…",
      more: ["Show the diff", "Start this part again"],
      screen: "ready",
    });
    const moved2 = view(
      multi([LIB, MAIN], { bases: [{ taskRepo: 2, branch: "develop", newCommits: 3, conflicted: false, changed: false }] }),
    );
    expect(shape(moved2)).toMatchObject({
      status: "develop has 3 new commits since the branch point.",
      primary: "Update from develop",
      more: ["Push and open the PR as is…", "Show the diff", "Start this part again"],
    });
    // One changed repository keeps the one-PR words.
    expect(view(multi([MAIN])).primary?.label).toBe("Push and open the PR…");
  });

  test("AC-B39: PRs partly open: the count, the failed repository, Try again for it, and the reason under the status", () => {
    const why = "The token cannot create pull requests in PROJ/lib. Give it Repository write in Bitbucket, then try again.";
    const other = prRow({ taskRepo: 6, repo: "other" });
    const v = view(multi([{ ...LIB, state: "failed", error: why }, opened(other, 41), opened(MAIN, 101)], READY_OPEN));
    expect(shape(v)).toEqual({
      status: "2 of 3 PRs are open. The PR for PROJ/lib failed.",
      primary: "Try again for PROJ/lib",
      more: ["Go to the PR"],
      screen: "pr",
    });
    expect(v.detail).toBe(why);
    expect(v.needsYou).toBe(true);
    // A failed push of the child stops the parent: both rows fail, and nothing is open yet.
    const both = view(
      multi([
        { ...LIB, state: "failed", error: "The push of feature/x failed: refused." },
        { ...MAIN, state: "failed", error: "PROJ/repo waits, because PROJ/lib is not on the server yet." },
      ]),
    );
    expect(shape(both)).toEqual({
      status: "0 of 2 PRs are open. The PRs for PROJ/lib and PROJ/repo failed.",
      primary: "Try again for 2 PRs",
      more: ["Show the diff"],
      screen: "pr",
    });
  });

  test("AC-B41: ready, submodule merged: the pointer sentence and Point <parent> at the merged commit; after the 409, the newest base", () => {
    const merged = { ...opened(LIB, 41), state: "merged" as const };
    const v = view(multi([merged, opened(MAIN, 101)], READY_OPEN));
    expect(shape(v)).toEqual({
      status: "The PROJ/lib PR merged. PROJ/repo still points at the task branch commit.",
      primary: "Point PROJ/repo at the merged commit",
      more: ["Go to the PR"],
      screen: "pr",
    });
    const newest = taskView(multi([merged, opened(MAIN, 101)], READY_OPEN), { runner: R, forge: "Bitbucket", now: NOW, newest: 52 });
    expect(newest.primary).toEqual({ kind: "pointer", label: "Point PROJ/repo at the newest main commit" });
    // A failed move keeps the row and shows its sentence.
    const failed = view(multi([{ ...merged, error: "PROJ/repo has changes that are not committed." }, opened(MAIN, 101)], READY_OPEN));
    expect(failed.detail).toBe("PROJ/repo has changes that are not committed.");
    // After the move, the task waits for the review again.
    const pointed = view(multi([{ ...merged, pointer: "merged_commit" }, opened(MAIN, 101)], READY_OPEN));
    expect(shape(pointed)).toMatchObject({ status: "Waiting for Anna Lee's review. Nothing to do.", primary: "Go to the PR" });
  });

  test("the confirm of a pointer move names each commit that the move leaves out", () => {
    const head = "a".repeat(40);
    const one = leaveConfirm("PROJ/lib", { head, count: 1, commits: [{ hash: head, subject: "ABC-1: late" }] });
    expect(one).toEqual({
      title: "Leave 1 commit of PROJ/lib out?",
      text: "This commit is not in the merged PR of PROJ/lib. The move takes it out of the task branch. The app keeps the old head aaaaaaaaaaaa in its copy of the repository, and the step in the Log tab names it.",
      confirm: "Point at the merged commit and leave this commit out",
      listName: "Commits",
      list: [{ at: "aaaaaaaaaaaa", text: "ABC-1: late", note: null }],
    });
    const many = leaveConfirm("PROJ/lib", { head, count: 21, commits: Array(20).fill({ hash: head, subject: "x" }) });
    expect(many.confirm).toBe("Point at the merged commit and leave these commits out");
    expect(many.text).toEndWith("The list shows the newest 20.");
  });

  test("add-repo.md WAR-4: a repository without a PR beside the open main PR: its button, the line of the comments, and Close", () => {
    const main = opened(MAIN, 101);
    const t = multi([LIB, main], READY_OPEN);
    expect(shape(view(t))).toEqual({
      status: "PROJ/lib has commits and no PR yet.",
      primary: "Push and open the PR for PROJ/lib…",
      more: ["Show the diff", "Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect(closeConfirm(t, "finished", { runner: R, forge: "Bitbucket", live: false })?.text).toContain(
      "is not on the server. It stays on this computer.",
    );
    const two = [LIB, prRow({ taskRepo: 6, repo: "other", role: "added" }), { ...main, head: "c".repeat(40) }];
    expect(shape(view(multi(two, READY_OPEN)))).toMatchObject({
      status: "PROJ/lib and PROJ/other have commits and no PR yet. Open their PRs first. Then push the other new commits.",
      primary: "Push and open 2 PRs…",
    });
  });

  // add-repo.md section 12.3. sub: the merged part belongs to a task with sub-tasks.
  describe("after the main PR merged (add-repo.md section 12.3)", () => {
    const NEXT = "c".repeat(40);
    const main = { ...opened(MAIN, 101), state: "merged" as const };
    const added = { ...LIB, role: "added" as const, path: null };
    const end = (r: TaskPrDto, state: "merged" | "declined"): TaskPrDto => ({ ...opened(r, 8), state });
    const COMMENTS = "Open the page of the PROJ/lib PR to answer or fix its comments.";
    const one = (prs: TaskPrDto[], o: Partial<TaskDto> = {}) =>
      multi([...prs, main], { state: "ready", parts: [part({ ...PR_PART, state: "merged", prState: "MERGED" })], ...o });
    const subs = (prs: TaskPrDto[], parts: TaskPartDto[] = []) =>
      subTask([p12({ state: "merged" }), p13({ state: "merged", remotePr: 101 }), ...parts], {
        state: "ready",
        repos: REPOS,
        prs: [...prs, main].map((r) => ({ ...r, part: 13 })),
      });
    const go = (r: TaskPrDto, n = 8) => ({ kind: "go-pr" as const, label: `Go to PROJ/${r.repo} #${n}`, pr: n + 1000 });
    const NO_PIN = " PROJ/repo does not get this change by itself.";
    const waits: [string, TaskPrDto, string, unknown, string | null][] = [
      ["late", LIB, "PROJ/lib has commits and no PR yet.", { kind: "open-pr", label: "Push and open the PR for PROJ/lib…" }, null],
      [
        "ahead",
        { ...opened(LIB, 8), head: NEXT },
        "PROJ/lib has new commits that are not on the server yet.",
        { kind: "push", label: `Push to ${LIB.branch}` },
        COMMENTS,
      ],
      ["open", opened(LIB, 8), "Waiting for the PROJ/lib PR.", go(LIB), COMMENTS],
    ];

    test("each wait: its sentence and its main button, for one part and for sub-tasks, and the list says the same", () => {
      for (const [state, row, text, primary, detail] of waits)
        for (const role of ["submodule", "added"] as const) {
          const r = { ...row, role };
          expect<string>(otherState(r)).toBe(state);
          const sentence = `main PR merged. ${text}${role === "submodule" && state !== "open" ? NO_PIN : ""}`;
          const v = view(one([r]));
          expect([v.status, v.primary, v.detail]).toEqual([`The ${sentence}`, primary as TaskView["primary"], detail]);
          const t = subs([r]);
          // The default focus is the part that waits, not the first merged one.
          const s = subtaskView(t, null, SUB_OPTS);
          expect([s.status, s.primary, s.detail]).toEqual([`ABC-13 (2 of 2): the ${sentence}`, primary as TaskView["primary"], detail]);
          const line = subtaskRows(t, SUB_OPTS).find((x) => x.part?.id === 13);
          expect([line?.text, line?.actor, line?.action]).toEqual([
            `The ${sentence}`,
            state === "open" ? "Reviewers" : "You",
            primary as TaskView["primary"],
          ]);
          expect(parentHint(t, "Tracker")).toBeNull();
        }
    });

    test("several repositories: a count, each open PR has its button, and only a submodule leaves PROJ/repo behind", () => {
      const tools = prRow({ taskRepo: 6, repo: "tools", role: "added" });
      const late = view(one([LIB, tools]));
      expect([late.status, late.primary?.label]).toEqual([
        "The main PR merged. PROJ/lib and PROJ/tools have commits and no PR yet. PROJ/repo does not get the changes of PROJ/lib by itself.",
        "Push and open 2 PRs…",
      ]);
      const mixed = view(one([LIB, opened(tools, 9)]));
      expect(mixed.detail).toBe("Open the page of the PROJ/tools PR to answer or fix its comments.");
      expect(mixed.more.map((a) => a.label)).toEqual(["Show the diff", "Go to PROJ/tools #9", "Finish the task"]);
      const open = view(one([opened(LIB, 8), opened(tools, 9)]));
      expect([open.status, open.primary, open.detail]).toEqual([
        "The main PR merged. Waiting for the PROJ/lib and PROJ/tools PRs.",
        go(LIB),
        "Open the pages of the PROJ/lib and PROJ/tools PRs to answer or fix their comments.",
      ]);
      expect(open.more).toEqual([
        { kind: "show-diff", label: "Show the diff" },
        go(tools, 9),
        { kind: "finish", label: "Finish the task" },
      ]);
      // A failed opening keeps its reason.
      expect(view(one([{ ...LIB, state: "failed", error: "The token cannot push." }])).detail).toBe("The token cannot push.");
    });

    test("the end: each sentence, for one part and for sub-tasks, and Close", () => {
      const PIN = " The app did not move the pin of lib in PROJ/repo. Move it in a new PR when PROJ/repo needs this change.";
      const cases: [TaskPrDto[], string][] = [
        [[end(added, "merged")], "All PRs merged."],
        [[end(LIB, "merged")], `All PRs merged.${PIN}`],
        [[{ ...end(LIB, "merged"), pointer: "merged_commit" }], "All PRs merged."],
        [[end(added, "declined")], "The main PR merged. The PROJ/lib PR was declined."],
        [[end(LIB, "declined")], "The main PR merged. The PROJ/lib PR was declined."],
        [[{ ...LIB, same: true }], "The PR merged."],
      ];
      for (const [prs, text] of cases) {
        for (const state of ["ready", "done"] as const)
          expect(shape(view(one(prs, { state })))).toMatchObject({ status: `Done. ${text}`, primary: null, screen: "end" });
        const t = subs(prs);
        const own = text === "The PR merged." ? "merged." : text.replace(/^./, (x) => x.toLowerCase());
        expect(subtaskView(t, t.parts[1] as TaskPartDto, SUB_OPTS).status).toBe(`ABC-13 (2 of 2): ${own}`);
        expect(subtaskView({ ...t, state: "done" }, null, SUB_OPTS).status).toBe(
          `Done. ${text === "The PR merged." ? "All 2 PRs merged." : text.replace("main PR ", "main PRs ")}`,
        );
      }
    });

    test("the end: a nested submodule names its own parent, and two submodules share one sentence", () => {
      const deep = end(prRow({ taskRepo: 7, repo: "deep", path: "lib/deep" }), "merged");
      const tools = end(prRow({ taskRepo: 8, repo: "tools" }), "merged");
      expect(view(one([deep], { state: "done" })).status).toBe(
        "Done. All PRs merged. The app did not move the pin of deep in PROJ/lib. Move it in a new PR when PROJ/lib needs this change.",
      );
      expect(view(one([end(LIB, "merged"), tools], { state: "done" })).status).toBe(
        "Done. All PRs merged. The app did not move the pins of lib and tools in PROJ/repo. Move them in a new PR when PROJ/repo needs these changes.",
      );
    });

    test("an open checklist keeps the end text before its steps", () => {
      const external = [{ id: 1, text: "Tell the team", origin: "plan", state: "open", reason: null, doneAt: null }] as never;
      expect(view(one([end(added, "declined")], { external })).status).toBe(
        "The main PR merged. The PROJ/lib PR was declined. Finish your checklist: 1 step is open.",
      );
    });
  });

  // docs/plans/review-v2/library-again.md section 2. PR 12 of PROJ/lib merged, and the part changed PROJ/lib again.
  describe("AC-LG52: a new change of a library after its PR merged", () => {
    const NEXT = "c".repeat(40);
    const next: TaskPrDto = { ...LIB, branch: `${LIB.branch}-2`, earlier: [{ pr: 1012, remotePr: 12 }] };
    const main = { ...opened(MAIN, 101), head: NEXT };
    const mark = { taskRepo: 2, branch: "main", newCommits: 0, conflicted: false, changed: true };
    const OPEN = { kind: "open-pr" as const, label: "Push and open the PR for PROJ/lib…" };
    const NEEDS = "PR #12 of PROJ/lib merged. PROJ/lib has new commits and needs a new PR.";
    // The view of one part, the view of a part of several, and its row in the list.
    const shown = (prs: TaskPrDto[], o: Partial<TaskPartDto> = {}) => {
      const own = { ...PR_PART, ...o };
      const one = multi(prs, { state: "ready", parts: [part(own)], bases: own.bases ?? [] });
      const t = subTask([p12({ state: "merged" }), p13(own)], {
        state: "ready",
        repos: REPOS,
        prs: prs.map((r) => ({ ...r, part: 13 })),
      });
      const row = subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 13);
      return { one: view(one), sub: subtaskView(t, null, SUB_OPTS), row };
    };
    // detail: the list has no detail line, so its text holds it.
    const same = (prs: TaskPrDto[], text: string, action: unknown, o: Partial<TaskPartDto> = {}, detail: string | null = null) => {
      const { one, sub, row } = shown(prs, o);
      expect<unknown>([one.status, one.primary, one.detail]).toEqual([text, action, detail]);
      expect(sub.status.replace(/^ABC-13 \(2 of 2\): (.)/, (_, x) => x.toUpperCase())).toBe(text);
      expect<unknown>([sub.primary, sub.detail]).toEqual([action, detail]);
      expect<unknown>([row?.text, row?.actor, row?.action]).toEqual([detail ? `${text} ${detail}` : text, "You", action]);
    };

    test("row 1: the new PR, and PROJ/repo only when it has commits that the click pushes", () => {
      same([next, main], `${NEEDS} The button also pushes the new commits of PROJ/repo when they can go out.`, OPEN);
      same([next, opened(MAIN, 101)], NEEDS, OPEN);
      same([{ ...next, role: "added", path: null }, opened(MAIN, 101)], NEEDS, OPEN);
      // PROJ/tools has no PR and is not in the click, so the click holds PROJ/repo back.
      const tools = prRow({ taskRepo: 6, repo: "tools" });
      expect(alsoPushed([next, tools, main], [next])).toEqual([]);
      expect(alsoPushed([next, tools, main], [next, tools])).toEqual([main]);
      // The first PR of a repository takes no other repository along.
      expect(alsoPushed([LIB, main], [LIB])).toEqual([]);
    });

    test("row 1 with several repositories: each merged PR has its name, and the first PRs keep their words", () => {
      const tools = { ...next, taskRepo: 6, repo: "tools", earlier: [...(next.earlier ?? []), { pr: 1015, remotePr: 15 }] };
      const two = { kind: "open-pr", label: "Push and open 2 PRs…" };
      same(
        [next, tools, opened(MAIN, 101)],
        "PR #12 of PROJ/lib and PR #15 of PROJ/tools merged. PROJ/lib and PROJ/tools have new commits and need new PRs.",
        two,
      );
      const first = prRow({ taskRepo: 6, repo: "tools", role: "added" });
      same([next, first, opened(MAIN, 101)], `PROJ/tools has commits and no PR yet. ${NEEDS}`, two);
    });

    test("row 2: after a squash merge, the update comes first; a base that the user picked keeps its words", () => {
      const update = { kind: "update", label: "Update from main" };
      const text = "PR #12 of PROJ/lib merged. Update from main first. The new PR then has only the new commits.";
      same([next, main], text, update, { bases: [mark] });
      same([LIB, main], "The base branch is now main. Update the branch before the PR.", update, { bases: [mark] });
    });

    test("rows 3 and 4: PR 2 is open, then merged: the texts of each PR", () => {
      const open = shown([{ ...opened(next, 15), pointer: null }, opened(MAIN, 101)]);
      expect(open.one.status).toBe("All 2 PRs are open. Waiting for Anna Lee's review. Nothing to do.");
      expect([open.row?.text, open.sub.status]).toEqual(["In review by Anna Lee.", "ABC-13 (2 of 2): In review by Anna Lee."]);
      same(
        [{ ...opened(next, 15), state: "merged" }, opened(MAIN, 101)],
        "The PROJ/lib PR merged. PROJ/repo still points at the task branch commit.",
        { kind: "pointer", label: "Point PROJ/repo at the merged commit" },
      );
    });

    test("row 5: the main PR merged first, and PROJ/repo gets nothing", () => {
      const done = { ...main, state: "merged" as const };
      const text = `The main PR merged. ${NEEDS} PROJ/repo does not get this change by itself.`;
      const { one, sub, row } = shown([next, done], { state: "merged", prState: "MERGED" });
      expect<unknown>([one.status, one.primary]).toEqual([text, OPEN]);
      expect<unknown>([sub.status, sub.primary]).toEqual([`ABC-13 (2 of 2): the ${text.slice(4)}`, OPEN]);
      expect<unknown>([row?.text, row?.actor, row?.action]).toEqual([text, "You", OPEN]);
    });

    test("row 6: the server has the branch already: its sentence, and Try again names what it also pushes", () => {
      const why = `Needs you: ${next.branch} of PROJ/lib already exists on the server. Look at its commits there. If nobody needs that branch, delete it on the server, then try again.`;
      same(
        [{ ...next, state: "failed", error: why }, main],
        "1 of 2 PRs are open. The PR for PROJ/lib failed. “Try again” also pushes the new commits of PROJ/repo when they can go out.",
        { kind: "retry-prs", label: "Try again for PROJ/lib" },
        {},
        why,
      );
    });

    test("AC-LG56: the refusal names the pointer button, and the page has it beside Try again for the main PR", () => {
      const why =
        'Nothing was pushed. PROJ/repo points at commit cccccccccccc of PROJ/lib, which is not on the server. Click "Point PROJ/repo at the merged commit".';
      const merged: TaskPrDto = { ...opened(LIB, 12), state: "merged" };
      const point = { kind: "pointer" as const, label: "Point PROJ/repo at the merged commit" };
      // The main PR is open: the button is the main button, so no text of the list names another one.
      same([merged, main], "The PROJ/lib PR merged. PROJ/repo still points at the task branch commit.", point);
      const none = { state: "self_reviewed" as const, pr: null, remotePr: null, prState: null, pushed: null };
      const { one, sub, row } = shown([merged, { ...MAIN, state: "failed", error: why }], none);
      for (const v of [one, sub]) {
        expect<unknown>([v.primary?.kind, v.detail]).toEqual(["retry-prs", why]);
        expect(v.more).toContainEqual(point);
      }
      expect(row?.text).toEndWith(why);
      expect<unknown>([row?.action?.kind, row?.settle]).toEqual(["retry-prs", point]);
    });

    test("a push of round 1 that an app end cut says nothing about round 2", () => {
      const cut = (branch?: string) =>
        step({ id: 8, part: 7, kind: "push", item: "PROJ/lib", state: "failed", detail: stepDetail.parse({ branch }) });
      expect(prRowLook(next, [cut()], null).text).toBe("Not pushed");
      expect(prRowLook(next, [cut(next.branch)], null).text).toBe("Push not confirmed");
      expect(prRowLook(LIB, [cut(next.branch)], null).text).toBe("Not pushed");
    });

    test("before the base check starts the round, the page says what the app does, without a button for the PR", () => {
      const again: TaskPrDto = { ...opened(LIB, 12), head: NEXT, state: "merged", again: true };
      const text = `${NEEDS} The app reads main of PROJ/lib before it offers the PR.`;
      const live = shown([again, opened(MAIN, 101)]);
      expect([live.one.detail, live.sub.detail, live.row?.text, live.row?.actor]).toEqual([text, text, text, "The app"]);
      // The server refuses the push of the parent until the round starts. An added repository holds no push back.
      const ahead = shown([again, main]);
      for (const v of [ahead.one, ahead.sub]) {
        expect(v.detail).toBe(text);
        expect([v.primary, v.second, ...v.more].map((a) => a?.kind)).not.toContain("push");
      }
      expect(ahead.row).toMatchObject({ text, actor: "The app", action: { kind: "go-pr" } });
      const beside = shown([{ ...again, role: "added", path: null }, main]);
      expect([beside.one.primary?.kind, beside.one.detail, beside.sub.primary?.kind, beside.sub.detail]).toEqual([
        "push",
        text,
        "push",
        text,
      ]);
      const hold = { kind: "unread" as const, text: "The app could not read main of PROJ/lib. It tries again after each sync." };
      const end = shown([again, { ...main, state: "merged" }], { state: "merged", prState: "MERGED", hold });
      expect([end.one.status, end.one.primary, end.one.needsYou]).toEqual([`The main PR merged. ${text} ${hold.text}`, null, false]);
      expect(end.row?.text).toBe(end.one.status);
    });

    test("a part without a main PR: the button, and the end when PR 2 is declined", () => {
      const same0: TaskPrDto = { ...MAIN, same: true };
      const added: TaskPrDto = { ...next, role: "added", path: null };
      const none = { pr: null, remotePr: null, prState: null, pushed: null };
      same([added, same0], NEEDS, OPEN, none);
      const declined: TaskPrDto = { ...opened(added, 15), state: "declined" };
      expect(shown([declined, same0], { ...none, state: "merged" }).one.status).toBe(
        "Done. The PROJ/lib #12 PR merged. The PROJ/lib #15 PR was declined.",
      );
    });
  });

  test("childPushes: the open submodules below a pushed parent, without a merged or declined one", () => {
    const lib = { ...LIB, path: "lib" };
    const deep = { ...opened(prRow({ taskRepo: 7, repo: "deep" }), 9), path: "lib/deep", pushed: null };
    const near = { ...deep, taskRepo: 8, path: "library" };
    const rows = [deep, near, lib, MAIN];
    const paths = (list: TaskPrDto[], parent: TaskPrDto) => childPushes(list, [parent]).map((r) => r.path);
    expect(paths(rows, lib)).toEqual(["lib/deep"]);
    expect(paths(rows, MAIN)).toEqual(["lib/deep", "library", "lib"]);
    for (const state of ["merged", "declined"] as const) expect(paths([{ ...deep, state }, lib], lib)).toEqual([]);
    // AC-LG22: the commits after the merge that the parent points at go first too.
    const again = { ...deep, state: "merged" as const, pointer: "merged_commit" as const, again: true as const };
    expect(paths([again, lib], lib)).toEqual(["lib/deep"]);
    expect(paths([{ ...again, again: undefined }, lib], lib)).toEqual([]);
    expect(paths([{ ...deep, pushed: deep.head }, lib], lib)).toEqual([]);
  });

  test("ready, all PRs open: the count, then the review wait", () => {
    expect(shape(view(multi([opened(LIB, 41), opened(MAIN, 101)], READY_OPEN)))).toEqual({
      status: "All 2 PRs are open. Waiting for Anna Lee's review. Nothing to do.",
      primary: "Go to the PR",
      more: ["Finish the task"],
      screen: "pr",
    });
  });

  test("the running steps of the rows name the repository; the one-PR route keeps the branch words", () => {
    const run = (kind: "push" | "pr", item: string) => step({ id: 60, kind, part: 7, item, state: "running", endedAt: null });
    expect(view(multi([LIB, MAIN], { steps: [run("push", "PROJ/lib")] })).status).toBe("Pushing the branch to PROJ/lib.");
    expect(view(multi([LIB, MAIN], { steps: [run("pr", "PROJ/repo")] })).status).toBe("Opening the PR in PROJ/repo.");
    expect(view(building({ steps: [run("push", "feature/ABC-12-x")] })).status).toBe("Pushing the branch.");
    const pointer = step({ id: 61, kind: "commit", part: 7, item: "pointer", state: "running", endedAt: null });
    expect(view(multi([LIB, MAIN], { ...READY_OPEN, steps: [pointer] })).status).toBe("Pointing PROJ/repo at the merged commit.");
  });

  test("blocked pre-flight: the sentence of what to fix, Try again, and Stop", () => {
    const text = "Needs you: the token cannot push to PROJ/lib. Give it Repository write in Bitbucket, then try again.";
    expect(shape(view(building({ blocked: { kind: "preflight", step: null, text } })))).toEqual({
      status: text,
      primary: "Try again",
      more: ["Stop"],
      screen: "build",
    });
  });

  test("spec.md section 6.16.7: a gone base gets Pick a base branch with its picker; a picked base waits for the update", () => {
    const text = "Needs you: develop no longer exists in PROJ/lib. Pick another base branch.";
    const gone = building({ blocked: { kind: "preflight", step: null, text, base: { taskRepo: 2, branch: "develop" } } });
    expect(shape(view(gone))).toEqual({ status: text, primary: "Pick a base branch", more: ["Try again", "Stop"], screen: "build" });
    expect(goneBase({ ...gone, repos: [{ ...REPOS[0], id: 2, project: "PROJ", repo: "lib" } as TaskRepoDto] })).toEqual({
      taskRepo: 2,
      branch: "develop",
      project: "PROJ",
      repo: "lib",
      name: "PROJ/lib",
    });
    expect(goneBase(building({ blocked: { kind: "preflight", step: null, text: "Needs you: x." } }))).toBeNull();
    // AC-WAR35: a push or a PR holds the branch.
    const held = building({ blocked: { kind: "preflight", step: null, text, base: { taskRepo: 2, branch: "develop", held: true } } });
    expect([goneBase(held), shape(view(held))]).toEqual([null, { status: text, primary: "Try again", more: ["Stop"], screen: "build" }]);
    const picked = view({ ...tellRows().ready, bases: moved(0, { changed: true }) });
    expect(picked.status).toBe(`The base branch is now ${REL}. Update the branch before the PR.`);
    expect(picked.primary?.label).toBe(`Update from ${REL}`);
    expect(picked.more.map((a) => a.label)).not.toContain("Push and open the PR as is…");
  });

  test("AC-UX1 and AC-UX3 over the new rows: one primary at most, and one sentence with a full stop", () => {
    const merged = { ...opened(LIB, 41), state: "merged" as const };
    for (const t of [
      multi([LIB, MAIN]),
      multi([{ ...LIB, state: "failed", error: "x." }, opened(MAIN, 101)], READY_OPEN),
      multi([merged, opened(MAIN, 101)], READY_OPEN),
      multi([opened(LIB, 41), opened(MAIN, 101)], READY_OPEN),
      building({ blocked: { kind: "preflight", step: null, text: "Needs you: x." } }),
    ]) {
      const v = view(t);
      expect(v.more.some((a) => a.kind === v.primary?.kind)).toBe(false);
      expect(v.status).toMatch(/^\S.*[.?]$/);
    }
  });
});

describe("the row states of Push and open PRs (spec.md section 6.16.8)", () => {
  const push = (id: number, state: TaskStepDto["state"], item = "PROJ/lib") => step({ id, kind: "push", part: 7, item, state });
  test("each state in words: Not pushed, Pushed no PR yet, Pushing, Opening the PR, PR #n open, merged, and Failed with the sentence", () => {
    // pr-texts-per-repo.md section 2.3: before the first send, a row says what the server has.
    expect(prRowLook(LIB, [], null)).toEqual({ state: "waiting", text: "Not pushed" });
    expect(prRowLook({ ...LIB, state: "pushed", pushed: LIB.head }, [], null)).toEqual({ state: "waiting", text: "Pushed, no PR yet" });
    expect(prRowLook({ ...LIB, running: "push" }, [], 5)).toEqual({ state: "running", text: "Pushing" });
    expect(prRowLook({ ...LIB, running: "pr" }, [], 5)).toEqual({ state: "running", text: "Opening the PR" });
    expect(prRowLook(opened(LIB, 41), [], null)).toEqual({ state: "open", text: "PR #41 open" });
    expect(prRowLook({ ...opened(LIB, 41), state: "merged" }, [], null)).toEqual({ state: "open", text: "PR #41 merged" });
    expect(prRowLook({ ...LIB, state: "failed", error: "Refused." }, [], null)).toEqual({ state: "failed", text: "Failed: Refused." });
    // spec.md AC-PRG42: an app end cut the push, so the server can hold the branch. A refused push has its note.
    expect(prRowLook(LIB, [push(8, "failed")], null)).toEqual({ state: "waiting", text: "Push not confirmed" });
    const refused = { ...push(8, "failed"), detail: stepDetail.parse({ notes: ["Refused."] }) };
    expect(prRowLook(LIB, [refused], null)).toEqual({ state: "waiting", text: "Not pushed" });
  });

  test("a sent row waits until a step of its repository ends after the send, so an old failure does not show again", () => {
    const old = { ...LIB, state: "failed" as const, error: "Refused." };
    // The send came after step 9. Only the old failed push of step 8 exists, and a step of another repository does not count.
    expect(prRowLook(old, [push(8, "failed"), push(10, "ok", "PROJ/repo")], 9)).toEqual({ state: "waiting", text: "Waiting" });
    expect(prRowLook(old, [push(10, "running")], 9)).toEqual({ state: "waiting", text: "Waiting" });
    // The new push failed again.
    expect(prRowLook(old, [push(10, "failed")], 9)).toEqual({ state: "failed", text: "Failed: Refused." });
    // The push passed, and the create waits.
    expect(prRowLook({ ...LIB, state: "pushed" }, [push(10, "ok")], 9)).toEqual({ state: "waiting", text: "Pushed, no PR yet" });
  });

  test("pr-texts-per-repo.md 2.3: a sent parent waits for its submodule by name; its ended step keeps the failure text", () => {
    const app = (s: TaskStepDto["state"]) => push(10, s, "PROJ/repo");
    const waiting = { ...MAIN, waits: "PROJ/lib" };
    expect(prRowLook(waiting, [push(10, "running")], 9)).toEqual({ state: "waiting", text: "Waits for PROJ/lib" });
    // Control: without a submodule that is not on the server, a sent row only waits.
    expect(prRowLook(MAIN, [push(10, "running")], 9)).toEqual({ state: "waiting", text: "Waiting" });
    const failed = { ...waiting, state: "failed" as const, error: "PROJ/repo waits, because PROJ/lib is not on the server yet." };
    expect(prRowLook(failed, [app("failed")], 9)).toEqual({
      state: "failed",
      text: "Failed: PROJ/repo waits, because PROJ/lib is not on the server yet.",
    });
  });

  test("the size of a row, the list words, the rows of a part, and the merged submodule row", () => {
    expect(rowSize(LIB)).toBe("2 files, 30 lines");
    expect(rowSize({ files: 1, lines: null })).toBe("1 file");
    expect(rowSize({ files: null, lines: null })).toBeNull();
    // pr-texts-per-repo.md section 2.2: a gitlink counts no line, so a pin-only row names its pin.
    const pin = { path: "lib", base: "1".repeat(40), head: "2".repeat(40) };
    expect(rowSize({ files: 0, lines: 0 }, [pin])).toBe("Moves the lib pin (1111111..2222222)");
    expect(rowSize({ files: 0, lines: 0 }, [pin, { ...pin, path: "other" }])).toBe(
      "Moves the lib pin (1111111..2222222) and the other pin (1111111..2222222)",
    );
    expect(rowSize({ files: 3, lines: 42 }, [pin])).toBe("3 files, 42 lines, and the lib pin");
    // Before the diff comes, a pin-only row shows no size; the counts of other rows stay.
    expect(rowSize({ files: 0, lines: 0 }, undefined)).toBeNull();
    expect(rowSize({ files: 3, lines: 42 }, undefined)).toBe("3 files, 42 lines");
    // A row with no pin keeps its counts.
    expect(rowSize({ files: 0, lines: 0 }, [])).toBe("0 files, 0 lines");
    expect(listText(["A"])).toBe("A");
    expect(listText(["A", "B"])).toBe("A and B");
    expect(listText(["A", "B", "C"])).toBe("A, B, and C");
    expect(partRows({ prs: [LIB, { ...MAIN, part: 8 }] }, { id: 7 })).toEqual([LIB]);
    expect(partRows({ prs: [LIB] }, null)).toEqual([]);
    expect(pointerRow([{ ...opened(LIB, 41), state: "merged" }, opened(MAIN, 101)])?.taskRepo).toBe(2);
    expect(pointerRow([{ ...opened(LIB, 41), state: "merged", pointer: "merged_commit" }])).toBeNull();
  });

  test("NO_MERGE is a part of the 409 sentence of the pointer route, and of no other sentence of that route", () => {
    expect(noMergeText("PROJ/repo", "main", "PROJ/lib")).toContain(NO_MERGE);
    expect("The PROJ/lib PR is not merged yet.").not.toContain(NO_MERGE);
  });
});

describe("the repositories of the plan screen (spec.md sections 6.16.3 and 6.16.5, AC-B33, AC-B44)", () => {
  test("the task repositories with their access and role; a proposal shows apart; a skipped row is no repository of the task", () => {
    const t = task({ repos: REPOS });
    expect(inTask(t).map((r) => [repoName(r), roleText(r), ACCESS_TEXT[r.access], r.reason])).toEqual([
      ["PROJ/repo", "Main repository", "Can change", null],
      ["PROJ/lib", "Submodule at lib", "Can change", null],
      ["vendor", "Submodule at vendor", "Not available", "It comes from another server."],
    ]);
    expect(proposals(t).map((r) => [repoName(r), r.proposalReason])).toEqual([["PROJ/client", "The client calls the changed API."]]);
    expect(showRepos(t)).toBe(true);
    // One repository and no proposal keep the one base picker of the branch section.
    expect(showRepos(task({ repos: [REPOS[0] as TaskRepoDto] }))).toBe(false);
    expect(showRepos(task({ repos: [REPOS[0] as TaskRepoDto, REPOS[3] as TaskRepoDto] }))).toBe(true);
    // An added repository after Add is in the task.
    const added = repoRow({ id: 4, role: "added", repo: "client", proposal: "added", baseBranch: "main" });
    expect(roleText(added)).toBe("Added repository");
    expect(inTask(task({ repos: [REPOS[0] as TaskRepoDto, added] }))).toHaveLength(2);
  });

  test("the approval sends the base of each repository that the task changes; the main base is the task target", () => {
    expect(basePicks(task({ repos: REPOS, targetBranch: "release/2.1" }))).toEqual([
      { taskRepo: 1, branch: "release/2.1" },
      { taskRepo: 2, branch: "develop" },
    ]);
    // A task made before its rows has the main row 0, which the route does not take.
    expect(basePicks(task({ repos: [repoRow({ id: 0, role: "main" })] }))).toEqual([]);
  });

  test("the plan sentence says that each changed repository gets its own PR", () => {
    expect(planSentence(task({ state: "spec_draft", plan: PLAN, estimate: ESTIMATE, repos: REPOS }))).toBe(
      "The plan is ready: small, 1 PR per changed repository, about 80 changed lines.",
    );
    expect(planSentence(task({ state: "spec_draft", plan: PLAN, estimate: ESTIMATE, repos: [REPOS[0] as TaskRepoDto] }))).toBe(
      "The plan is ready: small, 1 PR, about 80 changed lines.",
    );
  });
});

describe("the repository of the Build form (spec.md section 6.12)", () => {
  test("known repositories come first and sorted, then the listed ones, each key once; the search ignores case and caps the list", () => {
    const all = repoChoices(
      [
        { project: "PROJ", repo: "zeta" },
        { project: "PROJ", repo: "alpha" },
        { project: "PROJ", repo: "zeta" },
      ],
      [
        { project: "PROJ", repo: "alpha" },
        { project: "OTHER", repo: "beta" },
      ],
    );
    expect(all.map((r) => r.key)).toEqual(["PROJ/alpha", "PROJ/zeta", "OTHER/beta"]);
    expect(repoMatches(all, " other/B ").items.map((r) => r.key)).toEqual(["OTHER/beta"]);
    expect(repoMatches(all, "")).toEqual({ items: all, more: 0 });
    const many = repoChoices(
      [],
      Array.from({ length: REPOS_SHOWN + 3 }, (_, i) => ({ project: "P", repo: `r${i}` })),
    );
    const m = repoMatches(many, "p/r");
    expect([m.items.length, m.more]).toEqual([REPOS_SHOWN, 3]);
  });
});

// ---------- Sub-tasks (spec.md section 6.20, WP-ST6) ----------

const SUB_OPTS = { runner: R, forge: "Forge", tracker: "Tracker", now: NOW };
const sub = (key: string, o: Partial<SubtaskDto> = {}): SubtaskDto => ({
  key,
  summary: `Summary of ${key}`,
  status: "To Do",
  category: "new",
  statusAt: NOW,
  links: [],
  found: [],
  parts: [],
  attachments: [],
  added: null,
  removed: null,
  ...o,
});
// The parent ABC-10 with ABC-11 done in the tracker, ABC-12 as a tracked PR, and ABC-13 and ABC-14 built by the app.
function subTask(parts: TaskPartDto[], o: Partial<TaskDto> = {}): TaskDto {
  return task({
    key: "ABC-10",
    title: "Split the cache work",
    state: "implementing",
    size: "small",
    parts,
    subtasks: [
      sub("ABC-11", { status: "Done", category: "done" }),
      sub("ABC-12", { status: "In Review", category: "indeterminate" }),
      sub("ABC-13"),
      sub("ABC-14"),
    ],
    ...o,
  });
}
const p12 = (o: Partial<TaskPartDto> = {}) =>
  part({ id: 12, ord: 1, keys: ["ABC-12"], state: "pr_open", adopted: true, remotePr: 41, waiting: ["Anna"], ...o });
const p13 = (o: Partial<TaskPartDto> = {}) =>
  part({ id: 13, ord: 2, keys: ["ABC-13"], branch: "feature/ABC-13-flush", start: "base", ...o });
const p14 = (o: Partial<TaskPartDto> = {}) =>
  part({ id: 14, ord: 3, keys: ["ABC-14"], branch: "feature/ABC-14-measure", state: "planned", start: "base", head: null, ...o });

describe("sub-task rows: one sentence and one actor (spec.md section 6.20.13)", () => {
  test("the rows follow the tracker order, name the part k of n, and give the actor and the row action", () => {
    const t = subTask([
      p12(),
      p13({ state: "implementing" }),
      p14({ start: "stack", after: 12, wait: "Waits for a review of ABC-12.", waitKind: "review" }),
    ]);
    const rows = subtaskRows(t, SUB_OPTS);
    expect(rows.map((r) => [r.label, r.text, r.actor, r.action?.kind ?? null])).toEqual([
      ["ABC-11", "Done in Tracker.", "No one", null],
      ["ABC-12 (1 of 3)", "In review outside the app: PR #41.", "Anna", "go-pr"],
      ["ABC-13 (2 of 3)", "Claude builds it.", "Claude", null],
      ["ABC-14 (3 of 3)", "Waits for a review of ABC-12.", "Anna", "start-now"],
    ]);
    expect(partLabel(t, p13())).toBe("ABC-13 (2 of 3)");
  });

  test("an approved part names a failed or running build of its PR; the spec PR reads no build", () => {
    const at = (state: BuildDto["state"], o: Partial<TaskPartDto> = {}) => {
      const counts = { successful: 1, inProgress: 0, failed: 0, cancelled: 0, unknown: 0 };
      const build: BuildDto = { head: "a".repeat(40), state, counts, builds: null, readAt: 1 };
      return subtaskRows(subTask([p12(), p13({ state: "approved", remotePr: 52, build, ...o })]), SUB_OPTS).find((r) => r.part?.id === 13)
        ?.text;
    };
    expect(at("failed")).toBe("Approved. A build failed. Waits for the merge.");
    expect(at("running")).toBe("Approved. A build runs. Waits for the merge.");
    expect(at("passed")).toBe("Approved. Waits for the merge.");
    expect(at("failed", { kind: "spec" })).toBe("Approved. Waits for the merge.");
  });

  test("each part state has one sentence and one actor", () => {
    const cases: [Partial<TaskPartDto>, string, string][] = [
      [{ state: "self_reviewed" }, "Ready. Push it and open its PR.", "You"],
      [{ state: "pr_open", remotePr: 52, waiting: ["Anna"] }, "In review by Anna.", "Anna"],
      [{ state: "changes_requested", remotePr: 52, waiting: ["Anna"] }, "Anna asks for changes.", "You"],
      [{ state: "approved", remotePr: 52 }, "Approved. Waits for the merge.", "The merger"],
      [{ state: "merged", remotePr: 52 }, "Merged.", "No one"],
      [{ state: "declined", remotePr: 52 }, "Declined.", "You"],
      [{ state: "abandoned" }, "Dropped.", "No one"],
      [
        { state: "planned", head: null, wait: "Waits: 3 PRs of this task are open, your limit." },
        "Waits: 3 PRs of this task are open, your limit.",
        "Reviewers",
      ],
      [
        { state: "pr_open", remotePr: 52, pushed: "c".repeat(40), lower: { key: "ABC-12", how: "merge" } },
        "ABC-12 merged. Move ABC-13 to main.",
        "You",
      ],
    ];
    for (const [o, text, actor] of cases) {
      const row = subtaskRows(subTask([p12(), p13(o)]), SUB_OPTS).find((r) => r.part?.id === 13);
      expect([row?.text, row?.actor]).toEqual([text, actor]);
    }
  });

  test("a planned part that waits for a merge names the reviewers of the lower part; done and removed sub-tasks offer Drop", () => {
    const merge = subtaskRows(subTask([p12(), p14({ start: "merge", after: 12, wait: "Waits for ABC-12 to merge." })]), SUB_OPTS);
    expect(merge.find((r) => r.part?.id === 14)).toMatchObject({ text: "Waits for ABC-12 to merge.", actor: "Anna", action: null });
    const t = subTask([p14()]);
    const done = { ...t, subtasks: (t.subtasks ?? []).map((s) => (s.key === "ABC-14" ? { ...s, category: "done" as const } : s)) };
    expect(subtaskRows(done, SUB_OPTS).find((r) => r.part?.id === 14)).toMatchObject({
      text: "Done in Tracker.",
      action: { kind: "drop" },
    });
  });

  test("a sub-task without a part says why; a new key and a planned-no-PR key get their own sentence", () => {
    const t = subTask([p13({ state: "implementing" })], {
      subtasks: [sub("ABC-13"), sub("ABC-14"), sub("ABC-17", { added: NOW })],
    });
    expect(subtaskRows(t, SUB_OPTS).map((r) => r.text)).toEqual([
      "Claude builds it.",
      "Claude planned no PR for ABC-14.",
      "ABC-17 is new in Tracker.",
    ]);
  });

  test("spec.md section 6.20.14: a new key offers Add to plan, a removed planned key offers Drop, and a changed plan waits for its approval", () => {
    const t = subTask([p13({ state: "implementing" }), p14()], {
      subtasks: [sub("ABC-13"), sub("ABC-14", { removed: NOW }), sub("ABC-17", { added: NOW })],
    });
    const rows = subtaskRows(t, SUB_OPTS);
    expect(rows.map((r) => [r.key, r.text, r.actor, r.action?.kind ?? null, r.action?.label ?? null])).toEqual([
      ["ABC-13", "Claude builds it.", "Claude", null, null],
      ["ABC-14", "Removed in Tracker.", "You", "drop", "Drop"],
      ["ABC-17", "ABC-17 is new in Tracker.", "You", "add-plan", "Add to plan"],
    ]);
    const start = {
      n: 4,
      keys: ["ABC-17"],
      start: "base" as const,
      after: null,
      reason: "",
      skip: false,
      title: "Add the probe",
      lines: 120,
    };
    const adding = { ...t, plan: { ...PLAN, approved: true, adding: true, starts: [start] } };
    expect(subtaskRows(adding, SUB_OPTS).find((r) => r.key === "ABC-17")).toMatchObject({
      text: "Claude planned ABC-17. Approve the changed plan.",
      action: null,
    });
    const v = subtaskView(adding, null, SUB_OPTS);
    expect([v.status, v.primary?.label, v.screen]).toEqual([
      "The changed plan is ready: 1 new sub-task, about 120 changed lines.",
      "Approve the changed plan",
      "plan",
    ]);
    expect(addPlanSentence({ ...adding, plan: { ...adding.plan, starts: [] } })).toBe(
      "The changed plan adds no sub-task. Approve it to close it.",
    );
  });

  test("the row hints say what does not fit and the parent hint comes when every part merged", () => {
    const t = subTask([p12({ adopted: false }), p13({ state: "merged", remotePr: 52 })]);
    const open = {
      ...t,
      subtasks: (t.subtasks ?? []).map((s) => (s.key === "ABC-12" ? { ...s, status: "To Do", category: "new" as const } : s)),
    };
    const rows = subtaskRows(open, SUB_OPTS);
    expect(rows.find((r) => r.part?.id === 12)?.hint).toBe("Tracker says To Do, but the PR is open.");
    expect(rows.find((r) => r.part?.id === 13)?.hint).toBe("The PR merged. Tracker says To Do.");
    expect(parentHint(t, "Tracker")).toBeNull();
    const all = subTask([p12({ state: "merged" }), p13({ state: "merged" }), p14({ state: "abandoned" })], { issueStatus: "In Progress" });
    expect(parentHint(all, "Tracker")).toBe("All sub-tasks merged. Tracker says In Progress for ABC-10.");
  });
});

describe("the focused sub-task and its one primary button (spec.md sections 6.20.10 and 6.20.13, AC-UX1)", () => {
  test("the default focus takes the first match of the spec order", () => {
    const building = p13({ state: "implementing" });
    const ready = p14({ state: "self_reviewed", head: "d".repeat(40) });
    expect(defaultFocus(subTask([p12(), building, ready]))?.id).toBe(14);
    expect(defaultFocus(subTask([p12(), building, p14()]))?.id).toBe(13);
    expect(defaultFocus(subTask([p12(), p13({ state: "pr_open", remotePr: 52 }), p14()]))?.id).toBe(12);
    const blocked = { kind: "red" as const, step: null, text: "Tests stay red.", part: 13 };
    expect(defaultFocus(subTask([p12(), building, ready], { blocked }))?.id).toBe(13);
    const moved = p13({
      state: "pr_open",
      remotePr: 52,
      bases: [{ taskRepo: 1, branch: "main", newCommits: 2, conflicted: false, changed: false }],
    });
    expect(defaultFocus(subTask([p12(), moved, p14({ state: "implementing" })]))?.id).toBe(13);
    const lower = p13({ state: "pr_open", remotePr: 52, lower: { key: "ABC-12", how: "merge" } });
    expect(defaultFocus(subTask([p12({ state: "merged" }), lower, p14({ state: "implementing" })]))?.id).toBe(13);
  });

  test("the lower part merged: a merge commit moves at once, a squash updates first, a pushed update pushes and moves", () => {
    const moved = [{ taskRepo: 1, branch: "main", newCommits: 2, conflicted: false, changed: false }];
    const base = { state: "pr_open" as const, remotePr: 52, pushed: "a".repeat(40) };
    const at = (o: Partial<TaskPartDto>) => {
      const p = p13({ ...base, ...o });
      return subtaskView(subTask([p12({ state: "merged" }), p]), p, SUB_OPTS);
    };
    const merge = at({ lower: { key: "ABC-12", how: "merge" }, bases: moved });
    expect([merge.status, merge.primary]).toEqual([
      "ABC-12 merged. ABC-13 must point to main now.",
      { kind: "move", label: "Move ABC-13 to main" },
    ]);
    expect(merge.detail).toBe("ABC-12 merged with a merge commit, so ABC-13 needs no git work.");
    const squash = at({ lower: { key: "ABC-12", how: "squash" }, bases: moved });
    expect([squash.status, squash.primary?.kind]).toEqual(["ABC-12 merged. Update ABC-13 from main first.", "update"]);
    const other = at({ lower: { key: "ABC-12", how: "other" }, bases: moved });
    expect(other.detail).toBe("Forge merged ABC-12 in a way that the app cannot match. The update merges main, and conflicts can come up.");
    const updated = at({ lower: { key: "ABC-12", how: "squash" }, head: "e".repeat(40) });
    expect([updated.status, updated.primary]).toEqual([
      "ABC-13 is up to date with main. Push it and move its PR to main.",
      { kind: "push-move", label: "Push and move to main" },
    ]);
    // A part without a PR moves in the app only, then opens its PR.
    const unpushed = at({ state: "self_reviewed", remotePr: null, pushed: null, lower: { key: "ABC-12", how: "squash" } });
    expect(unpushed.primary?.kind).toBe("move");
  });

  test("new commits after the push get Push to <branch>; a tracked PR gets Go to the PR; a planned part has no primary", () => {
    const pushed = p13({ state: "pr_open", remotePr: 52, pushed: "c".repeat(40) });
    const v = subtaskView(subTask([p12(), pushed]), pushed, SUB_OPTS);
    expect([v.status, v.primary]).toEqual([
      "ABC-13 (2 of 2) has new commits that are not on the server yet.",
      { kind: "push", label: "Push to feature/ABC-13-flush" },
    ]);
    // build-record.md section 15.6: with several PRs, the replies of each PR go with the push.
    const on = (pr: number, repo: string) =>
      prComments({
        pr,
        repo,
        prId: pr,
        groups: [{ key: `${pr}:t9`, n: 1, threads: [thread(9, { state: "ready", draft: draft({ body: "Fixed." }) })] }],
      });
    const several = { ...pushed, comments: [on(4, "lib"), on(5, "app")] };
    const post = subtaskView(subTask([p12(), several]), several, SUB_OPTS);
    expect([post.status, post.primary?.label]).toEqual([
      "ABC-13 (2 of 2) has new commits that are not on the server yet. 2 replies wait.",
      "Push and post 2 replies",
    ]);
    const tracked = subtaskView(subTask([p12(), pushed]), p12(), SUB_OPTS);
    expect([tracked.status, tracked.primary?.kind]).toEqual(["ABC-12 (1 of 2): In review outside the app: PR #41.", "go-pr"]);
    const waits = p14({ start: "stack", after: 12, wait: "Waits for a review of ABC-12.", waitKind: "review" });
    const planned = subtaskView(subTask([p12(), waits]), waits, SUB_OPTS);
    expect([planned.status, planned.primary, planned.more.map((a) => a.kind)]).toEqual([
      "ABC-14 (2 of 2): Waits for a review of ABC-12.",
      null,
      ["start-now", "drop", "tracker-move", "tracker-read"],
    ]);
  });

  test("a ready part opens its PR under its own name; the More menu keeps the tracker actions and no task Close", () => {
    const ready = p13({ state: "self_reviewed" });
    const v = subtaskView(subTask([p12(), ready]), ready, SUB_OPTS);
    expect([v.status, v.primary]).toEqual(["ABC-13 (2 of 2) is ready: 80 lines.", { kind: "open-pr", label: "Push and open the PR…" }]);
    expect(v.more.map((a) => a.label)).toEqual(["Show the diff", "Start this part again", "Move in Tracker…", "Read Tracker again"]);
    expect(v.more[1]).toEqual({ kind: "restart", label: "Start this part again", part: 13 });
  });

  test("a part in review while another part builds: its own sentence and Go to the PR, not the build of the other part", () => {
    const review = p13({ state: "pr_open", remotePr: 52, pushed: "a".repeat(40), waiting: ["Anna"] });
    const t = subTask([p12(), review, p14({ state: "implementing", head: "f".repeat(40) })], { working: true });
    const v = subtaskView(t, review, SUB_OPTS);
    expect([v.status, v.primary?.kind, v.running]).toEqual(["ABC-13 (2 of 3): In review by Anna.", "go-pr", false]);
    expect(subtaskView(t, null, SUB_OPTS).status).toBe("Claude builds ABC-14 (3 of 3).");
  });

  test("AC-LG13, AC-LG14: a wait for another repository shows no Start now; the stored old reason shows Continue", () => {
    for (const [waitKind, actor] of [
      ["open", "Reviewers"],
      ["declined", "You"],
      ["pointer", "You"],
    ] as const) {
      const waits = p14({ start: "stack", after: 13, wait: "Waits.", waitKind });
      const t = subTask([p13({ state: "pr_open", remotePr: 52, waiting: ["Anna"] }), waits]);
      expect(subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 14)).toMatchObject({ text: "Waits.", actor, action: null });
      const v = subtaskView(t, waits, SUB_OPTS);
      const go = actor === "You" ? { kind: "go-part" as const, label: "Go to ABC-13 (1 of 2)", part: 13 } : null;
      expect([v.primary, v.needsYou, v.more.some((a) => a.kind === "start-now")]).toEqual([go, actor === "You", false]);
    }
    const text = "Needs you: ABC-14 builds on ABC-13, which also changes PROJ/lib. Let ABC-14 wait for the merge of ABC-13.";
    const t = subTask([p13({ state: "pr_open", remotePr: 52 }), p14({ start: "stack", after: 13 })], {
      blocked: { kind: "error", step: null, text, part: 14 },
    });
    const v = subtaskView(t, null, SUB_OPTS);
    expect([v.status, v.primary]).toEqual([text, { kind: "resume", label: "Continue" }]);
  });

  test("AC-LG19: a declined PR of another repository is a wait of the user while a part above did not start", () => {
    const prs = [{ ...opened(LIB, 7), state: "declined" as const }, opened(MAIN, 52)].map((r) => ({ ...r, part: 13 }));
    for (const state of ["pr_open", "approved"] as const) {
      const lower = p13({ state, remotePr: 52, pushed: "a".repeat(40) });
      const waits = p14({ start: "stack", after: 13, wait: "Waits.", waitKind: "declined" });
      const t = subTask([lower, waits], { prs });
      const text = "The PR of PROJ/lib was declined. Reopen it, or tell Claude to take its change back.";
      expect(subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 13)).toMatchObject({ text, actor: "You", action: { kind: "tell" } });
      const v = subtaskView(t, null, SUB_OPTS);
      expect([v.status, v.primary?.kind, v.needsYou]).toEqual([`ABC-13 (1 of 2): ${text.replace("The", "the")}`, "tell", true]);
      // Without a part that waits, nothing changes.
      expect(subtaskView(subTask([lower], { prs }), lower, SUB_OPTS).needsYou).toBe(false);
    }
  });

  test("AC-UX1: every part state has at most one primary action", () => {
    const states: Partial<TaskPartDto>[] = [
      { state: "planned", head: null },
      { state: "implementing" },
      { state: "self_reviewed" },
      { state: "pr_open", remotePr: 52 },
      { state: "changes_requested", remotePr: 52 },
      { state: "approved", remotePr: 52 },
      { state: "merged", remotePr: 52 },
      { state: "declined", remotePr: 52 },
      { state: "abandoned" },
    ];
    for (const o of states) {
      const p = p13(o);
      const v = subtaskView(subTask([p12(), p]), p, SUB_OPTS);
      expect(v.more.some((a) => a.kind === v.primary?.kind)).toBe(false);
      expect(typeof v.status).toBe("string");
    }
  });
});

// docs/plans/review-v2/spec.md section 6.25.6 (AC-B156): parts 13 and 14 build at the same time. Part 13 holds the first reason, and the
// question of part 14 waits in its row.
describe("reasons of parts that build at the same time (spec.md section 6.25.6, AC-B156)", () => {
  const ask13 = step({ id: 5, kind: "implement", part: 13 });
  const ask14 = step({ id: 6, kind: "implement", part: 14 });
  const first = { kind: "question" as const, step: 5, text: "Needs you: Claude asks: Keep the old name?" };
  const waiting = { kind: "question" as const, step: 6, text: "Needs you: Claude asks: Which flag name?" };
  const questions = [
    question({ id: 1, source: "loop", round: 1, step: 5, text: "Keep the old name?" }),
    question({ id: 2, source: "loop", round: 2, step: 6, text: "Which flag name?" }),
  ];
  const both = (o: Partial<TaskDto> = {}) =>
    subTask([p13({ state: "implementing" }), p14({ state: "implementing", head: "d".repeat(40), blocked: waiting })], {
      blocked: first,
      queued: 1,
      steps: [ask14, ask13],
      questions,
      canSetup: true,
      canInstruct: false,
      ...o,
    });

  test("the sub-task list shows each reason with the actor You, in part order", () => {
    const rows = subtaskRows(both(), SUB_OPTS).filter((r) => r.part);
    expect(rows.map((r) => [r.label, r.text, r.actor])).toEqual([
      ["ABC-13 (1 of 2)", first.text, "You"],
      ["ABC-14 (2 of 2)", waiting.text, "You"],
    ]);
    // A wait for the run slot names no actor of the user.
    const slot = both({ blocked: { kind: "slot", step: 5, text: "Waiting for the other run to finish." }, queued: 0 });
    const noWait = { ...slot, parts: slot.parts.map((p) => ({ ...p, blocked: null })) };
    expect(subtaskRows(noWait, SUB_OPTS).find((r) => r.part?.id === 13)).toMatchObject({ text: "Claude builds it.", actor: R });
  });

  test("the part with the first reason answers all questions; the waiting part says whom to act on first, and its button goes there", () => {
    const t = both();
    const v13 = withSetup(t, t.parts[0] ?? null, subtaskView(t, t.parts[0] ?? null, SUB_OPTS));
    expect([v13.status, v13.primary?.kind, v13.screen]).toEqual([first.text, "send-answers", "questions"]);
    expect(openQuestions(t, "loop").map((q) => q.id)).toEqual([1, 2]);
    expect(questions.map((q) => questionPart(t, q))).toEqual(["ABC-13 (1 of 2)", "ABC-14 (2 of 2)"]);
    expect(questionPart(task({ questions }), questions[0] as TaskQuestionDto)).toBeNull();
    const p = t.parts[1] ?? null;
    const v14 = withSetup(t, p, subtaskView(t, p, SUB_OPTS));
    expect(v14).toMatchObject({
      status: waiting.text,
      detail: "Act on ABC-13 (1 of 2) first.",
      primary: { kind: "go-part", label: "Go to ABC-13 (1 of 2)", part: 13 },
      needsYou: true,
      screen: "build",
    });
    // More holds See why for its own step, "Commands of this task", and Stop. "Run setup again" is hidden.
    expect(v14.more.map((a) => a.kind)).toEqual(["see-why", "task-commands", "stop"]);
    // The Tell box shows nothing while a part waits.
    expect(tellBox({ ...t, blocked: { kind: "red", step: 5, text: "Needs you: red." }, canInstruct: true })).toBe("none");
    expect(tellBox({ ...t, blocked: { kind: "red", step: 5, text: "Needs you: red." }, canInstruct: true, queued: 0 })).toBe("open");
  });

  test("a held part with no reason waits until you act on the part of the first reason", () => {
    const t = both();
    const held = { ...t, parts: t.parts.map((p) => ({ ...p, blocked: null })), queued: 0 };
    const v = subtaskView(held, held.parts[1] ?? null, SUB_OPTS);
    expect([v.status, v.primary?.label, v.running, v.more.map((a) => a.kind)]).toEqual([
      "ABC-14 (2 of 2) waits until you act on ABC-13 (1 of 2).",
      "Go to ABC-13 (1 of 2)",
      false,
      ["stop"],
    ]);
    // A message of the part that waits behind that reason does not run.
    const send = step({ id: 90, part: 14, kind: "instruct", item: "I1", state: "waiting", run: null });
    const queued = subtaskView({ ...held, steps: [send, ...held.steps] }, held.parts[1] ?? null, SUB_OPTS);
    expect([queued.status, queued.primary, queued.running]).toEqual([v.status, v.primary, false]);
    const free = subtaskView({ ...held, blocked: null }, held.parts[1] ?? null, SUB_OPTS);
    expect(free.status).toBe("Claude builds ABC-14 (2 of 2).");
  });

  test("the Tasks row names the waiting reasons", () => {
    const { interview: _i, plan: _p, ...r } = both();
    expect(rowStatus(r)).toEqual({ text: "Needs you: a question, and 1 more", needsYou: true });
  });
});

describe("the plan of a task with sub-tasks (spec.md sections 6.20.1 and 6.20.5)", () => {
  test("the plan sentence counts the sub-tasks and the parts to build; the Build form counts by status category", () => {
    const starts = [
      { n: 1, keys: ["ABC-13"], start: "base" as const, after: null, reason: "", skip: false, title: "Flush", lines: 200 },
      { n: 2, keys: ["ABC-14"], start: "base" as const, after: null, reason: "", skip: false, title: "Measure", lines: 400 },
    ];
    const t = subTask([], { state: "spec_draft", plan: { ...PLAN, starts }, estimate: { ...ESTIMATE, lines: 600 } });
    expect(subPlanSentence(t)).toBe("The plan is ready: 4 sub-tasks, 2 to build, about 600 changed lines.");
    expect(subtaskView(t, null, SUB_OPTS).more.map((a) => a.kind)).toEqual(["edit-plan", "tracker-read", "stop"]);
    expect(subtaskCount("ABC-10", t.subtasks ?? [])).toBe("ABC-10 has 4 sub-tasks: 2 open, 1 in progress, 1 done.");
  });

  test("a cycle of picked starts gives the sentence of the server", () => {
    const live = [
      { n: 1, keys: ["ABC-13"] },
      { n: 2, keys: ["ABC-14"] },
    ];
    expect(
      startCycle(
        [
          { n: 1, start: "stack", after: "2" },
          { n: 2, start: "merge", after: "1" },
        ],
        live,
      ),
    ).toBe("ABC-13 cannot build on ABC-14, because ABC-14 builds on ABC-13.");
    expect(
      startCycle(
        [
          { n: 1, start: "base", after: null },
          { n: 2, start: "stack", after: "1" },
        ],
        live,
      ),
    ).toBeNull();
  });

  test("the PR title names the part key, a split part, or two sub-tasks", () => {
    const a = p13({ id: 20, title: "Flush first" });
    const b = p13({ id: 21, ord: 3, title: "Flush second" });
    const c = p14({ id: 22, keys: ["ABC-14", "ABC-15"], title: "Measure" });
    const t = subTask([a, b, c]);
    expect([prTitle(t, a), prTitle(t, b), prTitle(t, c)]).toEqual([
      "ABC-13 (part 1 of 2): Flush first",
      "ABC-13 (part 2 of 2): Flush second",
      "ABC-14, ABC-15: Measure",
    ]);
    expect(prTitle(task(), part())).toBe("ABC-12: Trim spaces in user names");
    // The title format of the repository applies, as the server writes it.
    const b2 = { ...t, titleFormat: "[{key}] [{part}] {title}" };
    expect([prTitle(b2, a), prTitle(b2, c)]).toEqual(["[ABC-13] [part 1 of 2] Flush first", "[ABC-14, ABC-15] Measure"]);
    expect(prTitle({ ...task(), titleFormat: "[{key}] {title}" }, part())).toBe("[ABC-12] Trim spaces in user names");
  });
});

// ---------- docs/plans/review-v2/ps5-plan.md, PS5-C1: the working rows, point questions, and the Log session groups ----------

describe("ps5-plan.md D4: the stage of a step row", () => {
  test("rowPhase maps each step kind and item", () => {
    const cases: [TaskStepDto["kind"], string | null, RowPhase | null][] = [
      ["implement", "build", "building"],
      ["tests", "P1", "building"],
      ["fix", "points", "following"],
      ["fix", "pushback", "following"],
      ["fix", "review", "judging"],
      ["fix", "critic", "judging"],
      ["fix", "checks", "fixing"],
      ["fix", "I1", "fixing"],
      ["instruct", "I1", "following"],
      ["check", "setup", "setup"],
      ["check", "base", "baseline"],
      ["check", "checks", "checking"],
      ["check", "I1", "checking"],
      ["commit", "build", "checking"],
      ["review", "critic", "critic"],
      ["review", "review", "reviewing"],
      ["update", "U1", "updating"],
      ["resolve", "U1", "resolving"],
      ["interview", null, null],
      ["spec", null, null],
      ["replan", null, null],
      ["push", null, null],
      ["pr", null, null],
      ["question", "ci", "following"],
    ];
    expect(cases.map(([kind, item]) => [kind, item, rowPhase({ kind, item })])).toEqual(cases);
  });

  // part-session.md section 9.7 invariant 8, ps4-plan.md WP-5 and WP-7: the open row that gives the stage of a part. Steps come newest
  // first, so a message that waits for the next GO comes before the run row of its part.
  test("phaseRow takes the run row of the part, not a waiting message beside it, and the resolve or check row of an update", () => {
    const at = (id: number, kind: TaskStepDto["kind"], state: TaskStepDto["state"], item: string | null, p = 7) =>
      step({ id, kind, state, item, part: p, endedAt: null });
    const message = at(9, "instruct", "waiting", "I1");
    const build = at(8, "implement", "running", "build");
    const cases: [TaskStepDto[], number | undefined, number | null][] = [
      [[message, build], 7, 8],
      // The run row waits for the run slot beside the message.
      [[message, at(8, "fix", "waiting", "checks")], 7, 8],
      // A message alone is the follow-up that GO runs next, or that waits for the run slot.
      [[message], 7, 9],
      [[at(9, "instruct", "running", "I1")], 7, 9],
      [[at(11, "resolve", "running", "U1"), at(10, "update", "running", "U1")], 7, 11],
      [[at(12, "check", "running", "U1"), at(10, "update", "running", "U1")], 7, 12],
      [[at(10, "update", "running", "U1")], 7, 10],
      [[message, at(10, "update", "running", "U1")], 7, 10],
      // Ended rows and rows of other parts give no stage.
      [[at(13, "implement", "running", "build", 8), at(8, "implement", "ok", "build")], 7, null],
      [[message, at(13, "implement", "running", "build", 8)], undefined, 13],
      [[], 7, null],
    ];
    expect(cases.map(([steps, p, want]) => [p, want, phaseRow(steps, p)?.id ?? null])).toEqual(cases.map(([, p, want]) => [p, want, want]));
    expect(rowPhase(phaseRow([message, build], 7) as TaskStepDto)).toBe("building");
  });
});

// ps5-plan.md section 3 (AC-B368, AC-B380): the status of a working row follows the stage of the open row of its part. The count of
// done tasks and the try and round counts need stored facts (PS5-S1), so the sentences have no count yet.
describe("ps5-plan.md section 3: the working rows", () => {
  const open = (kind: TaskStepDto["kind"], item: string | null, part = 7, id = 9) =>
    step({ id, kind, part, item, state: "running", endedAt: null });
  const HOLD = ["Hold", "Stop"];

  test("one part: each stage has its sentence for your change; Hold only on building, fixing, and judging", () => {
    const rows: [TaskStepDto["kind"], string, string, string[]][] = [
      ["implement", "build", "Claude builds your change.", HOLD],
      ["check", "checks", "The app runs the checks of your change.", ["Stop"]],
      ["commit", "build", "The app runs the checks of your change.", ["Stop"]],
      ["fix", "checks", "Claude fixes the checks of your change.", HOLD],
      ["review", "review", "A second Claude run reviews your change.", ["Stop"]],
      ["review", "critic", "A second Claude run reviews your change.", ["Stop"]],
      ["fix", "review", "Claude works on the review points of your change.", HOLD],
      ["fix", "points", "Claude fixes the listed points of your change.", ["Stop"]],
      ["fix", "pushback", "Claude fixes the review points that you chose to fix for your change.", ["Stop"]],
      ["check", "setup", "The app runs the setup commands of your change.", ["Stop"]],
      ["check", "base", "The app runs the checks on the base of your change.", ["Stop"]],
    ];
    expect(
      rows.map(([kind, item]) => {
        const v = view(building({ steps: [open(kind, item)] }));
        return [kind, item, v.status, v.more.map((a) => a.label)];
      }),
    ).toEqual(rows);
  });

  // ps4-plan.md WP-7: a message that waits for the next GO sits beside the run row of its part, and it is newer.
  test("one part: a waiting message beside the build run row keeps the building sentence and Hold", () => {
    const message = step({ id: 10, kind: "instruct", part: 7, item: "I1", state: "waiting", endedAt: null });
    const v = view(building({ steps: [message, open("implement", "build")] }));
    expect([v.status, v.more.map((a) => a.label)]).toEqual(["Claude builds your change.", HOLD]);
  });

  test("one part: other steps keep their sentence, and the pointer commit is no check", () => {
    const at = (s: TaskStepDto) => view(building({ steps: [s] })).status;
    expect(at(open("commit", "pointer"))).toBe("Pointing PROJ/repo at the merged commit.");
    expect(at(open("push", null))).toBe("Pushing the branch.");
    expect(at(open("pr", null))).toBe("Opening the PR.");
  });

  test("several parts: the sentence names part k", () => {
    const two = (kind: TaskStepDto["kind"], item: string) =>
      view(building({ parts: [part({ id: 6, state: "self_reviewed" }), part({ id: 7, ord: 2 })], steps: [open(kind, item)] })).status;
    expect(two("implement", "build")).toBe("Claude builds part 2.");
    expect(two("check", "checks")).toBe("The app runs the checks of part 2.");
    expect(two("fix", "checks")).toBe("Claude fixes the checks of part 2.");
    expect(two("fix", "review")).toBe("Claude works on the review points of part 2.");
    expect(two("review", "review")).toBe("A second Claude run reviews part 2.");
    expect(two("check", "setup")).toBe("The app runs the setup commands of part 2.");
  });

  test("sub-tasks: the view names the part label, and each row gives the short text and who acts", () => {
    const at = (kind: TaskStepDto["kind"], item: string) =>
      subTask([p12(), p13({ state: "implementing" })], { steps: [open(kind, item, 13)] });
    expect(subtaskView(at("fix", "review"), null, SUB_OPTS).status).toBe("Claude works on the review points of ABC-13 (2 of 2).");
    expect(subtaskView(at("implement", "build"), null, SUB_OPTS).status).toBe("Claude builds ABC-13 (2 of 2).");
    const rows: [TaskStepDto["kind"], string, string, string][] = [
      ["implement", "build", "Claude builds it.", R],
      ["check", "checks", "The app runs the checks.", "The app"],
      ["fix", "checks", "Claude fixes the checks.", R],
      ["review", "review", "A second Claude run reviews it.", R],
      ["fix", "review", "Claude works on the review points.", R],
      ["instruct", "I1", "Claude works on your instructions.", R],
      ["check", "setup", "The app runs the setup commands.", "The app"],
    ];
    expect(
      rows.map(([kind, item]) => {
        const row = subtaskRows(at(kind, item), SUB_OPTS).find((r) => r.part?.id === 13);
        return [kind, item, row?.text, row?.actor];
      }),
    ).toEqual(rows);
  });

  test("sub-tasks: two parts build at once, and each part shows the stage of its own row", () => {
    const t = subTask([p13({ state: "implementing" }), p14({ state: "implementing", head: "d".repeat(40) })], {
      steps: [open("check", "checks", 14, 9), open("fix", "checks", 13, 8)],
    });
    expect(subtaskView(t, t.parts[0] ?? null, SUB_OPTS).status).toBe("Claude fixes the checks of ABC-13 (1 of 2).");
    expect(subtaskView(t, t.parts[1] ?? null, SUB_OPTS).status).toBe("The app runs the checks of ABC-14 (2 of 2).");
    expect(subtaskRows(t, SUB_OPTS).flatMap((r) => (r.part ? [r.text] : []))).toEqual([
      "Claude fixes the checks.",
      "The app runs the checks.",
    ]);
  });

  test("sub-tasks: a part in review or ready never takes the open row of another part as its own", () => {
    const review = p13({ state: "pr_open", remotePr: 52, pushed: "a".repeat(40), waiting: ["Anna"] });
    const other = p14({ state: "implementing", head: "f".repeat(40) });
    const t = subTask([p12(), review, other], { steps: [open("implement", "build", 14)], working: true });
    const v = subtaskView(t, review, SUB_OPTS);
    expect([v.status, v.primary?.kind, v.running]).toEqual(["ABC-13 (2 of 3): In review by Anna.", "go-pr", false]);
    const ready = p13({ state: "self_reviewed" });
    const r = subtaskView({ ...t, parts: [p12(), ready, other] }, ready, SUB_OPTS);
    expect([r.status, r.primary?.kind]).toEqual(["ABC-13 (2 of 3) is ready: 80 lines.", "open-pr"]);
  });

  test("sub-tasks: a held part row says that its work is kept", () => {
    const held = p13({ state: "implementing", blocked: { kind: "held", step: null, text: "Part 2 is held." } });
    expect(subtaskRows(subTask([p12(), held]), SUB_OPTS).find((r) => r.part?.id === 13)).toMatchObject({
      text: "On hold. Its work is kept.",
      actor: "You",
    });
  });

  test("the Plan tab badge of a working part names its stage, and never repeats the state", () => {
    const at = (p: TaskPartDto, steps: TaskStepDto[]) => stageBadge(building({ parts: [p], steps }), p);
    expect(at(part(), [open("implement", "build")])).toBeNull();
    expect(at(part(), [open("check", "checks")])).toBe("The checks run");
    expect(at(part(), [open("fix", "review")])).toBe("Review points");
    expect(at(part(), [open("review", "critic")])).toBe("Quick review");
    expect(at(part(PR_PART), [updateStep()])).toBe("Update");
    expect(at(part(), [])).toBeNull();
    expect(at(part(), [step({ id: 9, kind: "check", part: 7, item: "checks" })])).toBeNull();
  });
});

// ps5-plan.md section 4.4 (AC-B373, AC-B374): a push-back question has no recommended answer and needs an option. It can wait in
// ready, so the questions screen reads the loop questions there too.
describe("ps5-plan.md section 4.4: push-back questions", () => {
  const card = { id: 31, check: "The loop reads past the end.", reason: "The guard at line 4 stops it.", cite: "src/a.ts:4" };
  const pushback = question({ id: 5, source: "loop", point: { ...card, citeFound: true }, recommended: 0 });
  const form = (questions: TaskQuestionDto[]) =>
    renderToStaticMarkup(
      createElement(QuestionsForm, {
        task: { id: 1, key: "ABC-1", title: "Add a flag" },
        questions,
        onSend: () => {},
      }),
    );

  test("the loop questions in implementing and ready, the interview questions before the build", () => {
    expect(questionSource(building())).toBe("loop");
    expect(questionSource(building({ state: "ready" }))).toBe("loop");
    expect(questionSource(task())).toBe("interview");
    expect(questionSource(task({ state: "spec_draft" }))).toBe("interview");
  });

  test("a push-back question shows no recommended answer, no preselected option, and no Use the recommended answers", () => {
    const html = form([pushback, question({ id: 6, source: "loop" })]);
    expect(html).not.toContain("Use the recommended answers");
    expect(html.match(/Recommended/g)?.length).toBe(1);
    expect(html).not.toMatch(/id="tq-5-\d"[^>]*checked/);
    expect(html).toMatch(/id="tq-6-0"[^>]*checked/);
    // AC-PRG305: the card has the one send button, so the form has none.
    expect(form([question({ id: 6, source: "loop" })])).not.toMatch(/type="submit"|Send answers/);
  });

  test("a push-back card shows the check, the reason, and the proof; the warning only when the app did not find the proof", () => {
    const html = form([pushback]);
    expect(html).toContain("Check: The loop reads past the end.");
    expect(html).toContain("Reason: The guard at line 4 stops it.");
    expect(html).toMatch(/Proof: <code translate="no"[^>]*>src\/a\.ts:4<\/code>/);
    expect(html).not.toContain("Why it matters");
    expect(html).toMatch(/id="tq-5-0"[^>]*aria-describedby="tq-5-why"/);
    expect(html).toMatch(/<div id="tq-5-why"/);
    expect(html).not.toContain("The app did not find this place");
    const lost = form([question({ id: 5, source: "loop", point: { ...card, check: null, citeFound: false } })]);
    expect(lost).toContain("The app did not find this place in the code or the plan.");
    expect(lost).not.toContain("Check:");
  });

  test("a push-back answer needs an option, also with a note; another question takes a note alone", () => {
    expect(answersOf([pushback], { 5: { choice: null, text: "It is fine." } })).toEqual({ missing: 5 });
    expect(answersOf([pushback], { 5: { choice: 1, text: "" } })).toEqual([{ question: 5, choice: 1 }]);
    const plain = question({ id: 6 });
    expect(answersOf([plain], { 6: { choice: null, text: "Keep it short." } })).toEqual([{ question: 6, text: "Keep it short." }]);
  });
});

// Copy as Markdown and Save .md: the open questions for another session.
describe("the open questions as Markdown", () => {
  const T = { id: 1, key: "ABC-1", title: "Add a flag" };
  const card = {
    id: 31,
    check: "The loop reads past the end.",
    reason: "The guard\nat line 4 stops it.",
    cite: "src/a.ts:4",
    citeFound: false,
  };

  test("a choice question numbers its options and marks the recommended one", () => {
    const options = [
      { label: "Keep it", detail: "No test changes." },
      { label: "Drop it", detail: "" },
    ];
    const md = questionsMarkdown(T, [question({ options })]);
    expect(md).toStartWith("# Open questions: ABC-1 Add a flag\n");
    expect(md).toContain("pick one option by its number, or write your own answer.");
    expect(md).toContain(
      "## Question 1: Keep the old behavior?\n\nWhy it matters: It changes the tests.\n\n1. Keep it — No test changes. (recommended)\n2. Drop it\n",
    );
  });

  test("a push-back question shows the card lines and no recommended mark", () => {
    const md = questionsMarkdown(T, [question({ source: "loop", point: card, recommended: 0 })]);
    expect(md).toContain("- Check: The loop reads past the end.\n- Reason: The guard at line 4 stops it.\n- Proof: `src/a.ts:4`\n");
    expect(md).toContain("- The app did not find this place in the code or the plan.");
    expect(md).not.toContain("(recommended)");
    expect(md).not.toContain("Why it matters");
  });

  test("a text question asks for a written answer", () => {
    const md = questionsMarkdown(T, [question({ kind: "text", options: [], recommended: null })]);
    expect(md).toContain("This question needs a written answer.");
    expect(md).not.toMatch(/^1\. /m);
  });

  test("multi-line text stays on one line, the summary is an indented block, and the part label shows", () => {
    const q = question({ text: "Keep it?\n# Not a heading", why: "One\r\ntwo", options: [{ label: "A\nB", detail: "c\nd" }] });
    const md = questionsMarkdown(T, [q], { summary: "Line one.\n## Line two.", label: () => "Part 2: ABC-2" });
    expect(md).toContain(
      "## Question 1: Keep it? # Not a heading\n\nPart: Part 2: ABC-2\n\nWhy it matters: One two\n\n1. A B — c d (recommended)\n",
    );
    expect(md).toContain("## Summary of the task\n\n    Line one.\n    ## Line two.\n");
    expect(md).not.toMatch(/^# Not a heading/m);
  });

  test("the form shows Copy as Markdown and Save .md", () => {
    const html = renderToStaticMarkup(createElement(QuestionsForm, { task: T, questions: [question()], onSend: () => {} }));
    expect(html).toContain("Copy as Markdown");
    expect(html).toContain("Save .md");
  });
});

// ps5-plan.md section 4.10: the hint under the Tell box.
describe("ps5-plan.md section 4.10: the Tell box hint", () => {
  const html = (box: "open" | "live" | "queued" | "busy", pending = false) =>
    renderToStaticMarkup(
      createElement(TellClaude, {
        draft: { task: 1, part: 0 },
        runner: R,
        box,
        pending,
        restore: { id: 1, text: "Use works." },
        onSend: async () => {},
      }),
    );
  const sendable = (h: string) => !/<button type="submit"[^>]* disabled=""/.test(h);

  test("open: the message goes into a run of this part; busy: the send waits for the end of the run", () => {
    expect(html("open")).toContain(
      "Claude gets your message in a run of this part. The app then runs the checks and its own review. Your text never starts a push or another git action.",
    );
    expect(html("busy")).toContain("Claude or the checks are working. You can send when this run ends.");
    expect([sendable(html("open")), sendable(html("busy")), sendable(html("open", true))]).toEqual([true, false, false]);
  });

  // part-session.md section 2.9 and ps4-plan.md WP-7: a send during a session run of the part goes to it now, or waits for its end.
  test("live: Claude reads this now; queued: Claude reads this when the current run ends; both can send", () => {
    expect(html("live")).toContain("Claude reads this now.");
    expect(html("queued")).toContain("Claude reads this when the current run ends.");
    expect([sendable(html("live")), sendable(html("queued"))]).toEqual([true, true]);
  });

  test("tellBox takes live or queued from the part, and the first build has the box", () => {
    const run = step({ id: 9, kind: "implement", part: 7, item: "build", state: "running", run: 4, endedAt: null });
    const at = (instructRun: TaskPartDto["instructRun"], canInstruct: boolean) =>
      tellBox(building({ parts: [part({ instructRun })], steps: [run], working: true, canInstruct }));
    expect([at("live", true), at("queued", true), at(null, false)]).toEqual(["live", "queued", "busy"]);
    // A built part with no run of its own: a send starts a run.
    expect(tellBox(building({ parts: [part({ state: "self_reviewed" })], canInstruct: true }))).toBe("open");
    // A reason that the server refuses for a send keeps the box away, also with a live run.
    const usage = { kind: "usage" as const, step: 9, text: "x" };
    expect(tellBox(building({ parts: [part({ instructRun: "live" })], blocked: usage, canInstruct: true }))).toBe("none");
  });
});

// ps5-plan.md section 4.8 (AC-B379): a run that starts a new session opens a group for its part. Later rows of that part join it.
describe("ps5-plan.md section 4.8: the session groups of the Log tab", () => {
  const ses = (resumed: boolean, id: string, why: string | null = resumed ? null : "No transcript is kept.") =>
    stepDetail.parse({ session: { id, resumed, why, purpose: "build" } });
  const run = (id: number, part: number, kind: TaskStepDto["kind"], detail = stepDetail.parse({})) => step({ id, part, kind, detail });
  const shapeOf = (rows: ReturnType<typeof sessionRows>) =>
    rows.map((r) =>
      "rows" in r
        ? `session ${r.part}: ${r.rows.map((x) => ("send" in x ? `send ${x.send.id}` : x.step.id)).join(" ")}`
        : "send" in r
          ? `send ${r.send.id}`
          : `${r.step.id}`,
    );

  test("two parts that build at once give two groups; each group sits at its newest row", () => {
    const steps = [
      run(6, 7, "commit"),
      run(5, 8, "check"),
      run(4, 7, "fix", ses(true, "s7b")),
      run(3, 8, "implement", ses(false, "s8")),
      run(2, 7, "implement", ses(false, "s7")),
      run(1, 7, "check"),
    ];
    expect(shapeOf(sessionRows(logRows(steps)))).toEqual(["session 7: 6 4 2", "session 8: 5 3", "1"]);
  });

  test("a run with a new session starts a new group; a resumed run with a new ID stays in the group", () => {
    const steps = [
      run(5, 7, "check"),
      run(4, 7, "fix", ses(false, "s7c", "The branch moved after the last run.")),
      run(3, 7, "fix", ses(true, "s7b")),
      run(2, 7, "implement", ses(false, "s7a")),
    ];
    const rows = sessionRows(logRows(steps));
    expect(shapeOf(rows)).toEqual(["session 7: 5 4", "session 7: 3 2"]);
    const t = building({ steps });
    expect(rows.map((r) => ("rows" in r ? `${sessionTitle(t, r, R)}, ${sessionRuns(r)}` : ""))).toEqual([
      "Claude session, 1",
      "Claude session, 2",
    ]);
    expect(steps.map(sessionNote)).toEqual([
      null,
      "New session: The branch moved after the last run.",
      "Resumed",
      "New session: No transcript is kept.",
    ]);
  });

  test("the title names part k when the task has more parts", () => {
    const steps = [run(2, 8, "implement", ses(false, "s8"))];
    const t = building({ parts: [part(), part({ id: 8, ord: 2 })], steps });
    const g = sessionRows(logRows(steps))[0];
    expect(g && "rows" in g ? sessionTitle(t, g, R) : null).toBe("Claude session of part 2");
  });

  test("rows before the first session run and the rows of an old task stay top level", () => {
    const old = [run(3, 7, "commit"), run(2, 7, "implement"), run(1, 7, "check")];
    expect(shapeOf(sessionRows(logRows(old)))).toEqual(["3", "2", "1"]);
    const interview = step({ id: 1, kind: "interview" });
    expect(shapeOf(sessionRows(logRows([run(3, 7, "check"), run(2, 7, "implement", ses(false, "s")), interview])))).toEqual([
      "session 7: 3 2",
      "1",
    ]);
  });

  test("a send nests in the session group of its part, and the Tell box still finds the running send", () => {
    const steps = [
      step({ id: 5, kind: "check", part: 7, item: "I1", state: "running", endedAt: null }),
      instruct({ id: 4 }),
      run(3, 7, "fix", ses(true, "s7b")),
      run(2, 7, "implement", ses(false, "s7")),
    ];
    expect(shapeOf(sessionRows(logRows(steps)))).toEqual(["session 7: send 4 3 2"]);
    const t = building({ parts: [part({ state: "self_reviewed" })], steps, canInstruct: false });
    expect(tellBox(t)).toBe("busy");
    expect(view(t).more.map((a) => a.label)).toEqual(["Stop"]);
  });

  test("the Log tab shows a group with its title, its run count, and the session line of each run; each run stays a task item", () => {
    const steps = [run(4, 7, "check"), run(3, 7, "fix", ses(true, "s7b")), run(2, 7, "implement", ses(false, "s7")), run(1, 7, "check")];
    const html = renderToStaticMarkup(createElement(LogTab, { t: building({ steps }), runner: R, onRunLog: () => {} }));
    expect(html).toContain('<li data-session="7"');
    expect(html).toContain("Claude session</span>");
    expect(html).toContain("2 runs");
    expect(html).toContain('aria-label="Runs of this session, newest first"');
    expect(html).toContain("New session: No transcript is kept.");
    expect(html).toContain("Resumed");
    expect(html.match(/<li id="task-step-\d+" data-task-item/g)?.length).toBe(4);
  });
});

// ---------- Hold, Start again, and the usage limit (ps5-plan.md sections 3, 4.2, and 4.3) ----------

describe("ps5-plan.md section 4.2: Hold, On hold, Skip, and Start again", () => {
  const open = (kind: TaskStepDto["kind"], item: string | null, p = 7, id = 9) =>
    step({ id, kind, part: p, item, state: "running", endedAt: null });
  const acts = (v: TaskView): (string | number | null)[][] => v.more.map((a) => [a.kind, a.part ?? null]);
  const held = (p: number) => ({ kind: "held" as const, step: 9, part: p, text: `Part ${p} is on hold. Its work is kept.` });

  test("AC-B369: Hold shows only while the part builds, fixes, or judges, and acts on the part of the open row", () => {
    const hold = [
      ["hold", 7],
      ["stop", null],
    ];
    const stop = [["stop", null]];
    const rows: [TaskStepDto["kind"], string, (string | number | null)[][]][] = [
      ["implement", "build", hold],
      ["fix", "checks", hold],
      ["fix", "review", hold],
      ["fix", "critic", hold],
      ["check", "checks", stop],
      ["commit", "build", stop],
      ["review", "review", stop],
      ["review", "critic", stop],
      ["fix", "points", stop],
      ["fix", "pushback", stop],
      ["check", "setup", stop],
      ["check", "base", stop],
    ];
    expect(rows.map(([kind, item]) => [kind, item, acts(view(building({ steps: [open(kind, item)] })))])).toEqual(rows);
    // Several parts: Hold names the part of the open row.
    const two = building({
      parts: [part({ id: 6, state: "self_reviewed" }), part({ id: 7, ord: 2 })],
      steps: [open("implement", "build")],
    });
    expect(view(two).more[0]).toEqual({ kind: "hold", label: "Hold", part: 7 });
    // A send ends by itself, ready has no build, and no open row has nothing to hold.
    expect(acts(view(building({ steps: [open("fix", "I1"), instruct({ id: 4 })] })))).toEqual(stop);
    expect(acts(view(building({ state: "ready", parts: [part({ state: "self_reviewed" })], steps: [open("fix", "checks")] })))).toEqual(
      stop,
    );
    expect(view(building({ working: true })).more.map((a) => a.kind)).toEqual(["stop"]);
  });

  test("AC-B369: sub-tasks: Hold acts on the focused part, also when another part holds the first open row", () => {
    const t = subTask([p13({ state: "implementing" }), p14({ state: "implementing", head: "d".repeat(40) })], {
      steps: [open("check", "checks", 14, 9), open("fix", "checks", 13, 8)],
    });
    expect(acts(subtaskView(t, t.parts[0] ?? null, SUB_OPTS))).toEqual([
      ["hold", 13],
      ["stop", null],
    ]);
    expect(acts(subtaskView(t, t.parts[1] ?? null, SUB_OPTS)).filter(([k]) => k === "hold")).toEqual([]);
    const first = subTask([p12(), p13({ state: "implementing" })], { steps: [open("implement", "build", 13)] });
    expect(subtaskView(first, null, SUB_OPTS).more[0]).toEqual({ kind: "hold", label: "Hold", part: 13 });
  });

  test("AC-B369: On hold in a one-part task: Continue with the part, Start this part again while unpushed, and Stop", () => {
    const t = building({ parts: [part({ blocked: HELD })], steps: [open("implement", "build")] });
    const v = view(t);
    expect(shape(v)).toEqual({
      status: "Your change is on hold. Its work is kept.",
      primary: "Continue",
      more: ["Start this part again", "Stop"],
      screen: "build",
    });
    expect([v.primary, v.running, v.needsYou]).toEqual([{ kind: "continue-part", label: "Continue", part: 7 }, false, false]);
    expect(acts(v)).toEqual([
      ["restart", 7],
      ["stop", null],
    ]);
    // A push of the part or of a PR row of it: the server refuses Start again.
    const pushed = building({ parts: [part({ blocked: HELD, pushed: "a".repeat(40) })] });
    expect(view(pushed).more.map((a) => a.label)).toEqual(["Stop"]);
    const row = { ...prRow({ taskRepo: 2, repo: "lib" }), pushed: "b".repeat(40) };
    expect(view(building({ parts: [part({ blocked: HELD })], prs: [row] })).more.map((a) => a.label)).toEqual(["Stop"]);
    // ps4-plan.md section 2.6: held comes before a slot wait in t.blocked.
    const slot = building({
      parts: [part({ blocked: HELD })],
      blocked: { kind: "slot", step: 9, text: "Waiting for the other run to finish." },
    });
    expect(view(slot).status).toBe("Your change is on hold. Its work is kept.");
  });

  test("AC-B369: On hold in a task with several parts names part k", () => {
    const t = building({ parts: [part({ id: 6, state: "self_reviewed" }), part({ id: 7, ord: 2, blocked: held(7) })] });
    expect(view(t).status).toBe("Part 2 is on hold. Its work is kept.");
    expect(view(t).primary).toEqual({ kind: "continue-part", label: "Continue", part: 7 });
    expect(view(t).more.map((a) => a.kind)).toEqual(["restart", "stop"]);
  });

  test("AC-B369: On hold with sub-tasks: the part label, Skip this part, Start again while unpushed, Stop, and the tracker actions", () => {
    const p = p13({ state: "implementing", blocked: held(13) });
    const t = subTask([p12(), p], { steps: [open("implement", "build", 13)] });
    const v = subtaskView(t, p, SUB_OPTS);
    expect(shape(v)).toEqual({
      status: "ABC-13 (2 of 2) is on hold. Its work is kept.",
      primary: "Continue",
      more: ["Skip this part", "Start this part again", "Stop", "Move in Tracker…", "Read Tracker again"],
      screen: "build",
    });
    expect(acts(v).slice(0, 2)).toEqual([
      ["skip", 13],
      ["restart", 13],
    ]);
    expect(v.primary?.part).toBe(13);
    // The first reason of another part does not hide the hold.
    const other = subTask([p12(), p, p14({ state: "implementing" })], {
      blocked: { kind: "red", cause: "checks", step: 3, part: 14, text: "x." },
    });
    expect(subtaskView(other, p, SUB_OPTS).status).toBe("ABC-13 (2 of 3) is on hold. Its work is kept.");
  });

  test("AC-PRG132: a part of a task with several PRs offers Skip this part when its PR did not open, and not before", () => {
    const p = p13({ state: "self_reviewed" });
    const labels = (row: Partial<TaskPrDto>) =>
      subtaskView(
        subTask([p12(), p], { prs: [{ ...prRow({ taskRepo: 1, repo: "repo", role: "main" }), part: 13, ...row }] }),
        p,
        SUB_OPTS,
      ).more.map((a) => a.label);
    expect(labels({ state: "changed" })).not.toContain("Skip this part");
    expect(labels({ state: "failed", error: "x" })).toContain("Skip this part");
    expect(
      view(
        building({ parts: [part({ state: "self_reviewed" })], prs: [prRow({ taskRepo: 1, repo: "repo", role: "main", state: "failed" })] }),
      ).more.map((a) => a.kind),
    ).not.toContain("skip");
  });

  test("AC-B369: On hold in a stopped task: Continue resumes the part and the task, and Close the task, because Stop is refused there", () => {
    const t = building({ state: "stopped", stoppedFrom: "implementing", parts: [part({ blocked: HELD })] });
    expect(shape(view(t))).toEqual({
      status: "Your change is on hold. Its work is kept.",
      primary: "Continue",
      more: ["Start this part again", "Finish the task"],
      screen: "build",
    });
    expect(view(t).needsYou).toBe(true);
    const p = p13({ state: "implementing", blocked: held(13) });
    const s = subTask([p12(), p], { state: "stopped", stoppedFrom: "implementing" });
    expect(shape(subtaskView(s, p, SUB_OPTS))).toEqual({
      status: "ABC-13 (2 of 2) is on hold. Its work is kept.",
      primary: "Continue",
      more: ["Skip this part", "Start this part again", "Finish the task"],
      screen: "build",
    });
    // A focus on a part that is not held keeps the stopped row, because a plain Continue leaves the hold in place.
    const free = p14({ state: "implementing", head: "d".repeat(40) });
    const both = subTask([p, free], { state: "stopped", stoppedFrom: "implementing" });
    expect(subtaskView(both, free, SUB_OPTS).primary).toEqual({ kind: "resume", label: "Continue" });
    expect(subtaskView(both, p, SUB_OPTS).primary).toEqual({ kind: "continue-part", label: "Continue", part: 13 });
  });

  test("Start this part again on the Needs-you rows of REASON_EXITS RUN_ENDS and KEPT, only while unpushed and implementing", () => {
    const at = (b: Partial<NonNullable<TaskDto["blocked"]>>, o: Partial<TaskDto> = {}) =>
      view(
        building({
          blocked: { kind: "error", step: 4, text: "Needs you: x.", ...b },
          steps: [step({ id: 4, kind: "implement", part: 7 })],
          ...o,
        }),
      );
    const keys = [
      ["red", "checks"],
      ["question", "no_change"],
      ["error", "run"],
      ["error", "restart"],
      ["stuck", "stall"],
      ["stuck", "loop"],
      ["stuck", "turns"],
      ["stuck", "time"],
    ] as const;
    for (const [kind, cause] of keys) {
      const more = at({ kind, cause }).more;
      const i = more.findIndex((a) => a.kind === "restart");
      expect([kind, cause, more[i]]).toEqual([kind, cause, { kind: "restart", label: "Start this part again", part: 7 }]);
      expect(more.slice(i + 1).every((a) => a.kind === "see-why" || a.kind === "stop")).toBe(true);
      expect(at({ kind, cause }, { parts: [part({ pushed: "a".repeat(40) })] }).more.some((a) => a.kind === "restart")).toBe(false);
    }
    // ps5-plan.md section 3: See why shows when the reason names a step.
    expect(at({ kind: "unfinished" }).more.map((a) => a.kind)).toEqual(["restart", "see-why", "stop"]);
    expect(at({ kind: "unfinished", step: null }).more.map((a) => a.kind)).toEqual(["restart", "stop"]);
    expect(at({ kind: "question", cause: "no_change" }).more.map((a) => a.kind)).toEqual(["restart", "see-why", "stop"]);
    // Other reasons and an old reason with no cause get no Start again, and neither does ready.
    const others = [
      { kind: "red" },
      { kind: "red", cause: "setup" },
      { kind: "denied_path", cause: "path" },
      { kind: "question", cause: "red_before" },
      { kind: "blocker" },
    ] as const;
    for (const b of others) expect([b, at(b).more.some((a) => a.kind === "restart")]).toEqual([b, false]);
    const ready = at({ kind: "red", cause: "checks" }, { state: "ready", parts: [part({ state: "self_reviewed" })] });
    expect(ready.more.some((a) => a.kind === "restart")).toBe(false);
    // Several parts: the part of the reason.
    const two = at({ kind: "error", cause: "run" }, { parts: [part({ id: 6, state: "self_reviewed" }), part({ id: 7, ord: 2 })] });
    expect(two.more.find((a) => a.kind === "restart")?.part).toBe(7);
  });
});

describe("ps5-plan.md section 4.3: the usage limit rows", () => {
  // Local times, so no time zone moves the reset to another day.
  const T0 = new Date(2026, 10, 14, 10, 0).getTime();
  const AT = new Date(2026, 10, 14, 14, 30).getTime();
  const NEXT = new Date(2026, 10, 15, 0, 30).getTime();
  const hm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = (ms: number) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  const usage = (o: Partial<NonNullable<TaskDto["blocked"]>> = {}, t: Partial<TaskDto> = {}) =>
    building({ blocked: { kind: "usage", step: 4, text: "Needs you: the server text.", ...o }, ...t });
  const at = (t: TaskDto, now: number) => taskView(t, { runner: R, forge: "Bitbucket", now });

  test("resetText: the time on the same day, else the date and the time", () => {
    expect(resetText(AT, T0)).toBe(hm(AT));
    expect(resetText(NEXT, T0)).toBe(day(NEXT));
    expect(resetText(NEXT, T0)).not.toBe(hm(NEXT));
  });

  test("AC-B371: armed false before the reset: the time in the status and on the button, and Stop in More", () => {
    const v = at(usage({ resumeAt: AT, armed: false }), T0);
    expect(shape(v)).toEqual({
      status: `Your Claude usage limit is reached. It resets at ${hm(AT)}.`,
      primary: `Resume at ${hm(AT)}`,
      more: ["Stop"],
      screen: "build",
    });
    expect([v.primary?.kind, v.needsYou, v.running]).toEqual(["resume", true, false]);
    expect(at(usage({ resumeAt: NEXT }), T0).primary?.label).toBe(`Resume at ${day(NEXT)}`);
  });

  test("AC-B371: the label changes to Resume at the reset time with no reload, because the clock ticks while the reason waits", () => {
    const t = usage({ resumeAt: AT });
    expect(at(t, AT - 1).primary?.label).toBe(`Resume at ${hm(AT)}`);
    expect(at(t, AT).primary?.label).toBe("Resume");
    expect(at(t, AT + MIN).status).toBe(`Your Claude usage limit is reached. It resets at ${hm(AT)}.`);
    expect(ticks(t)).toBe(true);
    expect(ticks(building({ parts: [part({ blocked: { kind: "usage", step: 4, text: "x", resumeAt: AT, armed: true } })] }))).toBe(true);
    expect(ticks(building())).toBe(false);
    expect(ticks(building({ steps: [step({ id: 9, kind: "implement", part: 7, state: "running", endedAt: null })] }))).toBe(true);
  });

  test("no reset time: the first sentence only, and Resume", () => {
    expect(shape(at(usage(), T0))).toEqual({
      status: "Your Claude usage limit is reached.",
      primary: "Resume",
      more: ["Stop"],
      screen: "build",
    });
  });

  test("AC-B371: armed true: no primary, Cancel the resume and Stop; a past or absent time says now", () => {
    const v = at(usage({ resumeAt: AT, armed: true }), T0);
    expect(shape(v)).toEqual({
      status: `Claude resumes at ${hm(AT)}.`,
      primary: null,
      more: ["Cancel the resume", "Stop"],
      screen: "build",
    });
    expect([v.more[0]?.kind, v.needsYou]).toEqual(["cancel-resume", false]);
    expect(at(usage({ resumeAt: AT, armed: true }), AT).status).toBe("Claude resumes now.");
    expect(at(usage({ armed: true }), T0).status).toBe("Claude resumes now.");
  });

  test("ps5-plan.md D9: no row shows the server text of a usage reason, in ready and in the rows of a task with sub-tasks", () => {
    const ready = at(usage({ resumeAt: AT }, { state: "ready", parts: [part({ state: "self_reviewed" })] }), T0);
    expect(shape(ready)).toEqual({
      status: `Your Claude usage limit is reached. It resets at ${hm(AT)}.`,
      primary: `Resume at ${hm(AT)}`,
      more: ["Stop"],
      screen: "build",
    });
    const waits = { kind: "usage" as const, step: 6, text: "Needs you: the server text.", resumeAt: AT, armed: true };
    const t = subTask([p13({ state: "implementing" }), p14({ state: "implementing", head: "d".repeat(40), blocked: waits })], {
      blocked: { kind: "usage", step: 5, part: 13, text: "Needs you: the server text.", resumeAt: AT },
      queued: 1,
    });
    const o = { ...SUB_OPTS, now: T0 };
    expect(subtaskView(t, t.parts[0] ?? null, o).primary?.label).toBe(`Resume at ${hm(AT)}`);
    expect(subtaskView(t, t.parts[1] ?? null, o).status).toBe(`Claude resumes at ${hm(AT)}.`);
    expect(subtaskRows(t, o).flatMap((r) => (r.part ? [[r.text, r.actor]] : []))).toEqual([
      [`Your Claude usage limit is reached. It resets at ${hm(AT)}.`, "You"],
      [`Claude resumes at ${hm(AT)}.`, "The app"],
    ]);
  });
});

describe("Start again leftovers of ps4-plan.md WP-4", () => {
  const commit = (id: number, part: number, item: string) => step({ id, kind: "commit", part, item });
  const docs = { version: 1, plan: "### [ ] T1.1 Trim\n### [ ] T1.2 Test\n### [ ] T2.1 Flush\n" };

  test("the Plan tab counts no commit of a part before its newest restart mark", () => {
    const steps = [commit(9, 7, "T1.2"), commit(8, 7, "restart"), commit(7, 8, "T2.1"), commit(6, 7, "T1.1"), commit(5, 7, "restart")];
    expect(plannedTasks({ docs, steps, subtasks: null, size: "small", settings: {} }).map((x) => [x.id, x.done])).toEqual([
      ["T1.1", false],
      ["T1.2", true],
      ["T2.1", true],
    ]);
    expect(
      plannedTasks({ docs, steps: steps.filter((s) => s.item !== "restart"), subtasks: null, size: "small", settings: {} }).every(
        (x) => x.done,
      ),
    ).toBe(true);
  });

  test("task-builder-v2.md section 5.4: a task that the app moved to the checklist leaves the count", () => {
    const moved = {
      id: 1,
      part: 1,
      kind: "secret" as const,
      owner: "user" as const,
      title: "Test",
      why: "",
      host: "",
      planTask: "T1.2",
      state: "open" as const,
      by: null,
      at: null,
    };
    const tasks = plannedTasks({ docs, steps: [], subtasks: null, size: "small", settings: {}, external: [moved] });
    expect(tasks.map((x) => x.id)).toEqual(["T1.1", "T2.1"]);
  });

  test("a restart mark is a row of its own in the Log tab, with no Show the diff", () => {
    const send = instruct({ id: 5 });
    const steps = [commit(7, 7, "restart"), step({ id: 6, kind: "commit", part: 7, item: send.item }), send];
    expect(logRows(steps).map((r) => ("send" in r ? `send ${r.steps.length}` : r.step.item))).toEqual(["restart", "send 1"]);
    const html = renderToStaticMarkup(createElement(LogTab, { t: building({ steps }), runner: R, onRunLog: () => {}, onDiff: () => {} }));
    expect(html.match(/Show the diff/g)?.length).toBe(1);
  });
});

// ---------- PS5-C2b: the rest of the Task view (ps5-plan.md sections 3 and 4) ----------

describe("ps5-plan.md section 3 and AC-B367: the primary of each REASON_EXITS key", () => {
  // The web action of each exit route. The reason update keeps "Try again" on the update route, which Continue also runs (part-session.md
  // section 9.4, "Continue does").
  const KINDS: Record<string, (ActionKind | null)[]> = {
    "POST /tasks/:id/resume": ["resume", "continue-part", "repair"],
    "POST /tasks/:id/answers": ["send-answers"],
    "PUT /repos/:project/:repo/task-settings": ["time-limit"],
    "POST /tasks/:id/spec-change/:step": ["accept-change"],
    "POST /tasks/:id/allow": ["allow"],
    "POST /tasks/:id/repo-ask": ["add-repo"],
    "POST /tasks/:id/commands/:step": ["commands"],
    "POST /tasks/:id/parts/:part/skip": ["skip"],
    "POST /tasks/:id/stop": ["stop"],
  };
  const late = { name: "venv", argv: ["python"], exit: null, ms: 1, tail: "", timedOut: true, timeoutSec: 600 };
  const seeded = (key: string, more: Partial<TaskDto> = {}): TaskView => {
    const [kind, cause] = key.split("/") as [TaskBlocked["kind"], string | undefined];
    const s4 = step({ id: 4, kind: "implement", part: 7 });
    if (kind === "held") return view(building({ parts: [part({ blocked: HELD })], ...more }));
    if (kind === "usage")
      return view(building({ blocked: { kind, step: 4, text: "x", resumeAt: NOW + MIN, armed: cause === "armed" }, steps: [s4] }));
    const b = { kind, ...(cause && { cause }), step: 4, text: `Needs you: ${key}.` } as TaskBlocked;
    // spec-pr-path.md SP-4: the reason of a spec part of a medium plan for a spec PR.
    if (key === "error/plan_parts") {
      const p = part({ id: 30, ord: 0, kind: "spec", branch: "task/ABC-10-spec", state: "self_reviewed", head: "b".repeat(40) });
      const t = task({
        key: "ABC-10",
        state: "implementing",
        size: "medium",
        settings: { planReview: "spec-pr" },
        plan: { ...PLAN, approved: true },
        parts: [p],
        blocked: { ...b, part: 30 },
        steps: [{ ...s4, part: 30 }],
      });
      return subtaskView(t, p, SUB_OPTS);
    }
    const o: Partial<TaskDto> = { blocked: b, steps: [s4] };
    if (key === "question/claude") o.questions = [question({ source: "loop", step: 4 })];
    if (key === "red/setup_time" || key === "red/check_time")
      o.steps = [
        step({
          id: 4,
          kind: "check",
          part: 7,
          item: key === "red/setup_time" ? "setup" : "checks",
          state: "failed",
          detail: stepDetail.parse({ commands: [late] }),
        }),
      ];
    if (kind === "allow") o.allowAsk = { step: 4, requests: [{ pattern: "make", command: "make", reason: "It builds." }], warning: false };
    if (kind === "command") o.commandAsk = { step: 4, proposals: [{ ...PROPOSAL, stale: false }] };
    if (kind === "repo") o.repoAsk = { step: 4, repo: "PROJ/lib", why: "The parser is there." };
    if (kind === "slot") o.steps = [{ ...s4, state: "waiting", endedAt: null }];
    return view(building({ ...o, ...more }));
  };

  test("each key gives a primary that maps to its exit route, or no primary for an app exit", () => {
    const got = Object.entries(REASON_EXITS).map(([key, e]) => {
      const want: (ActionKind | null)[] = "app" in e.primary ? [null] : key === "update" ? ["update"] : (KINDS[e.primary.route] ?? []);
      return [key, want.includes(seeded(key).primary?.kind ?? null)];
    });
    expect(got).toEqual(Object.keys(REASON_EXITS).map((key) => [key, true]));
  });

  test("each exit label is a button text of the page for its key", () => {
    const button = (e: ReasonExit) =>
      !("app" in e) && !["POST /tasks/:id/parts/:part/skip-check", "POST /tasks/:id/instructions"].includes(e.route);
    const onHold = building({ size: "large", settings: { planReview: "self" }, parts: [part({ blocked: HELD })] });
    const texts = (key: string) => {
      const [kind, cause] = key.split("/") as [TaskBlocked["kind"], string | undefined];
      const b = { kind, ...(cause && { cause }), step: 4, text: "x" } as TaskBlocked;
      const views = [
        seeded(key),
        seeded(key, { state: "ready", parts: [part(PR_PART)] }),
        seeded(key, { canUndoUpdate: true }),
        ...(kind === "preflight" ? [seeded(key, { blocked: { ...b, base: { taskRepo: 1, branch: "gone" } } })] : []),
        // A reset time adds "at <time>" to the label.
        ...(key === "usage" ? [view(building({ blocked: b }))] : []),
        // "Skip this part" needs a plan with parts.
        ...(key === "held" ? [subtaskView(onHold, onHold.parts[0] as TaskPartDto, SUB_OPTS)] : []),
      ];
      return new Set(views.flatMap((v) => [v.primary, v.second, ...v.more]).map((a) => a?.label));
    };
    const wrong = Object.entries(REASON_EXITS).flatMap(([key, e]) => {
      const page = texts(key);
      return [e.primary, ...e.other].filter((x) => button(x) && !page.has(x.label)).map((x) => `${key}: ${x.label}`);
    });
    expect(wrong).toEqual([]);
    // The two exits that are no Action: the button of a red check, and the message box.
    const source = (f: string) => readFileSync(join(import.meta.dir, `../../src/web/tasks/${f}.tsx`), "utf8");
    expect(source("SkipChecks")).toContain('"Skip for this part"');
    expect(source("TellClaude")).toContain("Tell {runner}");
  });

  test("AC-B366: each seeded row has at most one primary, no primary also in More, and Stop", () => {
    for (const key of Object.keys(REASON_EXITS)) {
      const v = seeded(key);
      expect([key, v.more.some((a) => a.kind === v.primary?.kind)]).toEqual([key, false]);
      const stop = v.primary?.kind === "stop" || v.more.some((a) => a.kind === "stop");
      expect([key, stop]).toEqual([key, true]);
    }
  });

  test("the Needs-you row: Continue, then Start this part again while unpushed, See why when the reason names a step, and Stop", () => {
    const at = (key: string) => seeded(key).more.map((a) => a.kind);
    expect(at("red/checks")).toEqual(["rerun", "repair", "restart", "see-why", "stop"]);
    // task-builder-v2.md section 6.3: a check that cannot run here offers no fix run and no restart.
    expect(seeded("red/check_env").primary).toEqual({ kind: "resume", label: "Run the checks again" });
    expect(at("red/check_env")).toEqual(["repair", "see-why", "stop"]);
    expect(at("stuck/stall")).toEqual(["restart", "see-why", "stop"]);
    expect(at("denied_path/path")).toEqual(["see-why", "stop"]);
    expect(at("blocker")).toEqual(["without", "see-why", "stop"]);
    expect(at("budget/time")).toEqual(["see-why", "stop"]);
    expect(seeded("unfinished").primary).toEqual({ kind: "resume", label: "Continue" });
  });

  // fix-setup-checks.md sections 5.3 and 7: "Let Claude find a fix" per reason key, its part, and the cap.
  test("Let Claude find a fix: in More of the four red keys, the main button of red_before with Continue in More, hidden at the cap", () => {
    const fix = { kind: "repair" as const, label: "Let Claude find a fix", part: 7 };
    const all = (v: TaskView) => [v.primary, ...v.more];
    for (const key of ["red/setup", "red/setup_time", "red/check_env", "red/check_time", "red/checks"]) {
      const v = seeded(key);
      expect([key, v.more.filter((a) => a.kind === "repair")]).toEqual([key, [fix]]);
      expect([key, v.detail]).toEqual([key, null]);
    }
    const before = seeded("question/red_before");
    expect(before.primary).toEqual(fix);
    expect(before.more.map((a) => a.kind)).toEqual(["resume", "rerun", "see-why", "stop"]);
    for (const key of Object.keys(REASON_EXITS).filter((k) => !(REPAIR_REASONS as readonly string[]).includes(k)))
      expect([key, all(seeded(key)).some((a) => a?.kind === "repair")]).toEqual([key, false]);
    // A reason with no step has no check step, so the server refuses it.
    const noStep = view(building({ blocked: { kind: "red", cause: "checks", step: null, text: "x" } }));
    expect(all(noStep).some((a) => a?.kind === "repair")).toBe(false);
    // Three repair rows of the part after its restart mark hide the button. A row of the same click and a cancelled row with no run do
    // not count, and a restart mark resets the count.
    const repairRow = (id: number, o: Partial<TaskStepDto> = {}, again = false) =>
      step({
        id,
        kind: "fix",
        part: 7,
        item: "repair",
        state: "ok",
        run: id,
        detail: stepDetail.parse({
          repair: { from: "question/red_before", step: 4, before: { kind: "question", step: 4, text: "x" }, again },
        }),
        ...o,
      });
    const b = { kind: "question" as const, cause: "red_before" as const, step: 4, text: "Needs you: red before." };
    const s4 = step({ id: 4, kind: "check", part: 7, item: "checks", state: "failed" });
    const at = (rows: TaskStepDto[]) => view(building({ blocked: b, steps: [...rows, s4] }));
    expect(
      repairsOf({ steps: [repairRow(12), repairRow(11, {}, true), repairRow(10, { state: "cancelled", run: null }), repairRow(9)] }, 7),
    ).toBe(2);
    const capped = at([repairRow(12), repairRow(11), repairRow(10)]);
    expect(capped.primary).toEqual({ kind: "resume", label: "Continue: fix the checks" });
    expect(all(capped).some((a) => a?.kind === "repair")).toBe(false);
    expect(capped.detail).toBe(REPAIR_CAP_LINE);
    const mark = step({ id: 13, kind: "commit", part: 7, item: "restart" });
    expect(at([mark, repairRow(12), repairRow(11), repairRow(10)]).primary).toEqual(fix);
    expect(all(at([repairRow(12), repairRow(11), repairRow(10, {}, true)])).filter((a) => a?.kind === "repair")).toEqual([fix]);
  });

  test("red_before after a repair run: Continue names the fix run, and Let Claude find a fix moves to More; other reasons keep their buttons", () => {
    const repairRow = (o: Partial<TaskStepDto> = {}) =>
      step({
        id: 12,
        kind: "fix",
        part: 7,
        item: "repair",
        state: "ok",
        run: 12,
        detail: stepDetail.parse({ repair: { from: "question/red_before", step: 4, before: { kind: "question", step: 4, text: "x" } } }),
        ...o,
      });
    const at = (row: TaskStepDto | null, b: Partial<NonNullable<TaskDto["blocked"]>> = {}) =>
      view(
        building({
          blocked: { kind: "question", cause: "red_before", step: 4, text: "Needs you: red before.", ...b } as TaskDto["blocked"],
          steps: [...(row ? [row] : []), step({ id: 4, kind: "check", part: 7, item: "checks", state: "failed" })],
        }),
      );
    const kinds = (v: TaskView): unknown[] => [v.primary?.label, v.more.map((a) => a.kind)];
    const first = ["Let Claude find a fix", ["resume", "rerun", "see-why", "stop"]];
    const after = ["Continue: fix the checks", ["repair", "rerun", "see-why", "stop"]];
    expect(kinds(at(null))).toEqual(first);
    expect(kinds(at(repairRow()))).toEqual(after);
    expect(kinds(at(repairRow({ state: "failed" })))).toEqual(after);
    // A stop cancelled the waiting row before its run, and a repair run of another part does not count.
    expect(kinds(at(repairRow({ state: "cancelled", run: null })))).toEqual(first);
    expect(kinds(at(repairRow({ part: 8 })))).toEqual(first);
    expect(at(repairRow(), { kind: "red", cause: "checks" }).primary?.label).toBe("Continue");
    // The proposal of a repair run waits for Approve under its own reason, so its screen stays. seeded("command") covers its button.
    const proposal = at(repairRow(), { kind: "command", cause: undefined });
    expect(proposal.more.map((a) => a.kind)).toEqual(seeded("command").more.map((a) => a.kind));
    expect(proposal.primary?.label).not.toBe("Continue: fix the checks");
  });

  test("the Log tab titles a repair row Find a fix, with the cause, the quote, Claude's summary, and the put-back note", () => {
    const note = "The app put back 1 file that the run changed: README.md. 9.repair.patch holds the changes.";
    const row = step({
      id: 9,
      kind: "fix",
      part: 7,
      item: "repair",
      state: "ok",
      run: 3,
      detail: stepDetail.parse({
        summary: "The tool rl-gen is missing on this computer.",
        notes: [note],
        repair: {
          from: "red/setup",
          step: 4,
          before: { kind: "red", cause: "setup", step: 4, text: "x" },
          cause: "env",
          quote: "ERROR: rl-gen not found",
        },
      }),
    });
    const html = renderToStaticMarkup(
      createElement(LogTab, { t: building({ steps: [row] }), runner: R, onRunLog: () => {}, onDiff: () => {} }),
    );
    expect(html).toContain("Find a fix");
    expect(html).toContain("Cause: outside the code.");
    expect(html).toContain("ERROR: rl-gen not found");
    expect(html).toContain(`${R} says: The tool rl-gen is missing on this computer.`);
    expect(html).toContain(note);
    expect(html).not.toContain(">repair<");
  });
});

// fix-setup-checks.md section 7 (WP-FS5): the reason command, the proposal panel, and the Log row of the changes.
const PROPOSAL: CommandProposal = {
  id: "t",
  kind: "test",
  name: "test",
  argv: ["env", "TZ=UTC", "bun", "test", "--timeout", "20000"],
  timeoutSec: 1200,
  why: "The tests need more time on this computer.",
  old: { argv: ["bun", "test"], timeoutSec: 600 },
  decision: "open",
};

describe("command changes of a repair run (fix-setup-checks.md section 7)", () => {
  const b = { kind: "command" as const, step: 9, text: "Needs you: Claude proposes a command change." };
  const row = (o: Partial<CommandProposal> = {}) =>
    step({
      id: 9,
      kind: "fix",
      part: 7,
      item: "repair",
      state: "ok",
      run: 3,
      detail: stepDetail.parse({ proposals: [{ ...PROPOSAL, ...o }] }),
    });

  test("the reason command: Continue sends the choices, More holds See why and Stop; no form gives no primary", () => {
    const v = view(building({ blocked: b, steps: [row()], commandAsk: { step: 9, proposals: [{ ...PROPOSAL, stale: false }] } }));
    expect(v.primary).toEqual({ kind: "commands", label: "Continue" });
    expect(v.more.map((a) => a.kind)).toEqual(["see-why", "stop"]);
    expect(v.status).toBe(b.text);
    expect(v.needsYou).toBe(true);
    expect(view(building({ blocked: b, steps: [row()], commandAsk: null })).primary).toBeNull();
    expect(sendOf("commands", 7)).toBeNull();
  });

  test("argvDiff: the old line strikes the dropped items and the new line marks the added items, by the longest common list", () => {
    const d = argvDiff(["bun", "test"], ["env", "TZ=UTC", "bun", "test", "--timeout", "20000"]);
    expect(d.old).toEqual([
      { text: "bun", change: false },
      { text: "test", change: false },
    ]);
    expect(d.next.map((x) => [x.text, x.change])).toEqual([
      ["env", true],
      ["TZ=UTC", true],
      ["bun", false],
      ["test", false],
      ["--timeout", true],
      ["20000", true],
    ]);
    const swap = argvDiff(["make", "-j4", "test"], ["make", "test", "-j8"]);
    expect(swap.old.map((x) => [x.text, x.change])).toEqual([
      ["make", false],
      ["-j4", true],
      ["test", false],
    ]);
    expect(swap.next.map((x) => [x.text, x.change])).toEqual([
      ["make", false],
      ["test", false],
      ["-j8", true],
    ]);
    expect(argvDiff([], ["a"]).next).toEqual([{ text: "a", change: true }]);
  });

  test("the panel shows the old and the new list with the changed items, the time limits, the Sets lines, the reason, the scope, and no default choice", () => {
    const html = renderToStaticMarkup(
      createElement(CommandProposalForm, {
        ask: { step: 9, proposals: [{ ...PROPOSAL, stale: false }] },
        runner: R,
        repo: "PROJ/repo",
        onSend: () => {},
        onHold: () => {},
      }),
    );
    expect(html).toContain(`${R} proposes a command change.`);
    expect(html).toContain('data-argv="added"');
    expect(html.match(/data-argv="added"/g)).toHaveLength(4);
    expect(html).not.toContain('data-argv="removed"');
    expect(html).toContain("10 min, new 20 min");
    expect(html).toMatch(/Sets <code[^>]*>TZ=UTC<\/code> for this command\./);
    expect(html).toContain(`${R} says: The tests need more time on this computer.`);
    expect(html).toContain("This changes the command for this task only.");
    // task-commands.md R8: the check box starts off.
    expect(html).toMatch(/<input type="checkbox"[^>]*>Also save it for new tasks of PROJ\/repo/);
    expect(html).not.toContain("checked");
    expect(html).toContain(COMMAND_HOLD);
    // A dropped item, a new setup command, and a stale change.
    const other = renderToStaticMarkup(
      createElement(CommandProposalForm, {
        ask: {
          step: 9,
          proposals: [
            { ...PROPOSAL, argv: ["bun", "x"], timeoutSec: 600, stale: true },
            { ...PROPOSAL, id: null, kind: "setup", name: "generate", argv: ["bun", "gen"], old: null, stale: false },
          ],
        },
        runner: R,
        repo: "PROJ/repo",
        onSend: () => {},
        onHold: () => {},
      }),
    );
    expect(other).toContain(`${R} proposes 2 command changes.`);
    expect(other.match(/data-argv="removed"/g)).toHaveLength(1);
    expect(other).toContain(`The command changed since ${R} proposed it. Discard this change.`);
    expect(other).toMatch(/id="task-command-0-approve"[^>]*disabled/);
    expect(other).toContain("(new setup command)");
    expect(other).toContain("This adds the command to this task only.");
    expect(other).not.toContain("Sets ");
  });

  test("the Log row of a repair run lists each change with its decision", () => {
    const steps = [row({ decision: "approved" })];
    const html = renderToStaticMarkup(createElement(LogTab, { t: building({ steps }), runner: R, onRunLog: () => {}, onDiff: () => {} }));
    expect(html).toContain(`${R} proposed:`);
    expect(html).toContain('data-proposal-decision="approved"');
    expect(html).toContain("approved");
    expect(html).toContain("TZ=UTC");
    const open = renderToStaticMarkup(createElement(LogTab, { t: building({ steps: [row()] }), runner: R, onRunLog: () => {} }));
    expect(open).toContain("waiting for your choice");
  });
});

describe("ps5-plan.md section 4.2: the request of each action", () => {
  test("the actions that send at once map to their route and option; the confirms and forms send nothing", () => {
    expect(sendOf("resume", 7)).toEqual({ kind: "resume" });
    // AC-B375 and section 3: "Go on without these fixes" and "Leave it" are resume options.
    expect(sendOf("without", 7)).toEqual({ kind: "resume", option: "without" });
    expect(sendOf("leave", 7)).toEqual({ kind: "resume", option: "leave" });
    expect(sendOf("cancel-resume", 7)).toEqual({ kind: "resume", option: "disarm" });
    expect(sendOf("continue-part", 7)).toEqual({ kind: "resume", part: 7 });
    // AC-B376: "Run setup again" is the resume option setup with the part, not the old /parts/:part/setup route.
    expect(sendOf("setup", 7)).toEqual({ kind: "resume", option: "setup", part: 7 });
    // fix-setup-checks.md section 5.3: "Let Claude find a fix" is the resume option repair with the part.
    expect(sendOf("repair", 7)).toEqual({ kind: "resume", option: "repair", part: 7 });
    expect(sendOf("hold", 7)).toEqual({ kind: "hold", part: 7 });
    expect(sendOf("push", 7)).toEqual({ kind: "push", part: 7 });
    expect(sendOf("stop", 7)).toEqual({ kind: "stop" });
    expect(sendOf("finish", null)).toEqual({ kind: "close", as: "finished" });
    expect(sendOf("abandon", null)).toEqual({ kind: "close", as: "abandoned" });
    for (const k of ["skip", "restart", "open-pr", "change-limit", "see-why"] as const) expect([k, sendOf(k, 7)]).toEqual([k, null]);
    for (const k of ["setup", "repair", "hold", "push", "continue-part"] as const) expect([k, sendOf(k, null)]).toEqual([k, null]);
  });
});

describe("ps5-plan.md section 3 (AC-B368, AC-B380): ticks and tries", () => {
  const docs = { version: 1, plan: "### [ ] T1.1 Trim\n### [ ] T1.2 Test\n### [ ] T2.1 Flush\n" };
  const open = (kind: TaskStepDto["kind"], item: string, o: Partial<TaskStepDto> = {}) =>
    step({ id: 20, kind, part: 7, item, state: "running", endedAt: null, run: 5, ...o });
  const ticked = (id: number, p: number, kind: TaskStepDto["kind"], ids: string[], state: TaskStepDto["state"] = "ok") =>
    step({ id, kind, part: p, item: "build", state, detail: stepDetail.parse({ ticked: ids }) });

  test("the build row counts the done tasks of its part; no count when the plan lists no task", () => {
    const steps = [open("implement", "build"), ticked(8, 7, "commit", ["T1.1"]), ticked(7, 7, "implement", ["T1.2"], "cancelled")];
    expect(view(building({ docs, steps })).status).toBe("Claude builds your change: 1 of 3 tasks done.");
    expect(view(building({ steps })).status).toBe("Claude builds your change.");
    const two = building({ docs, parts: [part({ id: 6, state: "self_reviewed" }), part({ ord: 2 })], steps });
    expect(view(two).status).toBe("Claude builds part 2: 1 of 3 tasks done.");
  });

  test("fixing shows try n of N, and judging round n of N; no brackets without the stored count", () => {
    const tries = (n: number, of: number) => stepDetail.parse({ tries: { n, of } });
    expect(view(building({ steps: [open("fix", "checks", { detail: tries(1, 3) })] })).status).toBe(
      "Claude fixes the checks of your change (try 1 of 3).",
    );
    expect(view(building({ steps: [open("fix", "review", { detail: tries(2, 2) })] })).status).toBe(
      "Claude works on the review points of your change (round 2 of 2).",
    );
    expect(view(building({ steps: [open("fix", "checks")] })).status).toBe("Claude fixes the checks of your change.");
    expect(view(building({ steps: [open("fix", "critic", { detail: tries(1, 2) })] })).status).toBe(
      "Claude works on the review points of your change (round 1 of 2).",
    );
  });

  test("sub-tasks: the row text counts the tasks T<n>. of its plan part, and gives no try count", () => {
    const steps = [open("implement", "build", { part: 13 }), ticked(8, 13, "implement", ["T2.1"])];
    const t = subTask([p12(), p13({ state: "implementing" })], { docs, steps });
    expect(subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 13)?.text).toBe("Claude builds it: 1 of 1 tasks done.");
    expect(subtaskView(t, null, SUB_OPTS).status).toBe("Claude builds ABC-13 (2 of 2): 1 of 1 tasks done.");
    const fix = subTask([p12(), p13({ state: "implementing" })], {
      steps: [open("fix", "checks", { part: 13, detail: stepDetail.parse({ tries: { n: 1, of: 3 } }) })],
    });
    expect(subtaskRows(fix, SUB_OPTS).find((r) => r.part?.id === 13)?.text).toBe("Claude fixes the checks.");
    expect(subtaskView(fix, null, SUB_OPTS).status).toBe("Claude fixes the checks of ABC-13 (2 of 2) (try 1 of 3).");
  });

  test("plannedTasks: a tick of an ok commit row or run row of the part, the plan file tick, and the per-part filter", () => {
    const t = {
      docs: { ...docs, plan: `${docs.plan}### [x] T2.2 Done in the file\n` },
      subtasks: null,
      size: "large" as const,
      settings: {},
    };
    const steps = [ticked(9, 7, "fix", ["T1.2"]), ticked(8, 7, "commit", ["T1.1"]), ticked(7, 8, "implement", ["T2.1"])];
    const done = (x: ReturnType<typeof plannedTasks>) => x.filter((k) => k.done).map((k) => k.id);
    expect(done(plannedTasks({ ...t, steps }))).toEqual(["T1.1", "T1.2", "T2.1", "T2.2"]);
    // One part: the rows of another part do not tick its tasks. A task without sub-tasks lists every task of the plan.
    expect(done(plannedTasks({ ...t, steps }, { id: 7, ord: 1 }))).toEqual(["T1.1", "T1.2", "T2.2"]);
    // With sub-tasks, task_part.ord is the plan part number (tasks.ts partDocsOf).
    const sub = plannedTasks({ ...t, steps, subtasks: [] }, { id: 8, ord: 2 });
    expect(sub.map((k) => [k.id, k.done])).toEqual([
      ["T2.1", true],
      ["T2.2", true],
    ]);
    // A self-approved large plan lists the tasks of each part as sub-tasks do (self-approved-plans.md section 5.1).
    const stack = plannedTasks({ ...t, steps, settings: { planReview: "self" } }, { id: 8, ord: 2 });
    expect(stack.map((k) => k.id)).toEqual(["T2.1", "T2.2"]);
    // spec-pr-path.md section 4.1: the spec part and the code part of a medium plan for a spec PR build the whole plan.
    const review = { ...t, steps, settings: { planReview: "spec-pr" as const } };
    expect(plannedTasks({ ...review, size: "large" }, { id: 8, ord: 2 }).map((k) => k.id)).toEqual(["T2.1", "T2.2"]);
    expect(plannedTasks({ ...review, size: "large" }, { id: 6, ord: 0, kind: "spec" }).length).toBe(4);
    expect(plannedTasks({ ...review, size: "medium" }, { id: 7, ord: 1, kind: "single" }).length).toBe(4);
    // A failed row ticks nothing.
    expect(done(plannedTasks({ ...t, steps: [ticked(9, 7, "fix", ["T1.2"], "failed")] }))).toEqual(["T2.2"]);
  });

  // part-session.md section 2.19: the task lines of a small plan are in the card, those of a medium plan in the brief.
  test("plannedTasks reads the task lines of the card and of the brief; the run rows tick them", () => {
    const lines = "### [ ] T1.1 Trim\n### [ ] T1.2 Test\n";
    const steps = [ticked(8, 7, "commit", ["T1.1"])];
    for (const docs of [
      { version: 1, card: `# Card: K-1 T\n\n## Tasks\n\n${lines}` },
      { version: 1, brief: `# Brief: K-1 T\n\n${lines}` },
    ]) {
      const tasks = plannedTasks({ docs, steps, subtasks: null, size: "small", settings: {} });
      expect(tasks.map((k) => [k.id, k.done])).toEqual([
        ["T1.1", true],
        ["T1.2", false],
      ]);
    }
  });
});

describe("part-session.md section 2.17: the ready row", () => {
  const docs = { version: 1, plan: "### [ ] T1.1 Trim\n### [ ] T1.2 Test\n" };
  const check = (state: TaskStepDto["state"]) => step({ id: 9, kind: "check", part: 7, item: "checks", state });
  const ready = (o: Partial<TaskPartDto> = {}, t: Partial<TaskDto> = {}) =>
    view(building({ docs, parts: [part({ state: "self_reviewed", lines: 340, ...o })], steps: [check("ok")], ...t }));

  test("the facts of the part: its tasks, its lines, and green checks; a fact that is not known stays out", () => {
    expect(ready().status).toBe("Your change is ready: 2 tasks, 340 lines, checks green.");
    expect(ready({ lines: null }, { docs: null, steps: [] }).status).toBe("Your change is ready.");
    expect(ready({}, { steps: [check("failed")] }).status).toBe("Your change is ready: 2 tasks, 340 lines.");
    // The checks on the part base are no checks of the change.
    expect(ready({}, { steps: [step({ id: 9, kind: "check", part: 7, item: "base", state: "ok" })] }).status).toBe(
      "Your change is ready: 2 tasks, 340 lines.",
    );
    const two = building({ docs, parts: [part({ id: 6, state: "merged" }), part({ ord: 2, state: "self_reviewed" })] });
    expect(view(two).status).toBe("Part 2 is ready: 2 tasks, 80 lines.");
    expect(view(two).primary?.label).toBe("Push and open the PR for part 2 of 2…");
  });

  test("More: Show the diff, Fix these too with points, and Start this part again before the first push", () => {
    const points = [{ id: 3, severity: "minor" as const, path: "src/a.ts", line: 2, text: "Name the lock." }];
    expect(ready({ points }).more.map((a) => [a.kind, a.label])).toEqual([
      ["show-diff", "Show the diff"],
      ["fix-points", "Fix the point"],
      ["restart", "Start this part again"],
    ]);
    expect(ready({ pushed: "b".repeat(40) }).more.map((a) => a.kind)).toEqual(["show-diff"]);
  });

  test("points beside an open PR change no status and no button, and they go with the merge below and the close (AC-PRG296, AC-PRG298)", () => {
    const points = [{ id: 3, severity: "minor" as const, path: "src/a.ts", line: 2, text: "Name the lock." }];
    const task = (o: Partial<TaskPartDto>, t: Partial<TaskDto> = {}) =>
      building({ state: "ready", parts: [part({ state: "pr_open", remotePr: 5, ...o })], steps: [check("ok")], ...t });
    // implementing: another part of the task still builds.
    for (const state of ["ready", "implementing"] as const) expect(view(task({ points }, { state }))).toEqual(view(task({}, { state })));
    const left = (o: Partial<TaskPartDto>, t: Partial<TaskDto> = {}, screen: "pr" | "ready" = "pr") =>
      leftPoints(task({}, t), part({ points, ...o }), screen);
    for (const state of ["pr_open", "changes_requested", "approved"] as const) expect(left({ state })).toEqual(points);
    // A PR that did not open keeps the part in self_reviewed. The screen "ready" lists the points with "Fix all".
    expect([left({ state: "self_reviewed" }), left({ state: "self_reviewed" }, {}, "ready")]).toEqual([points, []]);
    expect(left({ state: "pr_open", away: { pr: 5, into: "feature/a", lower: "ABC-11", state: "waits" } })).toEqual([]);
    expect(left({ state: "pr_open" }, { state: "done" })).toEqual([]);
  });
});

describe("ps5-plan.md section 3: the stopped row of a build", () => {
  const stopped = (o: Partial<TaskDto>) => view(building({ state: "stopped", stoppedFrom: "implementing", ...o }));

  test("several parts: Stopped at part k with the part of the newest row; sub-tasks: the part label", () => {
    const parts = [part({ id: 6, state: "self_reviewed" }), part({ ord: 2 })];
    const v = stopped({ parts, steps: [step({ id: 9, kind: "fix", part: 7, state: "cancelled" }), step({ id: 8, kind: "push" })] });
    expect(shape(v)).toEqual({
      status: "Stopped at part 2. The work is kept.",
      primary: "Continue",
      more: ["Start this part again", "Finish the task"],
      screen: "build",
    });
    const t = subTask([p12(), p13({ state: "implementing" })], {
      state: "stopped",
      stoppedFrom: "implementing",
      steps: [step({ id: 9, kind: "implement", part: 13, state: "cancelled" })],
    });
    expect(shape(subtaskView(t, null, SUB_OPTS))).toMatchObject({
      status: "Stopped at ABC-13 (2 of 2). The work is kept.",
      primary: "Continue",
    });
  });

  test("a pushed part has no Start again; a stop before the build keeps its text with Continue", () => {
    expect(stopped({ parts: [part({ pushed: "a".repeat(40) })] }).more.map((a) => a.kind)).toEqual(["finish"]);
    const v = view(task({ state: "stopped", stoppedFrom: "interview", steps: [step({ id: 1, kind: "interview", state: "cancelled" })] }));
    expect(shape(v)).toEqual({ status: "Stopped at: reading the task.", primary: "Continue", more: ["Finish the task"], screen: "build" });
  });
});

describe("ps5-plan.md section 3: push-back questions in the status row", () => {
  const card = { id: 31, check: null, reason: "The guard stops it.", cite: "src/a.ts:4", citeFound: true };
  const asked = (questions: TaskQuestionDto[]) =>
    view(building({ blocked: { kind: "question", cause: "claude", step: 4, text: "Needs you: x." }, questions }));

  // pushback.md AC-B114 (user decision 2026-12-17): the primary sends the form, for one push-back or many. The status keeps "Judge them".
  test("Send decisions submits the push-back form; Send answers when one question has no point, without the recommended answers", () => {
    const pb = (id: number) => question({ id, source: "loop", step: 4, point: { ...card, id }, recommended: null });
    expect(asked([pb(1)]).primary).toEqual({ kind: "send-answers", label: "Send decisions" });
    expect(asked([pb(1), pb(2)]).primary).toEqual({ kind: "send-answers", label: "Send decisions" });
    expect(asked([pb(1), pb(2)]).screen).toBe("questions");
    const both = asked([pb(1), question({ id: 2, source: "loop", step: 4 })]);
    expect(both.primary).toEqual({ kind: "send-answers", label: "Send answers" });
    expect(both.more.map((a) => a.label)).not.toContain("Use the recommended answers");
  });
});

describe("ps5-plan.md section 4.6 (AC-B377): the size note", () => {
  const commit = (id: number, p: number, notes: string[], o: Partial<TaskStepDto> = {}) =>
    step({ id, kind: "commit", part: p, item: "build", detail: stepDetail.parse({ notes }), ...o });
  const NOTE = "This PR has 520 changed lines, over your 400 limit.";

  test("the Build box shows the notes of the newest ok commit of the part; a restart mark and another part do not count", () => {
    const steps = [
      commit(12, 8, ["Other part."]),
      commit(11, 7, ["Started again."], { item: "restart" }),
      commit(10, 7, ["Failed."], { state: "failed" }),
      commit(9, 7, [NOTE, "The commit added or changed no test file."]),
      commit(8, 7, ["Old."]),
    ];
    expect(readyNotes({ steps }, { id: 7 })).toEqual([NOTE, "The commit added or changed no test file."]);
    expect(readyNotes({ steps }, null)).toEqual([]);
  });

  test("Change the limit shows only over the limit, and not after Keep one PR", () => {
    const t = building({ plan: { ...PLAN, budget: 400 } });
    expect(overLimit(t, { lines: 520 })).toBe(true);
    expect(overLimit(t, { lines: 400 })).toBe(false);
    expect(overLimit(t, { lines: null })).toBe(false);
    expect(overLimit({ ...t, settings: { lineBudget: 600 } }, { lines: 520 })).toBe(false);
    expect(overLimit({ ...t, settings: { keepOnePr: true } }, { lines: 520 })).toBe(false);
    expect(overLimit({ ...t, plan: null }, { lines: 520 })).toBe(false);
  });
});

describe("ps5-plan.md section 4.7 (AC-B378): a patch that the app could not save", () => {
  const log = (patch: string) =>
    renderToStaticMarkup(
      createElement(LogTab, {
        t: building({ steps: [step({ id: 4, kind: "implement", part: 7, detail: stepDetail.parse({ patch }) })] }),
        runner: R,
        onRunLog: () => {},
      }),
    );

  test("the Log and the denied path row say that no patch was saved, and never 'saved in no file'", () => {
    expect(patchText(PATCH_LOST, false)).toEqual({
      lead: "No patch holds the changes of this step.",
      file: null,
      tail: "",
    });
    expect(patchText(PATCH_LOST, true)).toEqual({
      lead: "The worktree went back to the last commit. No patch holds the changes. Continue starts a new run.",
      file: null,
      tail: "",
    });
    expect(patchText("p/4.patch", true)).toEqual({
      lead: "The worktree went back to the last commit. The changes are saved in ",
      file: "p/4.patch",
      tail: ". Continue starts a new run.",
    });
    expect(log(PATCH_LOST)).toContain("No patch holds the changes of this step.");
    expect(log(PATCH_LOST)).not.toContain("saved in");
    expect(log("p/4.patch")).toMatch(/The changes of this step are saved in <code translate="no"[^>]*>p\/4\.patch<\/code>\./);
  });
});

describe("ps4-plan.md WP-7: a message that waits for the next run of its part", () => {
  const queued = (o: Parameters<typeof instruct>[0] = {}) => instruct({ id: 10, state: "waiting", run: null, endedAt: null, ...o });
  const review = step({ id: 11, kind: "review", part: 7, item: "review", state: "running", run: 6, endedAt: null });
  const build = step({ id: 9, kind: "implement", part: 7, item: "build", run: 5 });

  test("the Log shows it as a waiting send that owns no row of the run beside it", () => {
    const rows = logRows([review, queued(), build]);
    expect(rows.map((r) => ("send" in r ? `send ${r.send.id}: ${r.steps.length}` : `${r.step.id}`))).toEqual(["11", "send 10: 0", "9"]);
    expect(sendResult(rows[1] as SendGroup, R)).toBe("Waiting");
    const t = building({ steps: [review, queued(), build] });
    const html = renderToStaticMarkup(createElement(LogTab, { t, runner: R, onRunLog: () => {} }));
    expect(html).toMatch(/data-send="10"[\s\S]*?Waiting/);
    // A message that a Stop ended before its run owns no later row either.
    const stopped = queued({ state: "cancelled", result: "stopped" });
    expect(logRows([review, stopped, build]).map((r) => ("send" in r ? r.steps.length : -1))).toEqual([-1, 0, -1]);
  });

  test("the status keeps the run beside it, and the box text comes back for each part on its own", () => {
    expect(view(building({ steps: [review, queued(), build] })).status).toBe("A second Claude run reviews your change.");
    const a = instruct({ id: 21, part: 6, state: "cancelled", run: null, result: "stopped" });
    const b = instruct({ id: 22, part: 7, state: "cancelled", run: null, result: "stopped" });
    const second = {
      ...b,
      detail: { ...b.detail, instruct: { ...(b.detail.instruct as NonNullable<StepDetail["instruct"]>), text: "Part 2." } },
    };
    const t = { steps: [second, a] };
    expect([stoppedSend(t, 6)?.text, stoppedSend(t, 7)?.text, stoppedSend(t)?.text]).toEqual([
      "Rename the flag to useNewParser.",
      "Part 2.",
      "Part 2.",
    ]);
    expect(stoppedSend(t, 8)).toBeNull();
  });
});

describe("ps5-plan.md section 4.4 (AC-B379): the quick review row of the Log", () => {
  test("a review row with item critic says Quick review", () => {
    const steps = [step({ id: 5, kind: "review", part: 7, item: "critic" }), step({ id: 4, kind: "review", part: 7, item: "review" })];
    const html = renderToStaticMarkup(createElement(LogTab, { t: building({ steps }), runner: R, onRunLog: () => {} }));
    expect(html.match(/Quick review/g)?.length).toBe(1);
    expect(html.match(/Own review/g)?.length).toBe(1);
  });
});

// task-builder-v2.md section 7.6: the files that a run left in ./out, each with its Download link, and one line for the skipped ones.
describe("the files from the runner in the Log", () => {
  const out = (o: Partial<NonNullable<TaskStepDto["detail"]["out"]>>) =>
    stepDetail.parse({ out: { dir: "3", files: [], skipped: [], ...o } });
  const html = (detail: TaskStepDto["detail"]) =>
    renderToStaticMarkup(
      createElement(LogTab, {
        t: building({ steps: [step({ id: 3, kind: "implement", part: 7, detail })] }),
        runner: R,
        onRunLog: () => {},
      }),
    );

  test("each kept file gets the download route by its index; skipped files and the rest go on one line", () => {
    const h = html(
      out({
        files: [
          { path: "report.md", size: 2048 },
          { path: "sub/data.json", size: 3 },
        ],
        skipped: [{ path: "big.bin", reason: "over 10 MB" }],
        more: 2,
      }),
    );
    expect(h).toContain('aria-label="Files from Claude"');
    expect(
      [...h.matchAll(/<a href="([^"]+)" download=""[^>]*>Download<span class="sr-only"> ([^<]+)<\/span>/g)].map((m) => [m[1], m[2]]),
    ).toEqual([
      ["/api/tasks/1/steps/3/out/0", "report.md"],
      ["/api/tasks/1/steps/3/out/1", "sub/data.json"],
    ]);
    expect(h).toContain("Not kept: big.bin (over 10 MB) and 2 more");
  });

  test("a run with only skipped files shows no list; a run with no out shows nothing", () => {
    const h = html(out({ skipped: [{ path: "a.exe", reason: "a link" }] }));
    expect(h).not.toContain("Files from Claude");
    expect(h).toContain("Not kept: a.exe (a link)");
    expect(html(stepDetail.parse({}))).not.toContain("data-step-out");
  });
});

// docs/plans/review-v2/no-main-pr.md, NM2: the views of section 3 and section 7.
describe("a part whose main repository has no change (no-main-pr.md)", () => {
  const lib = { ...LIB, role: "added" as const, path: null };
  const tools = prRow({ taskRepo: 6, repo: "tools", role: "added" });
  const main: TaskPrDto = { ...MAIN, same: true };
  const NONE = "PROJ/repo has no change, so it gets no PR.";
  const at = (state: TaskPartDto["state"], o: Partial<TaskPartDto> = {}) => part({ state, pr: null, remotePr: null, prState: null, ...o });
  const open = (prs: TaskPrDto[], o: Partial<TaskPartDto> = {}, task: Partial<TaskDto> = {}) =>
    multi([...prs, main], { state: "ready", parts: [at("pr_open", o)], ...task });
  const on8 = (o: Partial<PartCommentsDto> = {}) => [
    prComments({ project: "PROJ", repo: "lib", prId: 8, pr: 1008, head: "a".repeat(40), ...o }),
  ];
  // The part in a task with sub-tasks.
  const subs = (state: TaskPartDto["state"], prs: TaskPrDto[], o: Partial<TaskPartDto> = {}, more: TaskPartDto[] = []) =>
    subTask([p12({ state: "merged" }), p13({ state, pr: null, remotePr: null, prState: null, pushed: null, ...o }), ...more], {
      prs: [...prs, main].map((r) => ({ ...r, part: 13 })),
    });

  test("the build ended: one PR, its repository on the button, and why the main repository gets none", () => {
    const v = view(multi([lib, main]));
    expect([v.status, v.detail, v.primary]).toEqual([
      expect.stringMatching(/^Your change is ready/),
      NONE,
      { kind: "open-pr", label: "Push and open the PR for PROJ/lib…" },
    ]);
    const two = view(multi([lib, tools, main]));
    expect([two.status, two.primary?.label]).toEqual([
      expect.stringMatching(/^Your change in 2 repositories is ready/),
      "Push and open 2 PRs…",
    ]);
    const s = shownView(subs("self_reviewed", [lib]), 13, SUB_OPTS).view;
    expect(s.primary?.label).toBe("Push and open the PR for PROJ/lib…");
    // A failed opening counts no PR of the main repository.
    const failed = view(multi([{ ...lib, state: "failed", error: "The token cannot push." }, main]));
    expect([failed.status, failed.primary?.label, failed.detail]).toEqual([
      "The PR for PROJ/lib failed.",
      "Try again for PROJ/lib",
      "The token cannot push.",
    ]);
  });

  test("the PR is open: the review wait, the build of its PR, and the row of a sub-task", () => {
    const t = open([opened(lib, 8)], { waiting: ["Anna Lee"] });
    expect(shape(view(t))).toEqual({
      status: "Waiting for Anna Lee's review. Nothing to do.",
      primary: "Go to the PR",
      more: ["Finish the task"],
      screen: "pr",
    });
    const text = closeConfirm(t, "finished", { runner: R, forge: "Bitbucket", live: false })?.text;
    expect(text).toContain("PR PROJ/lib #8 stays open on Bitbucket.");
    expect(text).not.toContain("is not on the server");
    const row = subtaskRows(subs("pr_open", [opened(lib, 8)]), SUB_OPTS).find((r) => r.part?.id === 13);
    expect([row?.text, row?.action?.kind]).toEqual(["In review.", "go-pr"]);
  });

  test("comments: the text names the repository, also with one PR", () => {
    const t = open([opened(lib, 8)], { comments: on8({ fresh: [201, 202] }) });
    const v = view(t);
    expect([v.status, v.primary?.label]).toEqual(["2 comments on PR #8 of PROJ/lib wait for you.", "Sort the comments"]);
  });

  test("a later commit in the main repository: the button for its PR", () => {
    const v = view(multi([opened(lib, 8), MAIN], { state: "ready", parts: [at("pr_open")] }));
    expect([v.status, v.primary?.label]).toEqual(["PROJ/repo has commits and no PR yet.", "Push and open the PR for PROJ/repo…"]);
  });

  test("the end: merged, one merged beside one declined, and all declined", () => {
    const merged = { ...opened(lib, 8), state: "merged" as const };
    const declined = { ...opened(tools, 9), state: "declined" as const };
    for (const state of ["ready", "done"] as const)
      expect(view(open([merged], { state: "merged" }, { state })).status).toBe("Done. All PRs merged.");
    expect(view(open([merged, declined], { state: "merged" })).status).toBe(
      "Done. The PROJ/lib PR merged. The PROJ/tools PR was declined.",
    );
    // The target has the pin already, so nothing asks for a move.
    const pin = { ...opened(LIB, 8), state: "merged" as const };
    expect(view(open([pin], { state: "merged" })).status).toBe("Done. All PRs merged.");
    const no = view(open([declined], { state: "declined" }));
    expect([no.status, no.primary, no.more.map((a) => a.kind)]).toEqual([
      "The PR of PROJ/tools was declined.",
      { kind: "go-pr", label: "Go to the PR", pr: 1009 },
      ["finish"],
    ]);
    const t = subs("declined", [declined]);
    const s = subtaskView(t, t.parts[1] as TaskPartDto, SUB_OPTS);
    expect([s.status, s.primary?.kind, s.second?.kind]).toEqual(["ABC-13 (2 of 2): the PR of PROJ/tools was declined.", "go-pr", "drop"]);
  });

  test("AC-LG62: a merged part of a parts plan whose folder has changes that no commit holds has Check again", () => {
    const text = "PROJ/repo has changes in the folder /data/tasks/1/part-2/repo that no commit holds. Undo them, or finish the task.";
    const t = { ...subs("merged", [], { hold: { kind: "uncommitted", text } }), state: "ready" as const };
    const s = shownView(t, 13, SUB_OPTS).view;
    expect([s.status, s.primary?.kind, s.needsYou]).toEqual([`ABC-13 (2 of 2): merged. ${text}`, "check-again", true]);
    expect(s.more.slice(-2).map((a) => a.kind)).toEqual(["finish", "abandon"]);
  });

  test("no repository has a change: Close, or Skip in a parts plan, never a push", () => {
    const steps = [step({ id: 4, kind: "implement", part: 7, detail: stepDetail.parse({ summary: "The code is correct already." }) })];
    const v = view(multi([main], { key: "ABC-12", steps }));
    expect([v.status, v.detail, v.primary?.kind, v.needsYou]).toEqual([
      "There is no change to push for ABC-12.",
      "The code is correct already. If this is correct, finish the task. If not, tell Claude what to change.",
      "finish",
      true,
    ]);
    // The main button is Finish, so More does not repeat it.
    const more = shownView(multi([main], { key: "ABC-12", steps }), null, SUB_OPTS).view.more.map((a) => a.kind);
    expect([more.includes("finish"), more.at(-1)]).toEqual([false, "abandon"]);
    const kinds = (x: TaskView) => [x.primary, ...x.more].map((a) => a?.kind);
    expect(kinds(v)).not.toContain("open-pr");
    const t = subs("self_reviewed", []);
    const s = subtaskView(t, t.parts[1] as TaskPartDto, SUB_OPTS);
    expect(s.primary).toEqual({ kind: "skip", label: "Skip this part", part: 13 });
    expect(kinds(s).filter((k) => k === "skip" || k === "open-pr")).toEqual(["skip"]);
    const row = subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 13);
    expect([row?.text, row?.action?.kind]).toEqual(["There is no change to push.", "skip"]);
    // The server refuses the skip under a started part.
    const top = p14({ state: "pr_open", start: "stack", after: 13, baseBranch: "feature/ABC-13-flush" });
    const held = subs("self_reviewed", [], {}, [top]);
    expect(subtaskView(held, held.parts[1] as TaskPartDto, SUB_OPTS).primary?.kind).toBe("tell");
  });

  const UNCOMMITTED = {
    kind: "uncommitted" as const,
    text: 'PROJ/lib has changes in the folder C:/work/lib that no commit holds. Undo them, or commit them and click "Run the checks again" in More.',
  };
  const UNREAD = { kind: "unread" as const, text: "The app could not read main of PROJ/repo. It tries again after each sync." };
  const merged8 = { ...opened(lib, 8), state: "merged" as const };

  test("AC-PRG234: work that no commit holds: the sentence, the click that it names, and the same words in each list", () => {
    for (const state of ["pr_open", "changes_requested", "approved"] as const) {
      const t = open([merged8], { hold: UNCOMMITTED }, { canChecks: true, parts: [at(state, { hold: UNCOMMITTED })] });
      const v = shownView(t, null, SUB_OPTS).view;
      expect([v.status, v.primary?.kind, v.needsYou]).toEqual([UNCOMMITTED.text, "check-again", true]);
      expect(v.more.map((a) => a.kind)).toEqual(["go-pr", "rerun", "task-commands", "finish", "abandon"]);
    }
    const t = { ...subs("pr_open", [merged8], { hold: UNCOMMITTED }), canChecks: true };
    const v = shownView(t, 13, SUB_OPTS).view;
    expect([v.status, v.primary?.kind, v.needsYou]).toEqual([`ABC-13 (2 of 2): ${UNCOMMITTED.text}`, "check-again", true]);
    expect(v.more.map((a) => a.kind)).toContain("rerun");
    const row = subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 13);
    expect([row?.text, row?.actor, row?.action]).toEqual([UNCOMMITTED.text, "You", null]);
  });

  test("AC-PRG317: only a commit by hand holds the part: the main button is the click that ends the hold, and it leaves More", () => {
    const text = 'PROJ/lib has commits in the folder C:/work/lib that the task does not have. Click "Run the checks again".';
    const hold = { kind: "uncommitted" as const, text, record: true as const };
    const kinds = (v: TaskView) => [v.primary?.kind, v.needsYou, v.more.map((a) => a.kind)];
    const at8 = (h: PartHold, o: Partial<TaskDto>) =>
      shownView(open([merged8], {}, { parts: [at("pr_open", { hold: h })], ...o }), null, SUB_OPTS).view;
    const v = at8(hold, { canChecks: true, canSetup: true });
    expect([v.status, v.primary?.label]).toEqual([text, "Run the checks again"]);
    expect(kinds(v)).toEqual(["rerun", true, ["go-pr", "setup", "task-commands", "finish", "abandon"]]);
    // Without a check command, the setup records the commit.
    expect(kinds(at8(hold, { canSetup: true }))).toEqual(["setup", true, ["go-pr", "task-commands", "finish", "abandon"]]);
    // No click is on offer, and an answer without the new value.
    expect(kinds(at8(hold, {}))).toEqual(["check-again", true, ["go-pr", "task-commands", "finish", "abandon"]]);
    expect(kinds(at8({ kind: "uncommitted", text }, { canChecks: true }))).toEqual([
      "check-again",
      true,
      ["go-pr", "rerun", "task-commands", "finish", "abandon"],
    ]);
    const t = { ...subs("pr_open", [merged8], { hold }), canChecks: true };
    const s = shownView(t, 13, SUB_OPTS).view;
    expect([s.status, s.primary]).toEqual([`ABC-13 (2 of 2): ${text}`, { kind: "rerun", label: "Run the checks again", part: 13 }]);
  });

  test("AC-PRG235: an answer that the app did not get asks for nothing, also after a request for changes, a decline, and a merge", () => {
    for (const state of ["pr_open", "changes_requested", "declined"] as const) {
      const v = view(open([merged8], {}, { parts: [at(state, { hold: UNREAD })] }));
      expect([v.status, v.primary, v.needsYou, v.more.map((a) => a.kind)]).toEqual([UNREAD.text, null, false, ["go-pr", "finish"]]);
      const t = subs(state, [merged8], { hold: UNREAD });
      const s = shownView(t, 13, SUB_OPTS).view;
      expect([s.status, s.primary, s.needsYou]).toEqual([`ABC-13 (2 of 2): ${UNREAD.text}`, null, false]);
      const row = subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 13);
      expect([row?.text, row?.actor, row?.action]).toEqual([UNREAD.text, "The app", null]);
    }
    const end = view(open([merged8], { state: "merged", hold: UNREAD }));
    expect([end.status, end.primary, end.more.map((a) => a.kind)]).toEqual([`All PRs merged. ${UNREAD.text}`, null, ["finish"]]);
    const t = subs("merged", [merged8], { hold: UNREAD });
    expect(subtaskView(t, t.parts[1] as TaskPartDto, SUB_OPTS).status).toEndWith(`merged. ${UNREAD.text}`);
    expect(subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 13)?.text).toBe(`Merged. ${UNREAD.text}`);
    // The user closed the task, and the server still has the last hold.
    expect(view(open([merged8], { state: "merged", hold: UNREAD }, { state: "done" })).status).toBe("Done. All PRs merged.");
  });

  test("AC-LG52: the row of a library links each PR that merged before its new one", () => {
    const next = { ...LIB, branch: `${LIB.branch}-2`, earlier: [12, 15].map((n) => ({ pr: n + 1000, remotePr: n })) };
    const text = html(multi([next, opened(MAIN, 7)], { state: "ready", parts: [part(PR_PART)] }), part(PR_PART)).replaceAll("<!-- -->", "");
    for (const n of [12, 15]) expect(text).toMatch(new RegExp(`<a href="[^"]*/${n}[^"]*"[^>]*>PR #${n}</a> merged before\\.`));
    expect(text).toContain(`${next.branch} → main`);
  });

  test("AC-PRG236: a repository whose target has the change: no push, no PR, and no failure, also for a submodule", () => {
    const has = "main already has the change of PROJ/lib, so it gets no PR.";
    for (const own of [lib, LIB]) {
      const landed: TaskPrDto = { ...own, state: "pushed", pushed: own.head, same: true, landed: true };
      const v = view(multi([landed, MAIN]));
      expect([v.detail, v.primary?.label]).toEqual([has, "Push and open the PR for PROJ/repo…"]);
      expect(skipsPr(landed)).toBe(true);
      expect(noPrText(landed)).toBe(has);
      // The user sent this row, and the server found that its PR would be empty.
      expect(prRowLook(landed, [], 3)).toEqual({ state: "waiting", text: "main already has this change" });
      const beside = view(multi([landed, opened(MAIN, 7)], { state: "ready", parts: [part(PR_PART)] }));
      expect([beside.primary?.kind, beside.needsYou]).toEqual(["go-pr", false]);
      const page = html(multi([landed, opened(MAIN, 7)], { state: "ready", parts: [part(PR_PART)] }), part(PR_PART));
      expect(page).toContain("main already has this change");
      expect(page).not.toContain("text-destructive");
      // The part merged, and the base check did not confirm the mark yet.
      const end = view(
        multi([landed, { ...opened(MAIN, 7), state: "merged" }], { state: "ready", parts: [part({ ...PR_PART, state: "merged" })] }),
      );
      expect([end.status, end.primary, end.more.map((a) => a.kind)]).toEqual([
        "The PR merged. The app checks that the target still has the change of PROJ/lib.",
        null,
        ["finish"],
      ]);
    }
  });

  test("AC-PRG236: a landed main repository still takes the pointer of a merged submodule", () => {
    const pin: TaskPrDto = { ...opened(LIB, 8), state: "merged", pointer: "task_branch" };
    const v = view(multi([pin, { ...main, landed: true }], { state: "ready", parts: [at("pr_open")] }));
    expect(v.primary).toEqual({ kind: "pointer", label: "Point PROJ/repo at the merged commit" });
  });

  const none = () => {};
  const html = (t: TaskDto, p: TaskPartDto | null) =>
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(Content, {
          t,
          card: false,
          shown: false,
          runner: R,
          screen: view(t).screen,
          running: false,
          busy: false,
          limitOpen: false,
          limit: "",
          onLimit: none,
          onSend: none,
          onBase: async () => {},
          onRun: none,
          onPr: none,
          part: p,
          tracker: "Tracker",
          onMove: none,
          onHold: none,
          problem: null,
          onProblem: none,
          onRunLog: none,
        }),
      ),
    );
  test("the list of the PRs leaves the main repository out, also after the decline", () => {
    const t = open([opened(lib, 8)]);
    const no = open([{ ...opened(lib, 8), state: "declined" }], { state: "declined" });
    for (const [h, word] of [
      [html(t, t.parts[0] as TaskPartDto), "open"],
      [html(no, null), "declined"],
    ]) {
      expect(h).toContain(`PR #8 ${word}`);
      expect(h).not.toContain("PROJ/repo");
      expect(h).not.toContain("#null");
    }
  });
});

// docs/plans/review-v2/ps6-ps7-plan.md section 4, PS6-C, AC-B398: the PR comment rows of a task PR, one test each, at most one primary,
// in the order of section 2.1.
describe("AC-B398: the PR comment rows of a task PR", () => {
  const rows = tellRows();
  type Thread = PartCommentsDto["groups"][number]["threads"][number];
  const row = (id: number, judgement: Thread["judgement"], o: Partial<Thread> = {}) =>
    thread(id, { judgement, draft: draft({ id }), ...o });
  const noText = draft({ body: " " });
  // Final replies: "Fixed in", edited, or accepted drafts.
  const finals = (n: number, from = 300) =>
    Array.from({ length: n }, (_, i) => ({ key: `9:t${from + i}`, n: 10 + i, threads: [row(from + i, null, { state: "ready" })] }));
  // The groups of the sort run 9, or of another run.
  const groups = [
    { key: "9:1", n: 1, threads: [row(101, "valid")] },
    { key: "9:2", n: 2, threads: [row(102, "invalid")] },
    { key: "9:3", n: 3, threads: [row(103, "question")] },
  ];
  const of8 = groups.map((g) => ({ ...g, key: `8:${g.n}` }));
  const ids = (n: number) => Array.from({ length: n }, (_, i) => 200 + i);
  const onPr = (c: Partial<PartCommentsDto> = {}) => prComments({ head: "a".repeat(40), ...c });
  const withC = (c: Partial<PartCommentsDto>, o: Partial<TaskPartDto> = {}) => ({
    ...rows.open,
    parts: [part({ ...PR_PART, ...o, comments: [onPr(c)] })],
  });
  const sortedPr = (g: PartCommentsDto["groups"]) => [onPr({ groups: g })];
  const comments = (
    o: Parameters<typeof instruct>[0] & { verdicts?: { thread: number; verdict: "fixed" | "cannot" | "pushback"; reason: string }[] },
  ) =>
    step({
      ...instruct(o),
      item: "C1",
      detail: stepDetail.parse({
        instruct: {
          text: "Address the PR comments of part 1",
          part: 7,
          blockedBefore: null,
          result: o.result ?? null,
          purpose: "comments",
          comments: { pr: 5, run: 9, threads: [{ thread: 101, replyTo: 101, group: 1 }], verdicts: o.verdicts ?? null },
        },
        notes: o.notes ?? [],
      }),
    });

  test("PR comments: 'N comments on the PR wait for you.' with Sort the comments", () => {
    const v = view(withC({ fresh: ids(3) }));
    expect(shape(v)).toEqual({
      status: "3 comments on the PR wait for you.",
      primary: "Sort the comments",
      more: ["Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect([v.primary?.kind, v.needsYou]).toEqual(["sort-comments", true]);
  });

  test("Comments sorted: the counts by choice, and Send N groups sends only the Fix groups", () => {
    const t = withC({ groups });
    expect(shape(view(t))).toEqual({
      status: "1 group to fix, 2 to answer.",
      primary: "Send 1 group to Claude",
      more: ["Post 2 replies", "Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect(groups.map(groupChoice)).toEqual(["fix", "reply", "reply"]);
    expect(fixThreads(sortedPr(groups))).toEqual([{ pr: 5, threads: [101] }]);
    // The user picks Fix for group 2: the count and the threads follow.
    const picks = { "9:2": "fix" as const };
    expect(taskView(t, { runner: R, forge: "Bitbucket", now: NOW, picks }).primary?.label).toBe("Send 2 groups to Claude");
    expect(fixThreads(sortedPr(groups), picks)).toEqual([{ pr: 5, threads: [101, 102] }]);
    // No Fix group: the drafts of the sort post.
    const none = taskView(t, { runner: R, forge: "Bitbucket", now: NOW, picks: { "9:1": "reply" } });
    expect([none.status, none.primary]).toEqual(["3 groups to answer.", { kind: "post-replies", label: "Post 3 replies" }]);
  });

  // build-record.md section 6: "Needs your decision" stores no judgement, so the valid thread beside it would make the group Fix.
  test("a group with a comment that needs your decision goes to Claude only after the user picks Fix", () => {
    const decision = row(104, null, { verdict: "decision" });
    const mixed = [{ key: "9:1", n: 1, threads: [...(groups[0]?.threads ?? []), decision] }];
    expect(mixed.map(groupChoice)).toEqual([null]);
    expect(fixThreads(sortedPr(mixed))).toEqual([]);
    expect(replyPosts(sortedPr(mixed))).toEqual([]);
    expect(shape(view(withC({ groups: mixed })))).toEqual({
      status: "2 comments need your decision.",
      primary: null,
      more: ["Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect(fixThreads(sortedPr(mixed), { "9:1": "fix" })).toEqual([{ pr: 5, threads: [101, 104] }]);
  });

  // verdict-talk.md section 4.2, the short way: Undo before the send takes Fix back, also when Fix is the preset.
  test("a cleared choice stays cleared and goes nowhere", () => {
    const g = { key: "9:1", n: 1, threads: [row(1, "valid")] };
    expect(choiceOf(g)).toBe("fix");
    expect(choiceOf(g, { "9:1": null })).toBeNull();
    const c = [prComments({ groups: [g] })];
    expect(fixThreads(c)).toHaveLength(1);
    expect(fixThreads(c, { "9:1": null })).toEqual([]);
    expect(replyPosts(c, { "9:1": null })).toEqual([]);
  });

  // verdict-talk.md section 4.3: the push confirm names the plan file.
  test("the push confirm names each changed plan file once, and each reason to keep one, until a push came after it", () => {
    const change = (id: number, file: object | null) => ({ id, file });
    const of = (...changes: (object | null)[]) =>
      [{ pr: 5, groups: [{ key: "9:1", n: 1, threads: changes.map((c) => ({ change: c })) }] }] as unknown as PartCommentsDto[];
    const path = "specs/K-1/brief.md";
    const done = change(3, { path, why: null, push: true });
    expect(planPush(of(null, change(1, null), change(2, { path: null, why: null, push: false })))).toBe("");
    expect(planPush(of(change(3, { path, why: null, push: false })))).toBe("");
    expect(planPush(of(done, done, change(4, { path, why: null, push: true })))).toBe(` The push also changes ${path}, as you decided.`);
    expect(planPush(of(change(5, { path: null, why: "no-text", push: true })))).toBe(
      " The plan file keeps the old text, because Fix gives no new text for it.",
    );
  });

  // The user decided it for Judge comments, and the review of BR3 for the groups: Push back needs a quote that the app found.
  test("a group with an invalid comment starts at Reply only when no quote is missing", () => {
    const g = (...t: { judgement: "valid" | "invalid"; proof: "found" | "missing" | null }[]) =>
      groupChoice({
        key: "9:1",
        n: 1,
        threads: t.map((x, i) => row(i, x.judgement, { verdict: x.judgement, proof: x.proof })),
      });
    expect(g({ judgement: "invalid", proof: "missing" })).toBeNull();
    expect(g({ judgement: "invalid", proof: "found" }, { judgement: "invalid", proof: "missing" })).toBeNull();
    expect(g({ judgement: "invalid", proof: "found" })).toBe("reply");
    // A reply from before the proof check.
    expect(g({ judgement: "invalid", proof: null })).toBe("reply");
    // The part session judges a valid comment again.
    expect(g({ judgement: "valid", proof: "missing" })).toBe("fix");
    expect(g({ judgement: "valid", proof: "found" }, { judgement: "invalid", proof: "missing" })).toBe("fix");
  });

  // verdict-talk.md section 3, The first sort, and question 3 of task-comments.md.
  test("a push-back that rests on the plan, a missing quote, and a draft without text start with no choice", () => {
    const g = (judgement: Thread["judgement"], o: Partial<Thread>) => groupChoice({ key: "9:1", n: 1, threads: [row(1, judgement, o)] });
    const basis = (source: "plan" | "answers" | "task", found = true) => ({ source, quote: "Q.", found });
    for (const verdict of ["invalid", "scope"] as const) {
      expect(g("invalid", { verdict, proof: "found", basis: basis("plan") })).toBeNull();
      expect(g("invalid", { verdict, proof: "found", basis: basis("answers") })).toBe("reply");
    }
    // "Already done" is a claim about the code.
    expect(g("invalid", { verdict: "already", proof: "found", basis: basis("plan") })).toBe("reply");
    expect(g("invalid", { verdict: "invalid", proof: "found", basis: basis("task", false) })).toBeNull();
    expect(g("question", { verdict: "question", basis: basis("answers", false) })).toBeNull();
    expect(g("valid", { verdict: "valid", basis: basis("plan", false) })).toBe("fix");
    // The whole group waits.
    const plan = row(2, "invalid", { verdict: "invalid", proof: "found", basis: basis("plan") });
    expect(groupChoice({ key: "9:1", n: 1, threads: [row(1, "valid"), plan] })).toBeNull();
    expect(g("question", { draft: noText })).toBeNull();
  });

  // task-comments.md section 3.5: the confirm lists the final replies, the drafts with the choice Reply, and the posts that failed.
  test("the replies to post follow the choices, and a revision, a sent comment, and an empty draft never join", () => {
    const post = { id: 4, body: "Old text.", error: "HTTP 500", unknown: false };
    const list = sortedPr([
      ...groups,
      { key: "9:4", n: 4, threads: [row(104, "invalid", { state: "decide" }), row(105, "invalid")] },
      { key: "9:t106", n: 5, threads: [row(106, "invalid", { state: "claude" })] },
      { key: "9:t107", n: 6, threads: [row(107, null, { state: "none" })] },
      { key: "9:t108", n: 7, threads: [row(108, null, { state: "posting", post })] },
      { key: "9:t109", n: 8, threads: [row(109, null, { state: "failed", post })] },
      { key: "9:t110", n: 9, threads: [row(110, null, { state: "ready", draft: noText })] },
      {
        key: "9:t111",
        n: 10,
        threads: [row(111, null, { state: "ready", draft: draft({ body: " ", payload: { resolveTick: true } }) })],
      },
      ...finals(1),
    ]);
    const ids = (picks = {}) => replyPosts(list, picks).map((p) => p.x.thread);
    expect(ids()).toEqual([102, 103, 109, 111, 300]);
    // Fix leaves the push-back out, and Reply takes the draft of a Fix group in. A pick never overrides a revision that waits.
    expect(ids({ "9:2": "fix", "9:1": "reply", "9:4": "reply" })).toEqual([101, 103, 109, 111, 300]);
    expect(choiceOf(list[0]?.groups[3] as PartCommentsDto["groups"][number], { "9:4": "fix" })).toBeNull();
  });

  // task-comments.md section 3.2: the server answers a newer message only with a text, and one refusal stops every reply of the confirm.
  test("a draft without text on a thread with a newer message, an old post, and a failed resolve never join the replies", () => {
    const tick = draft({ body: " ", payload: { resolveTick: true } });
    const post = { id: 4, body: "Old text.", error: "HTTP 500", unknown: false };
    const list = sortedPr([
      { key: "9:t101", n: 1, threads: [row(101, "invalid", { state: "again", draft: tick })] },
      { key: "9:t102", n: 2, threads: [row(102, "invalid", { state: "again" })] },
      { key: "9:t103", n: 3, threads: [row(103, "invalid", { draft: tick })] },
      { key: "9:t104", n: 4, threads: [row(104, null, { state: "late", post })] },
      { key: "9:t105", n: 5, threads: [row(105, null, { state: "unresolved", post })] },
    ]);
    const picks = { "9:t101": "reply", "9:t102": "reply", "9:t103": "reply" } as const;
    expect(replyPosts(list, picks).map((p) => p.x.thread)).toEqual([102, 103]);
  });

  // task-comments.md section 3.1: the preset of a returned group.
  test("a stopped send keeps Fix. A new message, a revision, or no result of the run waits for the user", () => {
    const g = (...threads: Thread[]) => groupChoice({ key: "9:1", n: 1, threads });
    expect(g(row(101, "question", { back: "stopped" }))).toBe("fix");
    expect(g(row(101, "valid", { state: "again", back: "stopped" }))).toBeNull();
    for (const back of ["cannot", "no-change", "no-answer"] as const) {
      expect(g(row(101, "valid", { back }))).toBeNull();
      expect(g(row(101, "valid", { back }), row(102, "valid"))).toBeNull();
      expect(g(row(101, "valid", { back, state: "again" }))).toBeNull();
    }
    // A group without a choice does not go to Claude, and the status counts it.
    const back = [{ key: "9:1:4", n: 1, threads: [row(101, "valid", { back: "cannot", backReason: "R." })] }, ...groups.slice(1)];
    expect(fixThreads(sortedPr(back))).toEqual([]);
    expect(view(withC({ groups: back })).status).toBe("2 groups to answer, 1 to decide.");
    expect(view(withC({ groups: back.slice(0, 1) })).status).toBe("1 comment needs your decision.");
    const again = taskView(withC({ groups: back }), { runner: R, forge: "Bitbucket", now: NOW, picks: { "9:1:4": "fix" } });
    expect(again.primary?.label).toBe("Send 1 group to Claude");
    for (const state of ["again", "decide"] as const) expect(g(row(101, "valid", { state }))).toBeNull();
  });

  // verdict-talk.md section 3, App guard, and task-comments.md section 3.7.
  test("a push-back with a replaced text and a reason against the fix wait for the user, and a reply that agrees is no answer", () => {
    const g = (...threads: Thread[]) => ({ key: "9:1", n: 1, threads });
    const plan = (changedAt: number | null) => ({ source: "plan" as const, changedAt });
    expect(groupChoice(g(row(102, "invalid", { plan: plan(null) })))).toBe("reply");
    expect(groupChoice(g(row(102, "invalid", { plan: plan(5) })))).toBeNull();
    expect(groupChoice(g(row(101, "valid"), row(102, "invalid", { plan: plan(5) })))).toBeNull();
    const against = g(row(102, "invalid", { back: "objection", backReason: "R." }));
    expect([groupChoice(against), objected(against), replies(against)]).toEqual([null, true, true]);
    expect(replies(g(row(101, "valid")))).toBe(false);
    expect(replies(g(row(102, "invalid"), row(101, "partly")))).toBe(false);
    expect(replies(g(row(102, "invalid", { draft: noText })))).toBe(false);
  });

  // build-record.md section 15.6 (BR5): a part with a submodule PR and a main PR. Both sorts have a group 1.
  describe("two PRs", () => {
    const lib = (c: Partial<PartCommentsDto> = {}) => onPr({ pr: 4, repo: "lib", prId: 8, ...c });
    const two = (l: Partial<PartCommentsDto>, m: Partial<PartCommentsDto>, o: Partial<TaskPartDto> = {}) => ({
      ...rows.open,
      parts: [part({ ...PR_PART, ...o, comments: [lib(l), onPr(m)] })],
    });
    const GO = ["Go to PR #8 of PROJ/lib", "Go to PR #7 of PROJ/app"];

    test("comments that wait name each PR, and Go to PR opens the PR of its label", () => {
      const v = view(two({ fresh: ids(2) }, { fresh: ids(1) }));
      expect(shape(v)).toEqual({
        status: "2 comments on PR #8 of PROJ/lib and 1 comment on PR #7 of PROJ/app wait for you.",
        primary: "Sort the comments",
        more: [...GO, "Finish the task"],
        screen: "pr",
      });
      expect(v.more.map((a) => a.pr)).toEqual([4, 5, undefined]);
      expect(view(two({ fresh: ids(1) }, {})).status).toBe("1 comment on PR #8 of PROJ/lib waits for you.");
    });

    test("the final replies post after the push, and the way to each PR stays", () => {
      const ready = [{ key: "9:t101", n: 1, threads: [row(101, "valid", { state: "ready" })] }];
      const v = view(two({ groups: ready }, { groups: ready }, { head: "d".repeat(40) }));
      expect([v.primary?.label, ...v.more.map((a) => a.label)]).toEqual([
        "Push and post 2 replies",
        "Show the diff",
        "Go to PR #8 of PROJ/lib",
        "Go to PR #7 of PROJ/app",
        "Finish the task",
      ]);
    });

    test("a sorted PR can go to Claude while the other one still waits for its sort", () => {
      const v = view(two({ groups: of8 }, { fresh: ids(2) }));
      expect(shape(v)).toEqual({
        status: "1 group to fix, 2 to answer. 2 comments on PR #7 of PROJ/app wait for a sort.",
        primary: "Send 1 group to Claude",
        more: ["Post 2 replies", ...GO, "Finish the task"],
        screen: "pr",
      });
      expect(v.second).toEqual({ kind: "sort-comments", label: "Sort 2 new comments" });
      expect(unsorted(two({ groups: of8 }, { fresh: ids(2) }).parts[0]?.comments ?? []).map((c) => c.pr)).toEqual([5]);
    });

    test("Send takes the Fix groups of both PRs, and a pick counts only for its own sort", () => {
      const t = two({ groups: of8 }, { groups });
      const list = t.parts[0]?.comments ?? [];
      expect(view(t).primary?.label).toBe("Send 2 groups to Claude");
      expect(fixThreads(list)).toEqual([
        { pr: 4, threads: [101] },
        { pr: 5, threads: [101] },
      ]);
      const picks = { "8:1": "reply" as const, "8:2": "fix" as const };
      expect(fixThreads(list, picks)).toEqual([
        { pr: 4, threads: [102] },
        { pr: 5, threads: [101] },
      ]);
      expect(taskView(t, { runner: R, forge: "Bitbucket", now: NOW, picks }).primary?.label).toBe("Send 2 groups to Claude");
    });

    test("without a Fix group the replies of the sort post", () => {
      const v = view(two({}, { groups: groups.slice(1) }));
      expect([v.primary?.label, v.more.map((a) => a.label)]).toEqual(["Post 2 replies", [...GO, "Finish the task"]]);
    });

    test("the replies of both PRs count together, and a waiting group can still go", () => {
      const v = view(two({ groups: [...of8.slice(0, 1), ...finals(2)] }, { groups: finals(1) }, { head: "d".repeat(40) }));
      expect(shape(v)).toEqual({
        status: "Your change has new commits that are not on the server yet. 3 replies wait.",
        primary: "Push and post 3 replies",
        more: ["Show the diff", ...GO, "Finish the task"],
        screen: "pr",
      });
      expect(v.second).toEqual({ kind: "send-comments", label: "Send 1 group to Claude" });
      const w = view(two({ groups: finals(2) }, { groups: finals(1) }));
      expect([w.status, w.primary?.label]).toEqual(["3 replies wait.", "Post 3 replies"]);
    });

    test("a commit of an added repository only, which moves no main head, still gives Push and post", () => {
      const row = { ...LIB, role: "added" as const, part: 7, state: "pr_open" as const, remotePr: 8, pushed: "a".repeat(40) };
      const at = (head: string) => ({
        ...two({ groups: finals(1) }, {}),
        prs: [
          { ...row, head },
          { ...MAIN, part: 7, remotePr: 101, state: "pr_open" as const },
        ],
      });
      expect(view(at("d".repeat(40))).primary?.kind).toBe("push-post");
      expect(view(at("a".repeat(40))).primary?.kind).toBe("post-replies");
    });
  });

  test("Fixed, not pushed with replies: Push and post N replies", () => {
    const v = view(withC({ groups: finals(2) }, { head: "d".repeat(40) }));
    expect(shape(v)).toEqual({
      status: "Your change has new commits that are not on the server yet. 2 replies wait.",
      primary: "Push and post 2 replies",
      more: ["Show the diff", "Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect(v.primary?.kind).toBe("push-post");
    // Without a reply the row stays Push to <branch>.
    expect(view(withC({}, { head: "d".repeat(40) })).primary?.kind).toBe("push");
    // The groups and the new comments stand beside the push (task-comments.md section 3.4).
    const beside = view(withC({ groups, fresh: ids(1) }, { head: "d".repeat(40) }));
    expect([beside.primary?.label, beside.second?.label]).toEqual(["Push and post 2 replies", "Send 1 group to Claude"]);
    expect(view(withC({ fresh: ids(1) }, { head: "d".repeat(40) })).second?.label).toBe("Sort 1 new comment");
  });

  test("Replies wait: Post N replies, after the sorted row and before the PR comments row", () => {
    const v = view(withC({ groups: finals(1), fresh: ids(2) }));
    expect(shape(v)).toEqual({
      status: "1 reply waits. 2 new comments wait for a sort.",
      primary: "Post 1 reply",
      more: ["Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect(v.second?.label).toBe("Sort 2 new comments");
    expect(view(withC({ groups: finals(1) })).second).toBeUndefined();
    expect(v.primary?.kind).toBe("post-replies");
    // A final reply does not hide the send of the groups, and it can still post.
    expect(shape(view(withC({ groups: [...groups, ...finals(1)] })))).toEqual({
      status: "1 group to fix, 2 to answer. 1 reply waits.",
      primary: "Send 1 group to Claude",
      more: ["Post 3 replies", "Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect(shape(view(withC({ groups: [...groups.slice(2), ...finals(2)] })))).toEqual({
      status: "1 group to answer. 2 replies wait.",
      primary: "Post 3 replies",
      more: ["Go to the PR", "Finish the task"],
      screen: "pr",
    });
    // A thread that Claude works on, a reply on its way, or a discarded draft is no group.
    const rest = (["claude", "posting", "none"] as const).map((state, i) => ({
      key: `9:t${i}`,
      n: i + 1,
      threads: [row(i, "valid", { state })],
    }));
    expect(view(withC({ fresh: ids(2), groups: rest })).primary?.kind).toBe("sort-comments");
    const more = view(withC({ fresh: ids(1), groups }));
    expect([more.primary?.kind, more.second?.label]).toEqual(["send-comments", "Sort 1 new comment"]);
    expect(more.status).toBe("1 group to fix, 2 to answer. 1 new comment waits for a sort.");
  });

  // task-comments.md sections 3.3 and 3.4: the server names the running sort. Its line has Log and Stop, so no button starts a second one.
  test("a sort runs: no main button, and no second sort beside the groups", () => {
    const sort = { run: 7, state: "running" as const, threads: 2, startedAt: 5, error: null };
    const t = withC({ fresh: ids(2), sort }, { state: "changes_requested" });
    const v = view(t);
    expect(shape(v)).toEqual({
      status: "Nothing to do while Claude sorts the comments.",
      primary: null,
      more: ["Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect([v.needsYou, toSort(t.parts[0] ?? null, v)]).toEqual([false, []]);
    const beside = view(withC({ fresh: ids(2), groups, sort }));
    expect([beside.primary?.label, beside.second]).toEqual(["Send 1 group to Claude", undefined]);
    // A failed sort can start again.
    const failed = view(withC({ fresh: ids(2), sort: { ...sort, state: "failed", error: "It broke." } }));
    expect(failed.primary?.kind).toBe("sort-comments");
  });

  // build-record.md section 15.8: one line under the status while comments wait and the sort is not offered.
  describe("the comments line", () => {
    const HEAD = "a".repeat(40);
    const single = (t: TaskDto, picks = {}, at: number | null = null) =>
      commentsLine(t, currentPart(t), taskView(t, { runner: R, forge: "Bitbucket", now: NOW, picks }), at);
    const waits = (c: Partial<PartCommentsDto> = {}, o: Partial<TaskPartDto> = {}, t: Partial<TaskDto> = {}): TaskDto => ({
      ...withC({ fresh: ids(3), ...c }, o),
      ...t,
    });
    const red = { kind: "red" as const, step: null, text: "Needs you: the tests fail." };
    const lib = (o: Partial<TaskPrDto> = {}) => ({ ...LIB, state: "pr_open" as const, remotePr: 8, pushed: HEAD, ...o });
    const twoPrs = (c: Partial<PartCommentsDto>, o: Partial<TaskPartDto> = {}) => [
      part({ ...PR_PART, ...o, comments: [onPr({ pr: 4, repo: "lib", prId: 8, ...c }), onPr()] }),
    ];
    const onLib = { fresh: ids(2) };
    const SORT = { run: 7, state: "running" as const, threads: 3, startedAt: 5, error: null };
    const ready = (n: number, status: "new" | "accepted") =>
      ids(n).map((id, i) => ({
        key: `9:t${id}`,
        n: i + 1,
        threads: [row(id, null, { state: "ready", draft: draft({ status, body: "Fixed." }) })],
      }));
    const LINES: [state: string, t: TaskDto, line: string | null][] = [
      [
        "a step runs",
        waits({}, {}, { canInstruct: false, steps: [instruct({ state: "running", endedAt: null })] }),
        "3 comments on the PR wait for you. You can sort them when this step ends.",
      ],
      ["one comment and an unpushed commit", waits({ fresh: ids(1) }, { head: "d".repeat(40) }), null],
      [
        "a reason to act on",
        waits({}, {}, { blocked: red }),
        "3 comments on the PR wait for you. Act on the message above first. Then you can sort them.",
      ],
      [
        "the usage limit",
        waits({}, {}, { blocked: { kind: "usage", step: null, text: "Usage limit reached.", resetsAt: NOW + 60_000 } as TaskBlocked }),
        "3 comments on the PR wait for you. You can sort them after the usage limit ends.",
      ],
      ["stopped", waits({}, {}, { state: "stopped" }), "3 comments on the PR wait for you. You can sort them after you continue the task."],
      [
        "held",
        waits({}, { blocked: { kind: "held", step: null, text: "On hold." } }),
        "3 comments on the PR wait for you. Act on the message above first. Then you can sort them.",
      ],
      ["an unpushed commit", waits({}, { head: "d".repeat(40) }), null],
      [
        "an unpushed commit with groups to send",
        waits({ groups: groups.slice(0, 1) }, { head: "d".repeat(40) }),
        "3 comments on the PR wait for you. You can sort them after the push.",
      ],
      [
        "an unpushed commit with groups to send and replies",
        waits({ groups }, { head: "d".repeat(40) }),
        "3 comments on the PR wait for you. You can sort them after you push and post the replies.",
      ],
      [
        "conflicts",
        waits({}, {}, { bases: moved(0, { conflicted: true }) }),
        "3 comments on the PR wait for you. You can sort them after the update and the push.",
      ],
      [
        "a changed base",
        waits({}, {}, { bases: moved(0, { changed: true }) }),
        "3 comments on the PR wait for you. You can sort them after the update and the push.",
      ],
      [
        "an asked update",
        waits({}, {}, { bases: moved(), needsBase: { reason: "the new parser API" } }),
        "3 comments on the PR wait for you. You can sort them after the update and the push.",
      ],
      [
        "another PR of the part failed",
        { ...rows.open, repos: REPOS, parts: twoPrs(onLib), prs: [lib(), { ...MAIN, state: "failed", error: "Refused." }] },
        "2 comments on PR #8 of PROJ/lib wait for you. You can sort them after all PRs are open.",
      ],
      [
        "a merged submodule PR with an old pointer",
        {
          ...rows.open,
          repos: REPOS,
          parts: twoPrs(onLib),
          prs: [lib({ state: "merged", pointer: "task_branch" }), opened(MAIN, 101)],
        },
        "2 comments on PR #8 of PROJ/lib wait for you. You can sort them after PROJ/repo points at the merged commit.",
      ],
      [
        "a submodule PR while the main PR is not open",
        {
          ...rows.ready,
          repos: REPOS,
          parts: [part({ state: "self_reviewed", comments: [onPr({ pr: 4, repo: "lib", prId: 8, ...onLib })] })],
          prs: [lib(), MAIN],
        },
        "2 comments on PR #8 of PROJ/lib wait for you. You can sort them after all PRs are open.",
      ],
      ["a running sort", waits({ sort: SORT }), null],
      ["a running sort, and an unpushed commit", waits({ sort: SORT }, { head: "d".repeat(40) }), null],
      ["sorted, and no new comment", waits({ fresh: [], groups }), null],
      ["groups that need no fix beside a final reply", waits({ fresh: [], groups: [...groups.slice(2), ...finals(1)] }), null],
      [
        "only a comment that needs your decision",
        waits({ fresh: [], groups: [{ ...groups[0], threads: [row(1, null, { verdict: "decision" })] }] as typeof groups }),
        null,
      ],
      [
        "sorted, and the groups cannot go while a step runs",
        waits({ fresh: [], groups }, {}, { canInstruct: false, steps: [instruct({ state: "running", endedAt: null })] }),
        "3 comment groups wait for you. You can send or answer them when this step ends.",
      ],
      [
        "each comment has a draft, and a commit is not pushed",
        waits({ fresh: [], groups: ready(3, "new") }, { head: "d".repeat(40) }),
        null,
      ],
      ["the PR merged", waits({}, { prState: "MERGED", state: "merged" }), null],
      ["nothing waits", waits({ fresh: [] }), null],
    ];

    test.each(LINES)("%s", (_, t, line) => {
      expect(single(t)).toBe(line);
    });

    test("after a click with nothing to sort: no comment waits, each has a draft, or the app no longer changes the PR", () => {
      expect(single(waits({ fresh: [] }), {}, 5)).toBe("No comment on the PR waits for you.");
      expect(single(waits({ fresh: [], groups: ready(3, "accepted") }), {}, 5)).toBe("Each comment on the PR has a reply draft.");
      const gone = [{ key: "9:t1", n: 1, threads: [row(1, null, { state: "none" })] }];
      expect(single(waits({ fresh: [], groups: gone }), {}, 5)).toBe("No comment on the PR waits for you.");
      expect(single(waits({}, { prState: "MERGED", state: "merged" }), {}, 5)).toBe(
        "The app no longer changes this PR. Answer its comments on the PR.",
      );
    });

    // The states of the table in each mix of comment facts, with a part that has two PRs too.
    test("the line never shows together with an offered sort, and comments that wait never go without one of them", () => {
      let sorts = 0;
      for (const [state, t] of LINES)
        for (const fresh of [0, 1, 3].map(ids))
          for (const more of [[], finals(1)])
            for (const list of [more, [...groups, ...more]]) {
              const mixed = {
                ...t,
                parts: t.parts.map((p) => ({ ...p, comments: (p.comments ?? []).map((c) => ({ ...c, fresh, groups: list })) })),
              };
              const v = view(mixed);
              const offered = [v.primary, v.second, ...v.more].some((a) => a?.kind === "sort-comments");
              const line = single(mixed, {}, 5);
              if (offered) sorts++;
              expect([state, offered && line !== null]).toEqual([state, false]);
              if (fresh.length && state !== "the PR merged" && !state.startsWith("a running sort"))
                expect([state, offered || line !== null]).toEqual([state, true]);
            }
      expect(sorts).toBeGreaterThan(0);
    });

    // Parts of a plan: part 13 has the comments.
    const c13 = { comments: [onPr({ fresh: ids(2) })] };
    const open13 = p13({ state: "pr_open", remotePr: 52, prState: "OPEN", pushed: HEAD, ...c13 });
    const sub = (t: TaskDto, p: TaskPartDto | null, at: number | null = null) => {
      const focus = p ?? defaultFocus(t);
      return commentsLine(t, focus, subtaskView(t, p, SUB_OPTS), at);
    };

    test("another part has the focus: the line names the part with the comments", () => {
      const t = subTask([p12(), open13, p14({ state: "self_reviewed", head: "d".repeat(40) })]);
      expect(sub(t, null)).toBe("2 comments on the PR of ABC-13 (2 of 3) wait for you. Select that part in the list to see the next step.");
      // In the part itself, the sort is the main button.
      expect(subtaskView(t, open13, SUB_OPTS).primary?.kind).toBe("sort-comments");
      expect(sub(t, open13)).toBeNull();
    });

    // The button of the PR starts the sort only where the Task view offers it.
    test("the PR starts the sort only where the task offers it: beside a push, and when the PR waits for a sort", () => {
      const at = (t: TaskDto, pr = 5) => sortOffered(t, { part: currentPart(t)?.id ?? 0, pr }, SUB_OPTS);
      const beside = ["one comment and an unpushed commit", "an unpushed commit"];
      for (const [state, t] of LINES) expect([state, at(t), at(t, 4)]).toEqual([state, beside.includes(state), false]);
      expect(at(waits())).toBe(true);
      // Another PR of the part waits while this one is sorted: "Sort the comments" would not sort this one.
      const mixed = { ...rows.open, repos: REPOS, prs: [lib(), opened(MAIN, 101)] };
      const parts = [part({ ...PR_PART, comments: [onPr({ pr: 4, repo: "lib", prId: 8, ...onLib }), onPr({ groups })] })];
      expect([at({ ...mixed, parts }, 4), at({ ...mixed, parts })]).toEqual([true, false]);
      // The part of the PR decides, not the part that has the default focus.
      const t = subTask([p12(), open13, p14({ state: "self_reviewed", head: "d".repeat(40) })]);
      expect(defaultFocus(t)?.id).toBe(14);
      expect([sortOffered(t, { part: 13, pr: 5 }, SUB_OPTS), sortOffered(t, { part: 14, pr: 5 }, SUB_OPTS)]).toEqual([true, false]);
    });

    test("another part holds the reason", () => {
      const t = subTask([p12(), open13, p14({ state: "implementing" })], { blocked: { ...red, part: 14 } });
      expect(sub(t, open13)).toBe("2 comments on the PR wait for you. Act on ABC-14 (3 of 3) first. Then you can sort them.");
    });

    test("the lower part merged: the move comes first", () => {
      const p = { ...open13, lower: { key: "ABC-12", how: "merge" as const } };
      const t = subTask([p12({ state: "merged" }), p]);
      expect(sub(t, p)).toBe("2 comments on the PR wait for you. You can sort them after you move ABC-13 to main.");
    });
  });

  test("the small state line hides when the status starts with the same words", () => {
    const ask = "Needs you: Claude asks to allow a command";
    expect(sameWords(ask, `${ask}: bun install.`)).toBe(true);
    expect(sameWords("Needs you: 2 comments", "2 comments on the PR wait for you.")).toBe(true);
    // The state tells more, or something else.
    expect(sameWords(`${ask}, and 1 more`, `${ask}.`)).toBe(false);
    expect(sameWords("Needs you: 2 comment groups", "1 group to fix, 1 to answer.")).toBe(false);
    expect(sameWords("Building part 1 of 1", "Claude builds part 1 of 12.")).toBe(false);
    expect(sameWords("Building part 1", "Building part 12.")).toBe(false);
  });

  test("the toast of Fix on a finding names the Tell box, and says so when the box is not available", () => {
    expect(findingToast("open", R)).toEqual({
      title: "Claude fixes this finding only in the task",
      description: "Describe the finding in “Tell Claude”.",
    });
    expect(findingToast("none", R).description).toBe("“Tell Claude” is not available now. The message at the top of the task says why.");
  });

  test("Following (comments): Claude works on the PR comments; Stop only", () => {
    const t = { ...rows.open, canInstruct: false, steps: [comments({ state: "running", endedAt: null })] };
    expect(shape(view(t))).toEqual({
      status: "Claude works on the PR comments for your change.",
      primary: null,
      more: ["Stop"],
      screen: "build",
    });
  });

  // task-comments.md section 3.4: a reason or a conflict never stops an earlier answer.
  test("a blocked part keeps Post N replies in the More menu, and a running step does not", () => {
    const at = (t: TaskDto) => shownView(t, null, SUB_OPTS).view;
    const red = { kind: "red" as const, step: null, text: "Needs you: the tests fail." };
    const labels = (v: TaskView) => v.more.map((a) => a.label);
    const blocked = at({ ...withC({ groups: finals(2) }), blocked: red });
    expect(labels(blocked)).toContain("Post 2 replies");
    expect(labels(at({ ...withC({ groups: finals(1) }), bases: moved(0, { conflicted: true }) }))).toContain("Post 1 reply");
    expect(labels(at(withC({ groups: finals(1) })))).not.toContain("Post 1 reply");
    const step = instruct({ state: "running", endedAt: null });
    expect(labels(at({ ...withC({ groups: finals(1) }), canInstruct: false, steps: [step] }))).toEqual(["Stop", "Abandon the task"]);
  });

  test("AC-PRG315: Finish while nothing works after the plan approval, and Abandon last in each open state", () => {
    const o = { runner: R, forge: "Bitbucket", tracker: "Tracker", now: NOW };
    const ends = (t: TaskDto, focus: number | null = null) => {
      const v = shownView(t, focus, o).view;
      expect(v.more.at(-1)).toEqual({ kind: "abandon", label: "Abandon the task" });
      return [v.primary, ...v.more].flatMap((a) => (a && ["stop", "finish", "abandon"].includes(a.kind) ? [a.kind] : []));
    };
    const built = building({ parts: [part({ state: "self_reviewed", head: "b".repeat(40) })] });
    expect(ends(built)).toEqual(["finish", "abandon"]);
    // A part of a parts plan names the whole task in the label.
    const parts = subTask([p12(), p14({ state: "pr_open", remotePr: 114, prState: "OPEN" })]);
    for (const p of parts.parts) expect(ends({ ...parts, state: "ready" }, p.id)).toEqual(["finish", "abandon"]);
    // The server refuses Finish while a step runs, also a step of another part.
    expect(ends({ ...built, working: true })).toEqual(["stop", "abandon"]);
    expect(ends({ ...parts, working: true }, parts.parts[1]?.id)).toEqual(["abandon"]);
    const red = { kind: "red", step: null, text: "Needs you: the tests fail." } as const;
    expect(ends(building({ blocked: red }))).toEqual(["stop", "finish", "abandon"]);
    // A message that waits behind a reason is no work, so the server takes Finish.
    const waits = instruct({ state: "waiting", run: null, endedAt: null });
    expect(ends(building({ blocked: red, steps: [waits] }))).toEqual(["stop", "finish", "abandon"]);
    for (const state of ["interview", "spec_draft"] as const) {
      expect(ends(task({ state }))).toEqual(["stop", "abandon"]);
      expect(ends(task({ state: "stopped", stoppedFrom: state }))).toEqual(["abandon"]);
    }
    expect(ends(building({ state: "stopped", stoppedFrom: "implementing" }))).toEqual(["finish", "abandon"]);
    const v = shownView(building({ state: "done" }), null, o).view;
    expect([v.primary, v.more]).toEqual([null, []]);
  });

  test("AC-PRG315: the confirm names each fact that applies and no other, and a merged task finishes at once", () => {
    const o = { runner: R, forge: "Bitbucket", live: false };
    const [head, old] = ["b".repeat(40), "a".repeat(40)];
    const back = "“Reopen the task” brings it back. Claude then starts a new session.";
    const lines = (...l: string[]) => [...l, back].join("\n");
    const both = (t: TaskDto, live = false) => {
      const text = closeConfirm(t, "abandoned", { ...o, live })?.text;
      expect(closeConfirm(t, "finished", { ...o, live })?.text).toBe(text as string);
      return text;
    };
    const text = (...parts: TaskPartDto[]) => both(building({ parts }));
    const p = part({ branch: "task/ABC-12", state: "self_reviewed", head, pushed: null });
    const one = building({ parts: [p] });
    expect(closeConfirm(one, "finished", o)).toMatchObject({ title: "Finish ABC-12?", confirm: "Finish the task" });
    expect(closeConfirm(one, "abandoned", o)).toMatchObject({ title: "Abandon ABC-12?", confirm: "Abandon the task" });
    const local = "The work on task/ABC-12 is not on the server. It stays on this computer.";
    const pr = "PR #101 stays open on Bitbucket. The app no longer follows it.";
    expect(text(p)).toBe(lines(local));
    const open = { ...p, state: "pr_open" as const, remotePr: 101, prState: "OPEN" };
    expect(text({ ...open, pushed: head })).toBe(lines(pr));
    expect(text({ ...open, pushed: old })).toBe(lines(pr, local));
    const two = { ...p, id: 8, ord: 2, branch: "task/ABC-12-2", remotePr: 102, state: "pr_open" as const, prState: "OPEN", pushed: head };
    expect(text({ ...open, pushed: head }, two)).toBe(lines("PRs #101 and #102 stay open on Bitbucket. The app no longer follows them."));
    // A declined PR is not open. Its unpushed commits are still named.
    expect(text({ ...open, state: "declined", prState: "DECLINED", pushed: old })).toBe(lines(local));
    // A PR that the app did not create has no local work, and a planned part has no branch.
    const later = part({ id: 9, ord: 2, state: "planned" });
    expect(text({ ...open, adopted: true, pushed: null }, later)).toBe(lines(pr, "Not built: ABC-12 (2 of 2)."));
    // Before the build, the only part of a task is no news.
    expect(text(part({ state: "planned" }))).toBe(back);
    expect(both(task({ state: "interview", parts: [] }))).toBe(back);
    expect(both(one, true)).toBe(lines("Claude stops its work now.", local));
    // A run that waits for the run slot does no work.
    const slot = { kind: "slot", step: null, text: "Waiting for a free run." } as const;
    expect(both({ ...one, blocked: slot }, true)).toBe(lines(local));
    const grant = { ...one, parts: [{ ...open, pushed: head }, later], settings: { ...one.settings, autoOpen: true } };
    expect(both(grant)).toBe(lines(pr, "Not built: ABC-12 (2 of 2).", "The app no longer opens PRs by itself."));

    const merged = part({ state: "merged", remotePr: 101, prState: "MERGED", head, pushed: head });
    expect(closeConfirm(building({ state: "ready", parts: [merged] }), "finished", o)).toBeNull();
    expect(closeConfirm(building({ state: "ready", parts: [merged] }), "abandoned", o)?.text).toBe(back);
    // A commit that is in no merged PR is named, also after the merge.
    const main = { ...merged, branch: "task/ABC-12" };
    const lib = prRow({ taskRepo: 4, repo: "lib", part: main.id, role: "submodule", state: "merged", remotePr: 7, head, pushed: old });
    const after = (r: TaskPrDto) => closeConfirm({ ...building({ state: "ready", parts: [main] }), prs: [r] }, "finished", o)?.text;
    expect(after(lib)).toBe(lines(local.replace("ABC-12 is", "ABC-12 in PROJ/lib is")));
    // same: the head is the merge commit, which is on the server.
    expect(after({ ...lib, same: true })).toBeUndefined();
  });

  test("a stopped comment run never refills the Tell box, and its note names no box", () => {
    const note = "Stopped. The app undid the work on the PR comments, so it wrote no Fixed-in draft.";
    const t = { ...rows.open, steps: [comments({ state: "cancelled", result: "stopped", notes: [note] })] };
    expect(stoppedSend(t)).toBeNull();
    expect(view(t).detail).toBe(note);
    // A Stop before the run started: the server note says that the text is back in the box, which is false for comments.
    const queued = {
      ...rows.open,
      steps: [
        comments({
          run: null,
          state: "cancelled",
          result: "stopped",
          notes: ["Stopped. The message did not run. The text is back in the box."],
        }),
      ],
    };
    expect([stoppedSend(queued), view(queued).detail]).toEqual([null, "Stopped. The PR comments did not go to Claude."]);
  });

  test("the Log result of a comment run counts the verdicts", () => {
    const s = comments({
      result: "no_change",
      verdicts: [
        { thread: 101, verdict: "fixed", reason: "Renamed." },
        { thread: 102, verdict: "cannot", reason: "Generated." },
        { thread: 103, verdict: "fixed", reason: "Renamed." },
      ],
    });
    expect(verdictText(s)).toBe("2 fixed, 1 not possible");
    expect(sendResult({ send: s, steps: [] }, R)).toBe("Claude changed no file. Comments: 2 fixed, 1 not possible.");
    // A run from before the order of the user.
    expect(verdictText(comments({ verdicts: [{ thread: 102, verdict: "pushback", reason: "Fine." }] }))).toBe("1 pushed back");
  });
});

// docs/plans/review-v2/jenkins-logs.md section 2, AC-JL9: the red-build rows of a task PR, one test each. The paste dialog has its test in
// tests/e2e/task-ci.e2e.ts.
describe("AC-JL9: the red-build rows of a task PR", () => {
  const HEAD = "a".repeat(40);
  const URL_7 = "https://ci.example.invalid/job/app/7/";
  const failedBuild = (url: string | null = URL_7, head = HEAD): BuildDto => ({
    head,
    state: "failed",
    counts: { successful: 0, inProgress: 0, failed: 1, cancelled: 0, unknown: 0 },
    builds: [{ name: "app build", state: "FAILED", url }],
    readAt: NOW,
  });
  const red = (o: Partial<TaskPartDto> = {}) =>
    building({ state: "ready", parts: [part({ ...PR_PART, pr: 5, build: failedBuild(), ...o })] });
  const ci = (o: Partial<PartCiDto> = {}): PartCiDto[] => [
    {
      step: 30,
      pr: 5,
      head: HEAD,
      build: { name: "app build", url: URL_7 },
      state: "other",
      why: "The package mirror is down",
      lines: ["ERROR: cannot reach the package mirror"],
      target: "On main: app build failed.",
      error: null,
      summary: null,
      ...o,
    },
  ];
  const look = (o: Omit<Partial<TaskStepDto>, "id" | "kind">, result: CiLook["result"] = null, error: string | null = null) =>
    step({
      id: 30,
      kind: "question",
      part: 7,
      item: "ci",
      detail: stepDetail.parse({
        look: {
          pr: 5,
          head: HEAD,
          build: { name: "app build", url: URL_7 },
          log: "30.log",
          facts: [],
          target: "On main: app build passed.",
          result,
          error,
        },
      }),
      ...o,
    });
  const ciSend = (o: Parameters<typeof instruct>[0] & { ci?: { cause: "code" | "infra"; quote: string; found: boolean } | null }) =>
    step({
      ...instruct(o),
      item: "B1",
      detail: stepDetail.parse({
        instruct: {
          text: "Fix the build of part 1",
          part: 7,
          blockedBefore: null,
          result: o.result ?? null,
          purpose: "ci",
          ci: {
            pr: 5,
            head: HEAD,
            build: { name: "app build", url: URL_7 },
            source: "paste",
            text: "Build failed.",
            result: o.ci ?? null,
          },
        },
        notes: o.notes ?? [],
      }),
    });

  test("the build-failed row: Let Claude find the cause on the part, then Go to the build and Go to the PR", () => {
    const v = view(red());
    expect(shape(v)).toEqual({
      status: "The build of your PR failed: app build.",
      primary: "Let Claude find the cause",
      more: ["Go to the build", "Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect([v.primary?.kind, v.primary?.part, v.more[0]?.kind, v.needsYou]).toEqual(["find-cause", 7, "go-build", true]);
    // spec.md section 6.12, part wait c: a PR outside the app waits for its author, not for the user.
    expect(shape(view(red({ adopted: true })))).toMatchObject({ primary: "Go to the PR", more: ["Finish the task"] });
    // New commits that are not on the server come first: the build is of the old head.
    expect(view(red({ head: "d".repeat(40) })).primary?.kind).toBe("push");
    // After a push and before the sync reads the new PR head, the build is of an older commit, which the server refuses.
    const pushed = "d".repeat(40);
    expect(shape(view(red({ head: pushed, pushed })))).toMatchObject({
      primary: "Go to the build",
      more: ["Go to the PR", "Finish the task"],
    });
  });

  test("the following row: Claude fixes the build of part 1; Stop only", () => {
    const t = { ...red(), canInstruct: false, steps: [ciSend({ state: "running", endedAt: null })] };
    expect(shape(view(t))).toEqual({ status: "Claude fixes the build of part 1.", primary: null, more: ["Stop"], screen: "build" });
  });

  test("the looking row: Claude looks for the cause of the red build app build; Stop only", () => {
    const t = { ...red(), canInstruct: false, working: true, steps: [look({ state: "running", endedAt: null })] };
    expect(shape(view(t))).toEqual({
      ...{ status: "Claude looks for the cause of the red build app build.", primary: null, more: ["Stop"] },
      screen: "build",
    });
    expect(stageBadge(t, { id: 7, state: "pr_open" })).toBe("Cause of a red build");
  });

  test("the findings: the cause with its lines and the target branch, and the fix that fits it", () => {
    const other = view(red({ ci: ci() }));
    expect(shape(other)).toEqual({
      status: "Nothing to fix here. Something else broke app build: The package mirror is down.",
      primary: "Go to the build",
      more: ["Fix it anyway", "Look for the cause again", "Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect([other.needsYou, other.detail]).toEqual([true, null]);
    expect(other.red?.shown?.ci?.lines).toEqual(["ERROR: cannot reach the package mirror"]);
    const change = view(red({ ci: ci({ state: "change", why: "The test needs the new name.", lines: [], target: null }) }));
    expect(shape(change)).toMatchObject({
      status: "This PR broke app build: The test needs the new name.",
      primary: "Let Claude fix it",
      more: ["Go to the build", "Look for the cause again", "Go to the PR", "Finish the task"],
    });
    expect([change.primary?.kind, change.primary?.part, change.primary?.red?.ci?.step]).toEqual(["fix-build", 7, 30]);
    expect(shape(view(red({ ci: ci({ state: "unclear", why: "Claude gave no cause." }) })))).toMatchObject({
      status: "Claude cannot tell what broke app build: Claude gave no cause.",
      primary: "Go to the build",
    });
  });

  test("a failed look offers Try again, a fix without a change keeps Claude's words, and another PR or build gives the first row", () => {
    const failed = view(red({ ci: ci({ state: "failed", why: null, lines: [], error: "Claude reached the turn cap." }) }));
    expect([failed.status, failed.primary?.label, failed.primary?.kind]).toEqual([
      "Claude could not look for the cause of app build: Claude reached the turn cap.",
      "Try again",
      "find-cause",
    ]);
    const same = view(red({ ci: ci({ state: "no_change", summary: "The mirror is down." }) }));
    expect([same.status, same.primary?.kind]).toEqual(["Claude changed no file for app build: The mirror is down.", "go-build"]);
    for (const o of [{ pr: 99 }, { build: { name: "QA tests", url: null } }])
      expect(view(red({ ci: ci(o) })).status).toBe("The build of your PR failed: app build.");
  });

  // The QA build of the same commit, and a red build of the PR of a submodule.
  const twoRed = (url: string | null = "https://ci.example.invalid/job/qa/12/"): BuildDto => ({
    ...failedBuild(),
    counts: { successful: 1, inProgress: 0, failed: 2, cancelled: 0, unknown: 0 },
    builds: [
      { key: "app", name: "app build", state: "FAILED", url: URL_7 },
      { key: "qa", name: "QA tests", state: "FAILED", url },
      { key: "mac", name: "macOS build", state: "SUCCESSFUL", url: null },
    ],
  });
  const QA = { build: { key: "qa", name: "QA tests", url: null } };

  test("two red builds: the status names both, and one button lets the user pick; a cut or missing list still counts them", () => {
    const v = view(red({ build: twoRed() }));
    expect(shape(v)).toEqual({
      status: "2 builds of your PR failed: app build, QA tests.",
      primary: "Let Claude find the cause",
      more: ["Go to the PR", "Finish the task"],
      screen: "pr",
    });
    expect([v.primary?.red, v.red]).toEqual([undefined, { shown: null, others: [] }]);
    const cut = { ...twoRed(), counts: { ...twoRed().counts, failed: 5 } };
    expect(view(red({ build: cut })).status).toBe("5 builds of your PR failed: app build, QA tests, and 3 more.");
    // With one named build, or with a finding as the status, the text counts the others too.
    const one = { ...failedBuild(), counts: { ...failedBuild().counts, failed: 3 } };
    expect(view(red({ build: one })).status).toBe("The build of your PR failed: app build. 2 more failed builds are not listed.");
    expect(view(red({ build: { ...one, builds: [] } })).status).toBe("The build of your PR failed. 2 more failed builds are not listed.");
    expect(view(red({ build: { ...cut, counts: { ...cut.counts, failed: 3 } }, ci: ci(QA) })).status).toBe(
      "Nothing to fix here. Something else broke QA tests: The package mirror is down. 1 more failed build is not listed.",
    );
    const none = view(red({ build: { ...failedBuild(), builds: null }, ci: ci() }));
    expect([none.status, none.red?.shown?.build]).toEqual([
      "Nothing to fix here. Something else broke app build: The package mirror is down.",
      null,
    ]);
  });

  test("one finding of two red builds: it has the status and the main button, and the other build keeps its own row", () => {
    const v = view(red({ build: twoRed(), ci: ci(QA) }));
    expect([v.status, v.primary?.label, v.red?.shown?.name]).toEqual([
      "Nothing to fix here. Something else broke QA tests: The package mirror is down.",
      "Go to the build",
      "QA tests",
    ]);
    expect(v.red?.others.map((b) => [b.text, b.acts.map((a) => a.label)])).toEqual([
      ["app build failed.", ["Let Claude find the cause", "Go to the build"]],
    ]);
    // The newest look decides, and the older finding stays with its fix.
    const app = {
      build: { key: "app", name: "app build", url: null },
      step: 29,
      state: "change" as const,
      why: "The test needs the new name.",
    };
    const both = view(red({ build: twoRed(), ci: [...ci(QA), ...ci(app)] }));
    expect(both.red?.shown?.name).toBe("QA tests");
    expect(both.red?.others.map((b) => [b.text, b.acts[0]?.label, b.acts[0]?.red?.ci?.step])).toEqual([
      ["This PR broke app build: The test needs the new name.", "Let Claude fix it", 29],
    ]);
  });

  test("a red build of a submodule PR waits for the user too, and with several PRs the repository name comes first", () => {
    const sub = { ...opened(LIB, 12), build: { ...failedBuild(), head: LIB.head as string } };
    const main = { ...opened(MAIN, 101), pr: 5 };
    const t = (o: Partial<TaskPartDto>, lib: TaskPrDto = sub) =>
      building({ state: "ready", repos: REPOS, prs: [lib, main], parts: [part({ ...PR_PART, ...o })] });
    const v = view(t({}));
    expect([v.status, v.needsYou, v.primary?.red?.pr]).toEqual([
      "The build of your PR failed: PROJ/lib app build.",
      true,
      sub.pr as number,
    ]);
    expect(view(t({ build: twoRed() })).status).toBe(
      "3 builds of your PRs failed: PROJ/repo app build, PROJ/repo QA tests, PROJ/lib app build.",
    );
    expect(view(t({ ci: ci({ pr: sub.pr as number }) })).status).toBe(
      "Nothing to fix here. Something else broke PROJ/lib app build: The package mirror is down.",
    );
    // A merged PR needs nobody.
    expect(view(t({}, { ...sub, state: "merged", pointer: "merged_commit" })).primary?.kind).toBe("go-pr");
  });

  test("a finding stays below another wait of the PR; before the push it offers no look and no fix", () => {
    const at = (o: Partial<TaskPartDto>) => {
      const t = red({ build: twoRed(), ci: [...ci({ ...QA, state: "fixed" }), ...ci({ step: 29 })], ...o });
      return shownView(t, null, SUB_OPTS).view;
    };
    const push = at({ head: "d".repeat(40) });
    expect(push.primary?.kind).toBe("push");
    expect(push.red?.others.map((b) => [b.text, b.acts.map((a) => a.kind)])).toEqual([
      ["Nothing to fix here. Something else broke app build: The package mirror is down.", ["go-build"]],
      ["Claude changed the code for QA tests. The build runs again after the push.", ["go-build"]],
    ]);
    // A red build without a look has no row here. The build line names it.
    expect(at({ head: "d".repeat(40), ci: [] }).red).toBeUndefined();
  });

  test("a fix that ended with no result keeps the cause", () => {
    const v = view(red({ ci: ci({ state: "fixing" }) }));
    expect([v.status, v.primary?.label, v.primary?.kind]).toEqual([
      "Claude did not finish the fix of app build. The cause: The package mirror is down.",
      "Try the fix again",
      "fix-build",
    ]);
  });

  test("the Log row of a look names it, with the finding and its lines, or with the error", () => {
    const html = (s: TaskStepDto) =>
      renderToStaticMarkup(createElement(LogTab, { t: { ...red(), steps: [s] }, runner: R, onRunLog: () => {} }));
    const found = html(look({ state: "ok" }, { caused: "change", why: "The test needs the new name.", lines: ["ERROR: no name"] }));
    expect(found).toContain(">Cause of a red build<");
    expect(found).toContain("This PR broke app build: The test needs the new name.");
    expect(found).toContain("ERROR: no name</code>");
    expect(found).toContain("On main: app build passed.");
    expect(html(look({ state: "failed" }, null, "The run failed."))).toContain("The run failed.");
  });

  test("the Log row of a red-build run names it, with the cause, the quote, and the found mark", () => {
    const html = (s: TaskStepDto) =>
      renderToStaticMarkup(createElement(LogTab, { t: { ...red(), steps: [s] }, runner: R, onRunLog: () => {} }));
    const found = html(ciSend({ result: "no_change", ci: { cause: "infra", quote: "ERROR: no mirror", found: true } }));
    expect(found).toContain(">Red build<");
    expect(found).toContain("Fix the build of part 1");
    expect(found).toContain('data-ci-found="true"');
    expect(found).toContain("Cause: outside the code. Claude quotes:");
    expect(found).toContain("ERROR: no mirror</code> The app found this line in the log.");
    const lost = html(
      ciSend({
        result: "no_change",
        ci: { cause: "code", quote: "Build failed.", found: false },
        notes: ["The app did not find this line in the log."],
      }),
    );
    expect(lost).toContain("Cause: the code.");
    expect(lost).not.toContain("The app found this line");
    expect(lost).toContain("The app did not find this line in the log.");
    expect(stoppedAt({ ...red(), steps: [ciSend({ state: "cancelled", result: "stopped" })] })).toBe("Stopped at: the red build.");
  });
});

// docs/plans/review-v2/self-approved-plans.md sections 3.1, 5.1, and 12 (SA-3, AC-SA4, AC-SA13): a large plan that the user approves
// alone builds as parts without keys, one PR each, on the part engine.
describe("self-approved large plans (self-approved-plans.md sections 3.1 and 5.1)", () => {
  const stack = (parts: TaskPartDto[], o: Partial<TaskDto> = {}) =>
    task({
      key: "ABC-10",
      title: "Split the cache work",
      state: "implementing",
      size: "large",
      settings: { planReview: "self" },
      parts,
      ...o,
    });
  const s1 = (o: Partial<TaskPartDto> = {}) =>
    part({ id: 21, ord: 1, title: "Part one", branch: "task/ABC-10-1-part-one", baseBranch: "main", start: "base", ...o });
  const s2 = (o: Partial<TaskPartDto> = {}) =>
    part({
      id: 22,
      ord: 2,
      title: "Part two",
      branch: "task/ABC-10-2-part-two",
      baseBranch: "task/ABC-10-1-part-one",
      start: "stack",
      after: 21,
      state: "planned",
      head: null,
      ...o,
    });

  test("AC-SA4, spec-pr-path.md section 2: the plan review choice shows only for a medium or large plan of a task without sub-tasks", () => {
    expect(reviewChoice(task(), "large")).toBe(true);
    expect(reviewChoice(task(), "medium")).toBe(true);
    expect(reviewChoice(task(), "small")).toBe(false);
    expect(reviewChoice(subTask([]), "large")).toBe(false);
  });

  // spec-pr-path.md section 4.1: the server partsPlan in tasks.ts gives the same answers.
  test("partsPlan: sub-tasks, large with either plan review, or medium for a spec PR; a plan without a choice builds one part", () => {
    expect(partsPlan(stack([]))).toBe(true);
    expect(partsPlan(subTask([]))).toBe(true);
    expect(partsPlan(stack([], { settings: { planReview: "spec-pr" } }))).toBe(true);
    expect(partsPlan(stack([], { settings: {} }))).toBe(false);
    expect(partsPlan(stack([], { size: "medium" }))).toBe(false);
    expect(partsPlan(stack([], { size: "medium", settings: { planReview: "spec-pr" } }))).toBe(true);
    expect(partsPlan(stack([], { size: "small", settings: { planReview: "spec-pr" } }))).toBe(false);
    // spec-pr-path.md section 4.8: a plan for a spec PR in spec_draft has no parts yet, so the header shows the size.
    expect(partsHeader(stack([], { settings: { planReview: "spec-pr" } }), "Tracker")).toBeNull();
  });

  test("AC-SA13: the header counts the parts, and a one-PR task shows its size", () => {
    expect(partsHeader(stack([s1(), s2()]), "Tracker")).toBe("Parts: 2, one PR each");
    expect(partsHeader(stack([s1()]), "Tracker")).toBe("Parts: 1");
    expect(partsHeader(building(), "Tracker")).toBeNull();
  });

  test("the header, the step strip, and the part labels count the same code parts; a done sub-task without a part stands apart", () => {
    const t = subTask([p12(), p13({ state: "merged" }), p14()]);
    expect(partsHeader(t, "Tracker")).toBe("Sub-tasks: 3 PRs, 1 done in Tracker");
    const n = subtaskTally(t.subtasks ?? [], t.parts);
    expect(n).toEqual({ build: 3, done: 1, tracker: 1 });
    expect(stepStrip({ ...t, stoppedFrom: null, subtasks: { done: n.done, total: n.build } }).steps[2]).toBe("Build sub-tasks (1 of 3)");
    expect(partLabel(t, p14())).toBe("ABC-14 (3 of 3)");
    // A part that builds a sub-task done in the tracker keeps it in the build count.
    expect(subtaskTally([sub("ABC-11", { category: "done" })], [p13({ keys: ["ABC-11"] })])).toEqual({ build: 1, done: 0, tracker: 0 });
    expect(partsHeader(subTask([p12(), p13(), p14()], { subtasks: [sub("ABC-12"), sub("ABC-13"), sub("ABC-14")] }), "Tracker")).toBe(
      "Sub-tasks: 3 PRs",
    );
    // Before the approval no part exists: the header counts the sub-tasks, as the plan sentence does, and the strip shows no count.
    expect(partsHeader(subTask([]), "Tracker")).toBe("Sub-tasks: 4");
    expect(stepStrip({ ...subTask([]), stoppedFrom: null, subtasks: { done: 0, total: 0 } }).steps[2]).toBe("Build sub-tasks");
  });

  test("AC-SA13: one row per part with the part label, Drop this part, and no tracker action", () => {
    const t = stack([
      s1({ state: "pr_open", remotePr: 41, waiting: ["Anna"] }),
      s2({ wait: "Waits for a review of ABC-10 (1 of 2).", waitKind: "review" }),
    ]);
    const rows = subtaskRows(t, SUB_OPTS);
    expect(rows.map((r) => [r.key, r.label, r.summary, r.text, r.actor, r.action?.label ?? null])).toEqual([
      ["ABC-10 (1 of 2)", "ABC-10 (1 of 2)", "Part one", "In review by Anna.", "Anna", "Go to the PR"],
      ["ABC-10 (2 of 2)", "ABC-10 (2 of 2)", "Part two", "Waits for a review of ABC-10 (1 of 2).", "Anna", "Start now"],
    ]);
    const planned = subtaskView(t, t.parts[1] ?? null, SUB_OPTS);
    expect([planned.status, planned.more.map((a) => a.label)]).toEqual([
      "ABC-10 (2 of 2): Waits for a review of ABC-10 (1 of 2).",
      ["Start now", "Drop this part"],
    ]);
    const open = subtaskView(t, t.parts[0] ?? null, SUB_OPTS);
    expect(open.more.map((a) => a.kind)).not.toContain("tracker-move");
    expect(open.more.map((a) => a.kind)).not.toContain("tracker-read");
    // A task with sub-tasks keeps its words.
    expect(subtaskView(subTask([p12(), p14()]), p14(), SUB_OPTS).more.map((a) => a.label)).toContain("Drop this sub-task");
  });

  test("the PR title and the PR target of a part follow the stack", () => {
    const t = stack([s1(), s2({ state: "self_reviewed", head: "d".repeat(40) })]);
    expect(prTitle(t, s2())).toBe("ABC-10 (part 2 of 2): Part two");
    expect(prTarget(t, s2())).toBe("task/ABC-10-1-part-one");
    expect(prTarget(t, s1())).toBe("main");
    const one = building({ settings: {}, size: "large" });
    expect(prTarget(one, part({ baseBranch: "other" }))).toBe("main");
    expect(prTitle(one, part())).toBe("ABC-12: Trim spaces in user names");
  });
});

// docs/plans/review-v2/spec-pr-path.md sections 3.3, 4.3, and 4.7 (SP-3, AC-SP12): the spec part (ord 0) is a part of the task. Its
// row, its view per state, and its names. Each action is one that the server takes in that state (loop.ts drop, skip, start).
describe("the spec part of a spec PR (spec-pr-path.md sections 3.3 and 4.3)", () => {
  const spec = (o: Partial<TaskPartDto> = {}) =>
    part({
      id: 30,
      ord: 0,
      kind: "spec",
      title: "Split the cache work",
      branch: "task/ABC-10-spec",
      baseBranch: "main",
      start: "base",
      state: "planned",
      head: null,
      ...o,
    });
  const code = (o: Partial<TaskPartDto> = {}) =>
    part({
      id: 31,
      ord: 1,
      title: "Split the cache work",
      branch: "task/ABC-10-split-the-cache-work",
      baseBranch: "task/ABC-10-spec",
      start: "stack",
      after: 30,
      state: "planned",
      head: null,
      ...o,
    });
  const specTask = (parts: TaskPartDto[], o: Partial<TaskDto> = {}) =>
    task({
      key: "ABC-10",
      title: "Split the cache work",
      state: "implementing",
      size: "medium",
      settings: { planReview: "spec-pr" },
      plan: { ...PLAN, approved: true },
      estimate: ESTIMATE,
      parts,
      ...o,
    });
  const open = (o: Partial<TaskPartDto> = {}) =>
    spec({ state: "pr_open", remotePr: 40, prState: "OPEN", head: "b".repeat(40), pushed: "b".repeat(40), waiting: ["Anna Lee"], ...o });
  const waits = code({ wait: "Waits for a review of ABC-10 (plan).", waitKind: "review" });
  const focus = (t: TaskDto) => subtaskView(t, null, SUB_OPTS);
  const labels = (v: TaskView) => [v.primary?.label ?? null, ...v.more.map((a) => a.label)];

  test("the names: ABC-10 (plan) in the label, the PR title, the confirm texts, and the session title; never part 0", () => {
    const t = specTask([open(), waits]);
    expect(partLabel(t, spec())).toBe("ABC-10 (plan)");
    expect(prTitle(t, spec())).toBe("ABC-10 (plan): Split the cache work");
    expect(partRef(t, spec())).toBe("ABC-10 (plan)");
    expect(sessionTitle(t, { part: 30 } as Parameters<typeof sessionTitle>[1], R)).toBe(`${R} session of ABC-10 (plan)`);
    expect(startNowConfirm(t, waits)).toEqual({
      title: "Start ABC-10 without approval?",
      text: "Colleagues have not approved the spec yet. Start building anyway?",
      confirm: "Start without approval",
    });
    expect(WITHOUT_SPEC_CONFIRM).toEqual({
      title: "Build without the spec PR?",
      text: "Colleagues will not review the plan.",
      confirm: "Build without a spec PR",
    });
    // A code part on a code part keeps the Start now confirm.
    const two = specTask([open(), code({ state: "pr_open", remotePr: 41 }), code({ id: 32, ord: 2, after: 31 })], { size: "large" });
    expect(startNowConfirm(two, code({ id: 32, ord: 2, after: 31 })).confirm).toBe("Start now");
  });

  test("the rows: the spec part comes first, and code part 1 starts without approval", () => {
    const rows = subtaskRows(specTask([open(), waits]), SUB_OPTS);
    expect(rows.map((r) => [r.label, r.text, r.actor, r.action?.kind ?? null, r.action?.label ?? null])).toEqual([
      ["ABC-10 (plan)", "In review by Anna Lee.", "Anna Lee", "go-pr", "Go to the spec PR"],
      ["ABC-10", "Waits for a review of ABC-10 (plan).", "Anna Lee", "start-now", "Start without approval"],
    ]);
    const declined = subtaskRows(specTask([spec({ state: "declined", remotePr: 40 }), waits]), SUB_OPTS)[0];
    expect([declined?.text, declined?.action?.kind, declined?.action?.label]).toEqual(["Declined.", "drop", "Build without a spec PR"]);
    const ready = subtaskRows(specTask([spec({ state: "self_reviewed", head: "b".repeat(40) }), waits]), SUB_OPTS)[0];
    expect([ready?.text, ready?.action?.kind, ready?.action?.label]).toEqual([
      "The plan is ready for colleagues.",
      "open-pr",
      "Open the spec PR…",
    ]);
  });

  test("planned and implementing: the app adds the plan files, and Build without a spec PR drops the planned part", () => {
    const planned = focus(specTask([spec(), code()]));
    expect([planned.status, labels(planned)]).toEqual([
      "ABC-10 (plan): The app adds the plan files next.",
      [null, "Build without a spec PR"],
    ]);
    expect(planned.more[0]).toMatchObject({ kind: "drop" });
    const busy = focus(specTask([spec({ state: "implementing" }), code()]));
    expect([busy.status, busy.running, labels(busy)]).toEqual(["The app adds the plan files of ABC-10 (plan).", true, [null, "Stop"]]);
  });

  test("the empty plan reason: Continue stays first, and Build without a spec PR skips the part", () => {
    const text = "Needs you: the target already holds the plan files.";
    const t = specTask([spec({ state: "implementing" }), code()], { blocked: { kind: "error", cause: "app", step: null, part: 30, text } });
    const v = focus(t);
    expect(v.status).toBe(text);
    expect([v.primary?.kind, v.primary?.label]).toEqual(["resume", "Continue"]);
    expect(v.more.map((a) => [a.kind, a.label])).toContainEqual(["skip", "Build without a spec PR"]);
    expect(v.more.at(-1)?.kind).toBe("stop");
  });

  // spec-pr-path.md SP-4 (user answer 2026-12-12): the target changed the parts of the plan. The exits are Build without a spec PR and
  // Stop, never Continue (loop.ts formOf answers 409). An open spec PR takes neither drop nor skip, so its view says to decline it first.
  test("SP-4, the changed parts: Build without a spec PR and Stop, and an open spec PR is declined first", () => {
    const text = "Needs you: main changed the parts of the plan of ABC-10. Stop the task, or build without a spec PR.";
    const moved = (p: TaskPartDto, at: number | null = 4) =>
      focus(
        specTask([p, waits], {
          blocked: { kind: "error", cause: "plan_parts", step: at, part: 30, text },
          steps: [step({ id: 4, kind: "update", part: 30 })],
        }),
      );
    const acts = (v: TaskView) => [v.primary, ...v.more].map((a) => [a?.kind ?? null, a?.label ?? null, a?.part ?? null]);
    const ready = moved(spec({ state: "self_reviewed", head: "b".repeat(40) }));
    expect([ready.status, ready.detail, ready.needsYou]).toEqual([text, null, true]);
    expect(acts(ready)).toEqual([
      ["skip", "Build without a spec PR", 30],
      ["see-why", "See why", null],
      ["stop", "Stop", null],
    ]);
    // No Start without approval: the reason holds code part 1, and the start route answers 409.
    for (const state of ["pr_open", "changes_requested", "approved"] as const) {
      const v = moved(open({ state }));
      expect([state, v.status, v.detail]).toEqual([state, text, "Decline the spec PR in Forge first. Then build without it."]);
      expect([state, acts(v)]).toEqual([
        state,
        [
          ["go-pr", "Go to the spec PR", null],
          ["see-why", "See why", null],
          ["stop", "Stop", null],
        ],
      ]);
    }
    const declined = moved(spec({ state: "declined", remotePr: 40, prState: "DECLINED" }));
    expect([declined.detail, acts(declined)]).toEqual([
      null,
      [
        ["drop", "Build without a spec PR", 30],
        ["see-why", "See why", null],
        ["stop", "Stop", null],
      ],
    ]);
    // The build driver sets the reason again with no step after a Stop and a Resume (loop.ts planMoved).
    expect(acts(moved(spec({ state: "self_reviewed", head: "b".repeat(40) }), null))).toEqual([
      ["skip", "Build without a spec PR", 30],
      ["stop", "Stop", null],
    ]);
    // A merged spec PR leaves Stop only.
    expect(acts(moved(open({ state: "merged" }), null))).toEqual([["stop", "Stop", null]]);
    // The row of the spec part gives the reason and the same first exit, never "Open the spec PR…".
    const row = (p: TaskPartDto) =>
      subtaskRows(specTask([p, waits], { blocked: { kind: "error", cause: "plan_parts", step: null, part: 30, text } }), SUB_OPTS)[0];
    const rowOf = (p: TaskPartDto) => {
      const r = row(p);
      return [r?.text, r?.actor, r?.action?.kind ?? null, r?.action?.label ?? null];
    };
    expect(rowOf(spec({ state: "self_reviewed", head: "b".repeat(40) }))).toEqual([text, "You", "skip", "Build without a spec PR"]);
    expect(rowOf(open())).toEqual([text, "You", "go-pr", "Go to the spec PR"]);
    expect(rowOf(spec({ state: "declined", remotePr: 40 }))).toEqual([text, "You", "drop", "Build without a spec PR"]);
  });

  // spec-pr-path.md SP-5 (user answer 2026-12-12): code part 1 started early on the spec branch and has no PR. The server drops a declined
  // spec part then (loop.ts upperOf, repoint), so the plan part offers Build without a spec PR. An open spec PR is declined first.
  test("SP-5, an early code part: a declined spec part offers Build without a spec PR, and an open one is declined first", () => {
    const text = "Needs you: main changed the parts of the plan of ABC-10. Stop the task, or build without a spec PR.";
    const early = code({ state: "self_reviewed", head: "c".repeat(40) });
    const moved = (p: TaskPartDto) => specTask([p, early], { blocked: { kind: "error", cause: "plan_parts", step: null, part: 30, text } });
    const acts = (v: TaskView) => [v.primary, ...v.more].map((a) => [a?.kind ?? null, a?.label ?? null, a?.part ?? null]);
    const declined = moved(spec({ state: "declined", remotePr: 40, prState: "DECLINED" }));
    for (const v of [focus(declined), subtaskView(declined, spec({ state: "declined" }), SUB_OPTS)])
      expect([v.status, v.detail, acts(v)]).toEqual([
        text,
        null,
        [
          ["drop", "Build without a spec PR", 30],
          ["stop", "Stop", null],
        ],
      ]);
    expect(subtaskRows(declined, SUB_OPTS).map((r) => [r.label, r.action?.kind ?? null, r.action?.label ?? null])).toEqual([
      ["ABC-10 (plan)", "drop", "Build without a spec PR"],
      ["ABC-10", "open-pr", "Push and open the PR…"],
    ]);
    const open1 = focus(moved(open()));
    expect([open1.detail, acts(open1)]).toEqual([
      "Decline the spec PR in Forge first. Then build without it.",
      [
        ["go-pr", "Go to the spec PR", null],
        ["stop", "Stop", null],
      ],
    ]);
  });

  // spec-pr-path.md SP-6 (user answer 2026-12-12): code part 1 has an open PR on the spec branch. The confirm of Build without a spec PR
  // names that PR and both branches, and the drop sends move true. Every other spec part keeps the plain confirm. A merged spec part
  // with changed parts gives Stop only, and its server text names no other exit.
  test("SP-6: the confirm moves the code PR on the spec branch, and a merged spec part waits with Stop only", () => {
    const declined = spec({ state: "declined", remotePr: 40, prState: "DECLINED" });
    const pr = code({ state: "pr_open", remotePr: 41, prState: "OPEN", head: "c".repeat(40), pushed: "c".repeat(40) });
    expect(withoutSpecConfirm(specTask([declined, pr]), declined, "Forge")).toEqual({
      title: "Build without the spec PR?",
      text: "Move PR #41 of ABC-10 from task/ABC-10-spec to main? Forge can remove its approvals. The PR then also holds the plan commit. Colleagues will not review the plan.",
      confirm: "Move to main",
      move: true,
    });
    for (const state of ["changes_requested", "approved"] as const)
      expect([state, withoutSpecConfirm(specTask([declined, { ...pr, state }]), declined, "Forge").move]).toEqual([state, true]);
    // No PR, a declined code PR, a PR on another branch, an adopted PR, or a spec part that is not declined: the plain confirm.
    const plain = [
      [declined, code({ state: "self_reviewed", head: "c".repeat(40) })],
      [declined, { ...pr, state: "declined" as const }],
      [declined, { ...pr, baseBranch: "main" }],
      [declined, { ...pr, adopted: true }],
      [spec({ state: "planned" }), pr],
    ];
    for (const [s, c] of plain)
      expect(withoutSpecConfirm(specTask([s as TaskPartDto, c as TaskPartDto]), s as TaskPartDto, "Forge")).toBe(WITHOUT_SPEC_CONFIRM);
    // The plan part with the reason offers Build without a spec PR (drop), which opens this confirm.
    const text = "Needs you: main changed the parts of the plan of ABC-10. Stop the task, or build without a spec PR.";
    const v = focus(specTask([declined, pr], { blocked: { kind: "error", cause: "plan_parts", step: null, part: 30, text } }));
    expect([v.status, v.primary?.kind, v.primary?.label, v.primary?.part]).toEqual([text, "drop", "Build without a spec PR", 30]);
    // A merged spec part: the reason of SP-6 has no Build without a spec PR, and the view and the row give Stop only.
    const merged = "Needs you: main changed the parts of the plan of ABC-10 after the spec PR merged. Stop the task.";
    const m = specTask([open({ state: "merged", prState: "MERGED" }), waits], {
      blocked: { kind: "error", cause: "plan_parts", step: null, part: 30, text: merged },
    });
    const mv = focus(m);
    expect([mv.status, [mv.primary, ...mv.more].map((a) => a?.kind ?? null)]).toEqual([merged, ["stop"]]);
    const row = subtaskRows(m, SUB_OPTS)[0];
    expect([row?.text, row?.action]).toEqual([merged, null]);
  });

  test("self_reviewed: Open the spec PR first, with Build without a spec PR", () => {
    const v = focus(specTask([spec({ state: "self_reviewed", head: "b".repeat(40) }), code()]));
    expect([v.status, v.primary?.kind, v.primary?.label, v.needsYou]).toEqual([
      "The plan is ready for colleagues.",
      "open-pr",
      "Open the spec PR…",
      true,
    ]);
    expect(v.more.map((a) => [a.kind, a.label])).toContainEqual(["skip", "Build without a spec PR"]);
    expect(v.more.some((a) => a.kind === "fix-points")).toBe(false);
    expect(tellBox(specTask([spec({ state: "self_reviewed", head: "b".repeat(40) }), code()]), spec({ state: "self_reviewed" }))).not.toBe(
      "none",
    );
  });

  test("pr_open: colleagues review the plan; Start without approval starts code part 1, and the approved gate hides it", () => {
    const gate = { pass: false, why: "Waits for approvals: 0 of 2." };
    const v = focus(specTask([open({ gate }), waits]));
    expect([v.status, v.primary?.label]).toEqual(["Colleagues review the plan as a PR. Waits for approvals: 0 of 2.", "Go to the spec PR"]);
    expect(v.more.map((a) => [a.kind, a.label, a.part ?? null])).toEqual([
      ["start-now", "Start without approval", 31],
      ["stop", "Stop", null],
    ]);
    const plain = focus(specTask([open(), waits]));
    expect(plain.status).toBe("Colleagues review the plan as a PR. Waiting for Anna Lee's review.");
    const approved = focus(specTask([open({ state: "approved", gate: { pass: true, why: "Approved." } }), waits]));
    expect(approved.more.some((a) => a.kind === "start-now")).toBe(false);
    expect(approved.primary?.label).toBe("Go to the spec PR");
  });

  test("pr_open with a failed build: the spec PR reads no build, so no Let Claude find the cause", () => {
    const failed: BuildDto = {
      head: "b".repeat(40),
      state: "failed",
      counts: { successful: 0, inProgress: 0, failed: 1, cancelled: 0, unknown: 0 },
      builds: [{ name: "app build", state: "FAILED", url: null }],
      readAt: NOW,
    };
    const v = focus(specTask([open({ build: failed }), waits]));
    expect([v.primary, ...v.more].some((a) => a?.kind === "find-cause")).toBe(false);
    // The same build on code part 1 offers the look.
    const red = focus(
      specTask([open({ state: "merged" }), code({ ...PR_PART, head: "a".repeat(40), build: { ...failed, head: "a".repeat(40) } })]),
    );
    expect(red.primary?.kind).toBe("find-cause");
  });

  test("declined: Build without a spec PR drops the part, and Stop stays", () => {
    const v = focus(specTask([spec({ state: "declined", remotePr: 40, prState: "DECLINED" }), waits]));
    expect([v.status, v.primary?.kind, v.primary?.label, v.needsYou]).toEqual([
      "ABC-10 (plan): the PR was declined.",
      "drop",
      "Build without a spec PR",
      true,
    ]);
    expect(v.more.map((a) => a.kind)).toEqual(["stop"]);
  });

  test("Run setup again: the spec part runs no setup; a code part keeps it", () => {
    const ready = spec({ state: "self_reviewed", head: "b".repeat(40) });
    const t = specTask([ready, code()], { canSetup: true });
    expect(withSetup(t, ready, focus(t)).more.some((a) => a.kind === "setup")).toBe(false);
    const built = code({ state: "self_reviewed", head: "a".repeat(40) });
    const c = specTask([spec({ state: "approved", remotePr: 40, gate: { pass: true, why: "Approved." } }), built], { canSetup: true });
    expect(withSetup(c, built, subtaskView(c, built, SUB_OPTS)).more.some((a) => a.kind === "setup")).toBe(true);
  });

  test("changes_requested: Tell Claude edits the plan, and Start without approval stays; merged and dropped show no action", () => {
    const asks = specTask([open({ state: "changes_requested", gate: { pass: false, why: "Anna Lee asks for changes." } }), waits]);
    const v = focus(asks);
    expect([v.status, v.primary?.kind, v.primary?.label, v.needsYou]).toEqual([
      "ABC-10 (plan): Anna Lee asks for changes. Tell Claude what to change.",
      "tell",
      `Tell ${R}`,
      true,
    ]);
    expect(v.more.map((a) => [a.kind, a.label, a.part ?? null])).toEqual([
      ["go-pr", "Go to the spec PR", null],
      ["start-now", "Start without approval", 31],
      ["stop", "Stop", null],
    ]);
    const row = subtaskRows(asks, SUB_OPTS)[0];
    expect([row?.text, row?.actor, row?.action?.kind]).toEqual(["Anna Lee asks for changes.", "You", "tell"]);
    for (const [state, text, word] of [
      ["merged", "Merged.", "merged"],
      ["abandoned", "Dropped.", "dropped"],
    ] as const) {
      const t = specTask([spec({ state }), code({ state: "implementing" })]);
      const done = subtaskView(t, t.parts[0] ?? null, SUB_OPTS);
      expect([done.status, done.primary, done.more]).toEqual([`ABC-10 (plan): ${word}.`, null, []]);
      expect(subtaskRows(t, SUB_OPTS)[0]).toMatchObject({ text, actor: "No one", action: null });
    }
  });

  test("the focus: the spec part while it is open, then code part 1", () => {
    expect(defaultFocus(specTask([open(), waits]))?.id).toBe(30);
    expect(defaultFocus(specTask([open({ state: "merged" }), code({ state: "implementing" })]))?.id).toBe(31);
  });

  test("the Tasks row: the plan, then the review of the plan, then the declined spec PR needs you", () => {
    const row = (spec: TaskRowDto["progress"]["spec"], o: Partial<TaskRowDto["progress"]> = {}, blocked: TaskDto["blocked"] = null) => {
      const { interview: _i, plan: _p, ...r } = specTask([]);
      return rowStatus({
        ...r,
        blocked,
        progress: {
          planReady: false,
          checking: false,
          part: 0,
          parts: 1,
          waits: [],
          working: false,
          merged: false,
          building: [],
          held: 0,
          checklist: 0,
          spec,
          ...o,
        },
      });
    };
    expect(row("implementing")).toEqual({ text: "Working on the plan", needsYou: false });
    expect(row("pr_open")).toEqual({ text: "Waiting for a review of the plan", needsYou: false });
    expect(row("declined", { waits: [{ part: 1, kind: "spec-declined", n: null, head: null }] })).toEqual({
      text: "Needs you: the spec PR is declined",
      needsYou: true,
    });
    expect(row("self_reviewed", { waits: [{ part: 1, kind: "open-pr", n: null, head: null }] })).toEqual({
      text: "Needs you: push and open the PR",
      needsYou: true,
    });
    // A code part that started without approval builds.
    expect(row("pr_open", { building: [1] }).text).not.toBe("Waiting for a review of the plan");
    // spec-pr-path.md SP-4: the target changed the parts of the plan.
    expect(row("pr_open", {}, { kind: "error", cause: "plan_parts", step: null, part: 30, text: "x" })).toEqual({
      text: "Needs you: the parts of the plan changed",
      needsYou: true,
    });
  });

  test("the step strip: Spec review for medium and large; Build is not current before the approval", () => {
    const strip = (t: TaskDto) => stepStrip({ ...t, stoppedFrom: null, subtasks: null, planReview: t.settings.planReview });
    for (const size of ["medium", "large"] as const) {
      const review = strip(specTask([open(), waits], { size }));
      expect(review.steps.slice(0, 3)).toEqual(["Questions", "Plan", "Spec review"]);
      expect(review.steps[3]).toStartWith(size === "medium" ? "Build" : "Build parts");
      expect(review.current).toBe(2);
    }
    expect(strip(specTask([open({ state: "approved" }), waits])).current).toBe(3);
    // Start without approval starts code part 1, and Build is the current step.
    expect(strip(specTask([open(), code({ state: "implementing" })])).current).toBe(3);
    expect(strip(specTask([open()], { settings: { planReview: "self" } })).steps).not.toContain("Spec review");
  });
});

// docs/plans/review-v2/merged-below.md, ML-3: the PR of ABC-13 merged into the branch of ABC-12.
describe("a PR that merged into the branch of another part (merged-below.md, Texts)", () => {
  const INTO = "feature/ABC-12-lock";
  const away = (state: NonNullable<TaskPartDto["away"]>["state"]) => ({ pr: 52, into: INTO, lower: "ABC-12", state });
  const low = (o: Partial<TaskPartDto> = {}) => p12({ adopted: false, branch: INTO, pushed: "a".repeat(40), ...o });
  const up = (state: NonNullable<TaskPartDto["away"]>["state"], o: Partial<TaskPartDto> = {}) =>
    p13({
      state: "pr_open",
      remotePr: 52,
      prState: "MERGED",
      pushed: "a".repeat(40),
      start: "stack",
      after: 12,
      baseBranch: INTO,
      away: away(state),
      ...o,
    });
  // After MISSED: no PR, and the branch is on the server.
  const missed = (o: Partial<TaskPartDto> = {}) => up("gone", { state: "self_reviewed", remotePr: null, prState: null, ...o });
  const look = (t: TaskDto, id: number) => {
    const row = subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === id);
    const v = shownView(t, id, SUB_OPTS).view;
    return { row: [row?.text, row?.actor, row?.action?.label ?? null], v, more: v.more.map((a) => a.label) };
  };
  const T1 = `PR #52 merged into ${INTO}, the branch of ABC-12. main gets it when ABC-12 merges.`;
  const T2 = `PR #52 merged into ${INTO}. The app checks whether main has it.`;
  const T3 = `PR #52 merged into ${INTO}, but main does not have ABC-13. Move ABC-13 to main, then open a new PR.`;
  const T5 = `ABC-13 merged into ${INTO}, but the PR of ABC-12 is declined. Open that PR again on Forge, or finish the task.`;
  const T7 = `PR #52 merged into ${INTO}, but main does not have ABC-13. Open a PR from ${INTO} to main on Forge. When main has the change, drop ABC-13 here.`;

  test("T1, AC-PRG167: a wait for the part below, in each state with a PR, also merged by an older version", () => {
    for (const state of ["pr_open", "changes_requested", "approved", "declined", "merged"] as const) {
      const t = subTask([low(), up("waits", { state })]);
      const { row, v, more } = look(t, 13);
      expect([state, ...row]).toEqual([state, T1, "Anna", null]);
      expect([v.status, v.primary, v.needsYou]).toEqual([`ABC-13 (2 of 2): ${T1}`, null, false]);
      expect(more).toContain("Go to the PR");
      expect(more).not.toContain("Drop this sub-task");
    }
    expect(look(subTask([low({ state: "approved", waiting: [] }), up("waits")]), 13).row[1]).toBe("The merger");
  });

  test("T2, AC-PRG167: the app checks the target after the part below merged", () => {
    const { row, v } = look(subTask([low({ state: "merged" }), up("checks")]), 13);
    expect(row).toEqual([T2, "The app", null]);
    expect([v.status, v.primary, v.needsYou]).toEqual([`ABC-13 (2 of 2): ${T2}`, null, false]);
  });

  test("T3, AC-PRG168: the main button is the update when it is needed, else the move, then Open PR", () => {
    const moved = [{ taskRepo: 1, branch: "main", newCommits: 2, conflicted: false, changed: false }];
    const at = (o: Partial<TaskPartDto>) => look(subTask([low({ state: "merged" }), missed(o)]), 13);
    // Before the base check ends, the page knows no merge kind.
    const first = at({});
    expect(first.row).toEqual([T3, "You", "Move ABC-13 to main"]);
    expect([first.v.status, first.v.detail, first.v.primary?.kind, first.v.needsYou]).toEqual([
      `ABC-13 (2 of 2): ${T3}`,
      null,
      "move",
      true,
    ]);
    expect(first.more).not.toContain("Go to the PR");
    const squash = at({ lower: { key: "ABC-12", how: "squash" }, bases: moved });
    expect([squash.row[2], squash.v.primary]).toEqual(["Update from main", { kind: "update", label: "Update from main" }]);
    expect(squash.v.detail).toStartWith("ABC-12 merged. Update ABC-13 from main first. Forge squashed ABC-12");
    const merge = at({ lower: { key: "ABC-12", how: "merge" }, bases: moved });
    expect([merge.v.primary?.kind, merge.v.detail]).toEqual(["move", "ABC-12 merged with a merge commit, so ABC-13 needs no git work."]);
    // After the move, the part has the target as its base and no away.
    const free = at({ baseBranch: "main", away: undefined });
    expect([free.row[0], free.v.primary?.kind]).toEqual(["Ready. Push it and open its PR.", "open-pr"]);
    // The next sync cycle takes the old PR from the part, and only then the server takes the move.
    const early = look(subTask([low({ state: "merged" }), up("gone")]), 13);
    expect([early.row, early.v.primary]).toEqual([[T3, "You", null], null]);
  });

  test("T4, AC-PRG167: a planned part on top has the reason of the server, and nothing starts it now", () => {
    const wait = `Waits for ABC-13. Its PR merged into ${INTO}, and main does not have it yet.`;
    const top = p14({ start: "stack", after: 13, wait });
    expect(look(subTask([low(), up("waits"), top]), 14).row).toEqual([wait, "Anna", null]);
    const { row, more } = look(subTask([low({ state: "merged" }), missed(), top]), 14);
    expect(row).toEqual([wait, "You", null]);
    expect(more).not.toContain("Start now");
  });

  test("T5, AC-PRG167: the part below is declined with the code inside: both rows say so, and no Drop, which the server refuses", () => {
    const t = subTask([low({ state: "declined", prState: "DECLINED" }), up("waits")]);
    const below = look(t, 12);
    expect(below.row).toEqual([T5, "You", "Go to the PR"]);
    expect([below.v.status, below.v.primary?.kind, below.v.needsYou]).toEqual([`ABC-12 (1 of 2): ${T5}`, "go-pr", true]);
    expect(below.more).not.toContain("Drop this sub-task");
    expect(below.more).toContain("Finish the task");
    expect(look(t, 13).row).toEqual([T5, "You", null]);
  });

  test("T7, AC-PRG167: a tracked part has Drop as its way out, and the Tasks row does not say declined", () => {
    const p = up("gone", { adopted: true, state: "declined" });
    const { row, v, more } = look(subTask([low({ state: "merged" }), p]), 13);
    expect(row).toEqual([T7, "You", "Drop this sub-task"]);
    expect([v.status, v.primary]).toEqual([`ABC-13 (2 of 2): ${T7}`, null]);
    expect(more).toContain("Drop this sub-task");
    const facts: PartFacts = { ...p, busy: false, lower: false, prs: [], asked: false };
    expect(partWait(facts)?.kind).toBe("lower");
    expect(partWait({ ...facts, adopted: false })).toBeNull();
    expect(partWait({ ...facts, prState: "DECLINED" })?.kind).toBe("declined");
  });

  test("AC-PRG167: an away part counts as merged nowhere: the parent hint, the counts, the steps, the Jira hint, and the end text", () => {
    const parts = [low({ state: "merged" }), up("gone", { state: "merged" })];
    const t = subTask(parts, { state: "ready" });
    expect(parentHint(t, "Tracker")).toBeNull();
    expect(parentHint(subTask([low({ state: "merged" }), p13({ state: "merged" })]), "Tracker")).toStartWith("All sub-tasks merged.");
    expect(subtaskTally(t.subtasks ?? [], parts).done).toBe(1);
    expect(stepStrip({ size: "large", state: "ready", stoppedFrom: null, parts }).steps).toContain("Build parts (2 of 2)");
    expect(
      stepStrip({ size: "large", state: "ready", stoppedFrom: null, parts: [up("gone", { state: "merged" }), low()] }).steps,
    ).toContain("Build parts (1 of 2)");
    expect(subtaskRows(subTask([low(), up("waits")]), SUB_OPTS).find((r) => r.part?.id === 13)?.hint).toBeNull();
    // A done task stays done and says where the PR merged, without a next step.
    const done = subTask(parts, { state: "done" });
    const text = `PR #52 merged into ${INTO}, but main does not have ABC-13.`;
    expect(shownView(done, null, SUB_OPTS).view.status).toBe(`Done. All 2 PRs merged. ${text}`);
    expect(look(done, 13).row).toEqual([text, "No one", null]);
  });

  test("AC-PRG167: the default focus stays on the part that colleagues can merge", () => {
    expect(defaultFocus(subTask([low({ state: "approved" }), up("waits")]))?.id).toBe(12);
    expect(defaultFocus(subTask([low({ state: "merged" }), missed()]))?.id).toBe(13);
  });

  test("AC-PRG169: Skip this part for a pushed part without a PR; a started part on top or a part inside its branch hides it", () => {
    const labels = (o: Partial<TaskPartDto>, top: TaskPartDto[] = []) =>
      look(subTask([low({ state: "merged" }), missed(o), ...top]), 13).more;
    const free = { away: undefined, baseBranch: "main" };
    const on = { start: "stack" as const, after: 13, baseBranch: "feature/ABC-13-flush" };
    expect(labels({})).toContain("Skip this part");
    expect(labels(free)).toContain("Skip this part");
    expect(labels({ ...free, pushed: null })).not.toContain("Skip this part");
    expect(labels(free, [p14(on)])).toContain("Skip this part");
    for (const state of ["implementing", "self_reviewed", "pr_open", "declined"] as const)
      expect([state, labels(free, [p14({ ...on, state })]).includes("Skip this part")]).toEqual([state, false]);
    const inside = p14({ state: "pr_open", remotePr: 53, away: { pr: 53, into: "feature/ABC-13-flush", lower: "ABC-13", state: "waits" } });
    expect(labels(free, [inside])).not.toContain("Skip this part");
    expect(labels({ lower: { key: "ABC-12", how: "merge" }, away: undefined })).toContain("Skip this part");
  });

  test("AC-PRG262: Skip this part for a built part above a declined part, at each height, and only for the top part", () => {
    const more = (parts: TaskPartDto[], id: number) => look(subTask(parts), id).more.includes("Skip this part");
    const two = p13({ state: "self_reviewed", start: "stack", after: 12, baseBranch: INTO });
    const three = p14({ state: "self_reviewed", start: "stack", after: 13, baseBranch: two.branch });
    const one = low({ state: "declined", prState: "DECLINED" });
    expect(more([one, two], 13)).toBe(true);
    expect([more([one, two, three], 13), more([one, two, three], 14)]).toEqual([false, true]);
    // The part has another base, the part below has an open PR, or the server drops the spec part without a skip.
    expect(more([one, { ...two, baseBranch: "main" }], 13)).toBe(false);
    expect(more([low(), two], 13)).toBe(false);
    expect(more([{ ...one, kind: "spec" }, two], 13)).toBe(false);
  });

  test("AC-PRG170: a picked base branch gives the update, never a push, a retry, or a move that the server refuses", () => {
    const bases = [{ taskRepo: 1, branch: "release/2", newCommits: 0, conflicted: false, changed: true }];
    const at = (o: Partial<TaskPartDto>, prs: TaskPrDto[] = []) => look(subTask([p12(), p13({ bases, ...o })], { prs }), 13);
    const update = { kind: "update" as const, label: "Update from release/2" };
    const cases: Partial<TaskPartDto>[] = [
      { state: "self_reviewed" },
      { state: "pr_open", remotePr: 52, pushed: "c".repeat(40) },
      { state: "pr_open", remotePr: 52, pushed: "c".repeat(40), lower: { key: "ABC-12", how: "merge" } },
    ];
    for (const o of cases) {
      const { v, more } = at(o);
      expect(v.primary).toEqual(update);
      expect([v.primary, ...v.more].map((a) => a?.kind)).not.toContain("push");
      expect(more).not.toContain("Push and open the PR as is…");
    }
    const text = "The base branch is now release/2. Update the branch before the PR.";
    expect(at({ state: "self_reviewed" }).row).toEqual([text, "You", update.label]);
    const rows = [
      { ...prRow({ taskRepo: 2, repo: "lib", role: "submodule", state: "pr_open", remotePr: 8 }), part: 13 },
      { ...prRow({ taskRepo: 1, repo: "repo", role: "main", state: "failed", error: "x" }), part: 13 },
    ];
    expect(at({ state: "self_reviewed" }, rows).v.primary).toEqual(update);
  });

  test("AC-PRG195: a revert in that branch is in the row with its short commit, and the next click stays", () => {
    const reverted = `${"b".repeat(12)}ffff`;
    const undone = `Commit ${"b".repeat(12)} in that branch took the change out again.`;
    const gone = look(subTask([low({ state: "merged" }), missed({ away: { ...away("gone"), reverted } })]), 13);
    expect(gone.row).toEqual([
      `PR #52 merged into ${INTO}, but main does not have ABC-13. ${undone} Move ABC-13 to main, then open a new PR.`,
      "You",
      "Move ABC-13 to main",
    ]);
    expect(gone.v.primary?.kind).toBe("move");
    const waits = (o: Partial<TaskPartDto> = {}, l: Partial<TaskPartDto> = {}) =>
      look(subTask([low(l), up("waits", { away: { ...away("waits"), reverted }, ...o })]), 13).row;
    const at = `PR #52 merged into ${INTO}, the branch of ABC-12. ${undone}`;
    expect(waits()).toEqual([`${at} Revert that commit there, or move ABC-13 to main after ABC-12 merges.`, "Anna", null]);
    // The app cannot move a tracked PR.
    expect(waits({ adopted: true })[0]).toBe(`${at} Revert that commit there.`);
    expect(waits({}, { state: "declined", prState: "DECLINED" })[0]).toBe(`${T5} ${undone}`);
  });
  test("AC-PRG198: parts whose PRs merged into each other have the move, which alone ends the wait", () => {
    const t = subTask([low(), up("waits", { away: { ...away("waits"), loop: true } })]);
    const { row, v, more } = look(t, 13);
    const branch = t.parts[1]?.branch;
    const text = `PR #52 merged into ${INTO}, and the PRs of these parts merged into each other. Merge ${branch} into main on Forge, then move ABC-13 to main.`;
    expect(row).toEqual([text, "You", "Move ABC-13 to main"]);
    expect([v.status, v.primary?.kind, v.needsYou, v.screen]).toEqual([`ABC-13 (2 of 2): ${text}`, "move", true, "pr"]);
    expect(more).toContain("Go to the PR");
  });
  test("AC-PRG197: a part that the target can have already has the move in its row, and Open PR stays the main button", () => {
    const at = (o: Partial<TaskPartDto>, task: Partial<TaskDto> = {}) => {
      const t = subTask([low({ state: "merged" }), missed({ away: undefined, baseBranch: "main", ...o })], task);
      return { row: subtaskRows(t, SUB_OPTS).find((r) => r.part?.id === 13), primary: look(t, 13).v.primary?.kind };
    };
    const { row, primary } = at({ canSettle: true });
    expect([row?.action?.kind, row?.settle, primary]).toEqual(["open-pr", { kind: "move", label: "Move ABC-13 to main" }, "open-pr"]);
    expect(at({}).row?.settle).toBeUndefined();
    expect(at({ canSettle: true }, { state: "stopped" }).row?.settle).toBeUndefined();
  });
  test("AC-PRG194: the commits that no push sent show without a click, for each part and in a done task", () => {
    const unsent = "2 commits of ABC-12 are not on the server.";
    const parts = [low({ state: "merged", unsent }), p13({ state: "merged" })];
    for (const state of ["ready", "done"] as const) expect(unsentLines(subTask(parts, { state }))).toEqual([unsent]);
    expect(unsentLines(subTask([low(), up("waits")]))).toEqual([]);
  });
  test("a request for a repository of a part whose PR is in the branch of another part: only Go on without it", () => {
    const ask = {
      blocked: { kind: "repo" as const, step: 4, text: "Needs you: Claude needs another repository: PROJ/lib." },
      repoAsk: { step: 4, repo: "PROJ/lib", why: "" },
      steps: [step({ id: 4, kind: "instruct", part: 13 })],
    };
    const away = { pr: 101, into: "feature/ABC-12", lower: "ABC-12", state: "waits" as const };
    const kinds = (o: Partial<TaskPartDto>) => {
      const { view: v } = shownView(subTask([p12(), p13({ state: "pr_open", remotePr: 101, ...o })], ask), 13, SUB_OPTS);
      return [v.primary, v.second, ...v.more].map((a) => a?.kind).filter((k) => k === "add-repo" || k === "refuse-repo");
    };
    expect(kinds({})).toEqual(["add-repo", "refuse-repo"]);
    expect(kinds({ away })).toEqual(["refuse-repo"]);
  });

  test("AC-PRG193: a part whose PR is in the branch of another part offers no work that the server refuses; other parts keep it", () => {
    const work = ["tell", "update", "rerun", "setup", "repair", "find-cause", "fix-build", "get-commits"];
    const reasons = [
      null,
      { kind: "red", cause: "checks", step: 4, text: "Red." },
      { kind: "red", cause: "check_env", step: 4, text: "Red." },
      { kind: "question", cause: "red_before", step: 4, text: "Red before." },
      { kind: "update", step: 4, text: "The update stopped." },
    ] as TaskDto["blocked"][];
    const seen = (blocked: TaskDto["blocked"], o: Partial<TaskPartDto>) => {
      const check = step({ id: 4, kind: "check", part: 13, item: "checks", state: "failed" });
      const t = subTask([low(), up("waits", o)], {
        state: "ready",
        blocked,
        steps: [check],
        canSetup: true,
        canChecks: true,
        canInstruct: true,
      });
      const { view } = shownView(t, 13, SUB_OPTS);
      const acts = [view.primary, ...view.more].flatMap((a) => a ?? []);
      return { acts, work: acts.filter((a) => work.includes(a.kind)).map((a) => a.kind), box: tellBox(t, t.parts[1]) };
    };
    for (const b of reasons) {
      const { acts, work, box } = seen(b, {});
      expect([b?.kind, work, box]).toEqual([b?.kind, [], "none"]);
      // "Continue" clears the reason, once.
      expect(acts.filter((a) => a.kind === "resume").map((a) => a.label)).toEqual(b ? ["Continue"] : []);
      const free = seen(b, { away: undefined, prState: "OPEN" });
      expect([b?.kind, free.work.length > 0]).toEqual([b?.kind, true]);
    }
    expect(seen(null, { away: undefined, prState: "OPEN" }).box).toBe("open");
    // A failed build of another repository of the part keeps its link only.
    const build: BuildDto = {
      head: "a".repeat(40),
      state: "failed",
      counts: { successful: 0, inProgress: 0, failed: 1, cancelled: 0, unknown: 0 },
      builds: [{ name: "app build", state: "FAILED", url: null }],
      readAt: NOW,
    };
    const at = (o: Partial<TaskPartDto>) =>
      redBuilds(subTask([]), up("waits", { pr: 5, prState: "OPEN", head: build.head, pushed: build.head, build, ...o })).list.map(
        (x) => x.askable,
      );
    expect(at({})).toEqual([false]);
    expect(at({ away: undefined })).toEqual([true]);
  });
});
