// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The task and part states (docs/plans/review-v2/spec.md section 6.2) and the phase of a part (part-session.md section 9.3.3). XState v5 serves as a pure transition function only: the
// machines have no actions and no invoke, no code starts an actor, and no snapshot goes into SQLite. advance() (tasks.ts) is the
// only writer of task.state and task_part.state. A later change adds events and guards only, together with tests/tasks/machine.test.ts.
import { type AnyStateMachine, setup } from "xstate";
import type { TaskSize, TaskState } from "../../shared/task";

// The facts that the guards read. The app passes them; the machine stores nothing. openChecklist: a task_external row is open
// (task-builder-v2.md section 11.1, the FINISHED guard). Absent counts as false. closedFrom: task.closed_from (spec.md section 6.35).
// Absent counts as null. otherOpen: another repository of a merged part has an open PR, or commits and no PR (add-repo.md section 12.4).
// Absent counts as false. spec-pr-path.md section 3.2: the plan review choice is no machine fact.
export type TaskContext = {
  size: TaskSize | null;
  stoppedFrom: TaskState | null;
  openChecklist?: boolean;
  closedFrom?: TaskState | null;
  otherOpen?: boolean;
};
// gate: the part PR passed its review rules. unpushed: task_part.pushed is NULL. A continued branch holds the remote head there, so
// RESTART never needs a force push. Absent counts as false.
export type PartContext = { gate: boolean; unpushed?: boolean };

export const TASK_EVENTS = [
  "BUILD",
  "ASKED",
  "ANSWERED",
  "APPROVE",
  "START_BUILDING",
  "PART_READY",
  "LAST_PR_OPEN",
  "ALL_MERGED",
  "STOP",
  "RESUME",
  "FAIL",
  "CLOSE",
  // spec.md section 6.35: Undo of Close, and "Reopen the task".
  "REOPEN",
] as const;
export type TaskEvent = { type: (typeof TASK_EVENTS)[number] };

export const PART_EVENTS = [
  "START",
  "REVIEWED",
  "PR_OPENED",
  "CHANGES_REQUESTED",
  "GATE_PASSED",
  // spec.md section 6.20.7: a later sync finds that the part gate of an approved part fails.
  "GATE_FAILED",
  "MERGED",
  "DECLINED",
  "REOPENED",
  "ABANDON",
  // spec.md section 6.20.7: the plan approval follows an open or merged PR that the app did not create.
  "ADOPT_OPEN",
  "ADOPT_MERGED",
  // part-session.md section 9.3.2: "Start this part again" of a part that has no push.
  "RESTART",
  // merged-below.md: the PR merged into the branch of another part, and that part merged without the code.
  "MISSED",
] as const;
export type PartEvent = { type: (typeof PART_EVENTS)[number] };

// The user's Stop, or an error that no reason covers, stops a task in any of these states. Resume goes back to the state in stopped_from.
const RESUMABLE = ["interview", "spec_draft", "implementing", "ready"] as const satisfies TaskState[];
const halt = { STOP: "stopped", FAIL: "failed" } as const;
// spec.md section 6.35: the states whose CLOSE goes to done. REOPEN goes back to the state in closed_from.
export const CLOSABLE = ["ready", "stopped"] as const satisfies TaskState[];

// BUILD creates the task in the initial state (initialTransition). No state takes it: a second click opens the same task.
export const taskMachine = setup({
  types: { context: {} as TaskContext, events: {} as TaskEvent },
  guards: {
    sized: ({ context }) => context.size !== null,
    stoppedFrom: ({ context }, params: { state: TaskState }) => context.stoppedFrom === params.state,
    closedFrom: ({ context }, params: { state: TaskState }) => context.closedFrom === params.state,
    nothingLeft: ({ context }) => context.openChecklist !== true && context.otherOpen !== true,
  },
}).createMachine({
  id: "task",
  initial: "interview",
  context: { size: null, stoppedFrom: null },
  states: {
    interview: { on: { ASKED: "interview", ANSWERED: "spec_draft", ...halt } },
    // spec-pr-path.md section 3.2: a spec PR is a part of kind spec, so APPROVE always goes to implementing.
    spec_draft: { on: { APPROVE: { guard: "sized", target: "implementing" }, ...halt } },
    implementing: { on: { PART_READY: "implementing", LAST_PR_OPEN: "ready", ...halt } },
    // spec.md section 6.20.14: the approval of a changed plan adds a part to build.
    ready: {
      on: { ALL_MERGED: { guard: "nothingLeft", target: "done" }, CLOSE: "done", START_BUILDING: "implementing", ...halt },
    },
    stopped: {
      on: {
        RESUME: RESUMABLE.map((state) => ({ guard: { type: "stoppedFrom" as const, params: { state } }, target: state })),
        CLOSE: "done",
        FAIL: "failed",
      },
    },
    // Close of a done task sets closed_at only. A done task whose PRs merged has no closed_from, so it takes no REOPEN.
    done: {
      on: {
        CLOSE: "done",
        REOPEN: CLOSABLE.map((state) => ({ guard: { type: "closedFrom" as const, params: { state } }, target: state })),
      },
    },
    failed: { type: "final" },
  },
});

const restart = { RESTART: { guard: "unpushed", target: "implementing" } } as const;

export const partMachine = setup({
  types: { context: {} as PartContext, events: {} as PartEvent },
  guards: { gate: ({ context }) => context.gate, unpushed: ({ context }) => context.unpushed === true },
}).createMachine({
  id: "part",
  initial: "planned",
  context: { gate: false },
  states: {
    planned: { on: { START: "implementing", ABANDON: "abandoned", ADOPT_OPEN: "pr_open", ADOPT_MERGED: "merged" } },
    implementing: { on: { REVIEWED: "self_reviewed", ...restart, ABANDON: "abandoned" } },
    // MERGED: "Move" finds that the target has the code of a part whose PR missed it (merged-below.md rule 5).
    self_reviewed: { on: { PR_OPENED: "pr_open", MERGED: "merged", ...restart, ABANDON: "abandoned" } },
    // Bitbucket merges or declines a PR whatever the app's review rules say.
    pr_open: {
      on: {
        CHANGES_REQUESTED: "changes_requested",
        GATE_PASSED: { guard: "gate", target: "approved" },
        MERGED: "merged",
        DECLINED: "declined",
        MISSED: "self_reviewed",
      },
    },
    // A withdrawn "Needs work" with a failing gate goes back to pr_open (part-session.md G3).
    changes_requested: {
      on: {
        GATE_PASSED: { guard: "gate", target: "approved" },
        GATE_FAILED: "pr_open",
        MERGED: "merged",
        DECLINED: "declined",
        MISSED: "self_reviewed",
      },
    },
    approved: {
      on: {
        CHANGES_REQUESTED: "changes_requested",
        GATE_FAILED: "pr_open",
        MERGED: "merged",
        DECLINED: "declined",
        MISSED: "self_reviewed",
      },
    },
    merged: { on: { MISSED: "self_reviewed" } },
    // A user can open a declined PR again on Bitbucket, and merge it before the app looks.
    declined: { on: { REOPENED: "pr_open", MERGED: "merged", MISSED: "self_reviewed", ABANDON: "abandoned" } },
    abandoned: { type: "final" },
  },
});

export const EXTERNAL_EVENTS = ["DONE", "WAIVE", "REOPEN"] as const;
export type ExternalEvent = { type: (typeof EXTERNAL_EVENTS)[number] };

// task-builder-v2.md section 11.4: one checklist row (task_external.state). ADD is the insert in the initial state (initialTransition).
// No state is final, because the FINISHED guard of the task reads the states.
export const externalMachine = setup({ types: { events: {} as ExternalEvent } }).createMachine({
  id: "external",
  initial: "open",
  states: {
    open: { on: { DONE: "done", WAIVE: "waived" } },
    done: { on: { REOPEN: "open" } },
    waived: { on: { REOPEN: "open" } },
  },
});

export const ASK_EVENTS = ["ANSWER", "OVERRIDE", "REVERT"] as const;
export type AskEvent = { type: (typeof ASK_EVENTS)[number] };

// task-builder-v2.md section 11.3, the rows that TB-5a sends. RAISE is the insert in open, and ASSUME the insert in assumed. WITHDRAW
// waits for TB-6, so withdrawn has no row yet. ANSWER comes from the Questions form, OVERRIDE from POST /asks/:ask. REVERT comes from a
// Stop that undid the work of that change (spec.md AC-PRG39). An assumption that an earlier CONFIRM moved stays answered.
export const askMachine = setup({ types: { events: {} as AskEvent } }).createMachine({
  id: "ask",
  initial: "open",
  states: {
    open: { on: { ANSWER: "answered" } },
    assumed: { on: { OVERRIDE: "overridden" } },
    answered: { type: "final" },
    overridden: { on: { REVERT: "assumed" } },
    withdrawn: { type: "final" },
  },
});

export const PLAN_CHECK_EVENTS = ["CLEAN", "SHOWN", "REPAIR", "REPAIRED", "FAILED", "STOPPED"] as const;
export type PlanCheckEvent = { type: (typeof PLAN_CHECK_EVENTS)[number] };

// spec.md sections 6.22.5 and 6.22.6: task.docs_json.check of one plan version. The spec run finish writes the initial state. A repair
// that fails keeps the first plan, so FAILED in repairing gives shown. A new spec run replaces the docs and so ends the machine.
export const planCheckMachine = setup({ types: { events: {} as PlanCheckEvent } }).createMachine({
  id: "planCheck",
  initial: "pending",
  states: {
    pending: { on: { CLEAN: "clean", SHOWN: "shown", REPAIR: "repairing", FAILED: "failed", STOPPED: "stopped" } },
    repairing: { on: { REPAIRED: "repaired", FAILED: "shown", STOPPED: "stopped" } },
    clean: { type: "final" },
    shown: { type: "final" },
    repaired: { type: "final" },
    failed: { type: "final" },
    stopped: { type: "final" },
  },
});

export const PROPOSAL_EVENTS = ["APPROVE", "DISCARD", "DROP"] as const;
export type ProposalEvent = { type: (typeof PROPOSAL_EVENTS)[number] };
export type ProposalContext = { same: boolean };

// fix-setup-checks.md section 6.3: the decision of one command change (StepDetail.proposals[n].decision). The repair run adds it in the
// initial state (initialTransition). same: the approved command still equals old. DROP: Stop, Skip, Start this part again, or the end
// of the task.
export const proposalMachine = setup({
  types: { context: {} as ProposalContext, events: {} as ProposalEvent },
  guards: { same: ({ context }) => context.same },
}).createMachine({
  id: "proposal",
  initial: "open",
  context: { same: false },
  states: {
    open: { on: { APPROVE: { guard: "same", target: "approved" }, DISCARD: "discarded", DROP: "discarded" } },
    approved: { type: "final" },
    discarded: { type: "final" },
  },
});

export const REPO_ASK_EVENTS = ["ADD", "REFUSE"] as const;
export type RepoAskEvent = { type: (typeof REPO_ASK_EVENTS)[number] };
// live: the reason of the task has kind repo and names the step of the request, and no other driver works on the task. ready: every check
// of add-repo.md section 4.2 passed.
export type RepoAskContext = { live: boolean; ready: boolean };

// add-repo.md section 4.1: the request of one step (StepDetail.repoAsk.state). The run end writes the initial state. No other event of
// the task changes the stored state: a request without its reason has lapsed, and live is false for it.
export const repoAskMachine = setup({
  types: { context: {} as RepoAskContext, events: {} as RepoAskEvent },
  guards: { live: ({ context }) => context.live, ready: ({ context }) => context.live && context.ready },
}).createMachine({
  id: "repoAsk",
  initial: "open",
  context: { live: false, ready: false },
  states: {
    open: { on: { ADD: { guard: "ready", target: "added" }, REFUSE: { guard: "live", target: "refused" } } },
    added: { type: "final" },
    refused: { type: "final" },
  },
});

export const COMMAND_FIND_STATES = ["idle", "running", "open"] as const;
export type CommandFindState = (typeof COMMAND_FIND_STATES)[number];
// RESTART: the run recovery of an app start marks the run failed (run-rows.ts recover). No code sends it, and no row is written.
export const COMMAND_FIND_EVENTS = ["FIND", "FOUND", "NONE", "FAILED", "STOPPED", "RESTART", "DECIDED", "DROP"] as const;
export type CommandFindEvent = { type: (typeof COMMAND_FIND_EVENTS)[number] };
// startable: the task is implementing or ready, and it has its own list. No command reason waits, and the pool has a slot. live: the
// task is implementing or ready at the run end. decidable: each change has a choice, and the task is implementing or ready. No driver
// runs, no approved change is stale, and the list after the changes is valid.
export type CommandFindContext = { startable: boolean; live: boolean; decidable: boolean };

// find-commands.md section 2.6: "Find the commands" of one task. The rows give the state. A running review_run with the key
// task:<id>:commands gives running. An open change in the newest finder row gives open. Else the state is idle. A refused event answers
// 409 and writes nothing.
export const commandFindMachine = setup({
  types: { context: {} as CommandFindContext, events: {} as CommandFindEvent },
  guards: {
    startable: ({ context }) => context.startable,
    live: ({ context }) => context.live,
    decidable: ({ context }) => context.decidable,
  },
}).createMachine({
  id: "commandFind",
  initial: "idle",
  context: { startable: false, live: false, decidable: false },
  states: {
    idle: { on: { FIND: { guard: "startable", target: "running" } } },
    running: {
      on: {
        FOUND: [{ guard: "live", target: "open" }, { target: "idle" }],
        NONE: "idle",
        FAILED: "idle",
        STOPPED: "idle",
        RESTART: "idle",
      },
    },
    open: { on: { DECIDED: { guard: "decidable", target: "idle" }, DROP: "idle" } },
  },
});

export const PHASES = [
  "idle",
  "setup",
  "baseline",
  "building",
  "checking",
  "fixing",
  "critic",
  "judging",
  "reviewing",
  "following",
  "updating",
  "resolving",
] as const;
export type Phase = (typeof PHASES)[number];

export const PHASE_EVENTS = [
  "GO",
  "UPDATE",
  "CLEAN",
  "WAIT",
  "STOPPED",
  "RUN_DONE",
  "RUN_CUT",
  // part-session.md section 9.3.3: a build run ended normally with open tasks left.
  "RUN_OPEN",
  "CHECKS_GREEN",
  "CHECKS_RED",
  "POINTS",
  "CONFLICT",
] as const;
export type PhaseEvent = { type: (typeof PHASE_EVENTS)[number] };

// part-session.md section 9.3.3, Context: the loop computes each fact from SQLite rows and the worktree before each send.
export const PHASE_GUARDS = [
  // jenkins-logs.md section 4: the driver of a look at a red build. No other driver sets it.
  "look",
  // fix-setup-checks.md section 6.1: a waiting repair row after the restart mark.
  "repair",
  "setup",
  "baseline",
  "follow",
  "run",
  "checks",
  "critic",
  "review",
  "firstCut",
  "continuesLeft",
  "afterUpdate",
  "redBefore",
  "triesLeft",
  "unchanged",
  "roundsLeft",
] as const;
export type PhaseContext = Record<(typeof PHASE_GUARDS)[number], boolean>;

const ended = { WAIT: "idle", STOPPED: "idle" } as const;
const cut = (state: Phase) => ({ RUN_CUT: [{ guard: "firstCut", target: state }, { target: "idle" }] }) as const;
const runDone = [{ guard: "unchanged", target: "idle" }, { target: "checking" }] as const;

// The phase of one part (part-session.md section 9.3.3). Flat, so machineMermaid prints it. GO takes the first guard that holds. A GO
// with no guard that holds is refused: the part has no work.
export const phaseMachine = setup({
  types: { context: {} as PhaseContext, events: {} as PhaseEvent },
  guards: Object.fromEntries(PHASE_GUARDS.map((k) => [k, ({ context }: { context: PhaseContext }) => context[k]])) as Record<
    (typeof PHASE_GUARDS)[number],
    (a: { context: PhaseContext }) => boolean
  >,
}).createMachine({
  id: "phase",
  initial: "idle",
  context: Object.fromEntries(PHASE_GUARDS.map((k) => [k, false])) as PhaseContext,
  states: {
    idle: {
      on: {
        GO: [
          // jenkins-logs.md section 4: before setup and baseline, so a question about a red build never starts the checks.
          { guard: "look", target: "following" },
          // fix-setup-checks.md section 6.1: before setup, so a repair runs before a setup that is due again.
          { guard: "repair", target: "following" },
          { guard: "setup", target: "setup" },
          { guard: "baseline", target: "baseline" },
          { guard: "follow", target: "following" },
          { guard: "run", target: "building" },
          { guard: "checks", target: "checking" },
          { guard: "critic", target: "critic" },
          { guard: "review", target: "reviewing" },
        ],
        UPDATE: "updating",
      },
    },
    setup: { on: { CLEAN: "idle", ...ended } },
    // A check that the app refuses (checks.ts runChecks, such as an unaccepted warning) waits with error/app in the baseline too.
    baseline: { on: { CLEAN: "idle", ...ended } },
    // RUN_OPEN: both rows end at idle. continuesLeft clears the way for the next GO; the other row sets the reason unfinished.
    building: {
      on: {
        RUN_DONE: "checking",
        RUN_OPEN: [{ guard: "continuesLeft", target: "idle" }, { target: "idle" }],
        ...cut("building"),
        ...ended,
      },
    },
    checking: {
      on: {
        CHECKS_GREEN: "idle",
        CHECKS_RED: [
          { guard: "afterUpdate", target: "idle" },
          { guard: "redBefore", target: "idle" },
          { guard: "triesLeft", target: "fixing" },
          { target: "idle" },
        ],
        ...ended,
      },
    },
    fixing: { on: { RUN_DONE: runDone, ...cut("fixing"), ...ended } },
    critic: { on: { POINTS: "judging", CLEAN: "idle", STOPPED: "idle" } },
    judging: { on: { RUN_DONE: "checking", ...cut("judging"), ...ended } },
    reviewing: { on: { POINTS: [{ guard: "roundsLeft", target: "judging" }, { target: "idle" }], CLEAN: "idle", ...ended } },
    following: { on: { RUN_DONE: runDone, ...cut("following"), ...ended } },
    updating: { on: { CLEAN: "checking", CONFLICT: "resolving", ...ended } },
    resolving: { on: { RUN_DONE: "updating", ...ended } },
  },
});

// part-session.md section 9.7, invariant 7: the events that no code sends yet, and the package that adds the sender.
export const RESERVED: Partial<Record<TaskEvent["type"] | PartEvent["type"] | PhaseEvent["type"], string>> = {
  FAIL: "none: part-session.md section 9.3.1 names no package",
};

type GuardConfig = string | { type: string; params?: Record<string, unknown> };
type TransitionConfig = string | { target: string; guard?: GuardConfig };
type NodeConfig = { type?: string; on?: Record<string, TransitionConfig | TransitionConfig[]> };

const guardText = (g: GuardConfig) => (typeof g === "string" ? g : [g.type, ...Object.values(g.params ?? {}).map(String)].join(" "));

// A Mermaid stateDiagram-v2 of a machine, from its config only. Each transition line names the event and its guard.
export function machineMermaid(machine: AnyStateMachine): string {
  const config = machine.config as { initial?: string; states?: Record<string, NodeConfig> };
  const lines = ["stateDiagram-v2", `  [*] --> ${config.initial}`];
  for (const [from, node] of Object.entries(config.states ?? {})) {
    for (const [event, t] of Object.entries(node.on ?? {}))
      for (const one of [t].flat()) {
        const { target, guard } = typeof one === "string" ? { target: one, guard: undefined } : one;
        lines.push(`  ${from} --> ${target}: ${event}${guard === undefined ? "" : ` if ${guardText(guard)}`}`);
      }
    if (node.type === "final") lines.push(`  ${from} --> [*]`);
  }
  return lines.join("\n");
}

// spec.md AC-PRG53: the item of the update row that guards the reset of "Start this part again".
export const RESTART_ITEM = "restart";

// ps4-plan.md section 1 item 5: the restart mark of a part. The guards of GO read only the rows after it. The baseline is exempt.
export const MARK = "COALESCE((SELECT MAX(id) FROM task_step WHERE part = $part AND kind = 'commit' AND item = 'restart'), 0)";
