// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The task and part machines (docs/plans/review-v2/spec.md section 6.2), the phase machine (part-session.md section 9.3.3), the
// command change decision machine (fix-setup-checks.md section 6.3), and
// advance(): every (state, event) pair, the guards, reachability, the senders, the purity rules, the Mermaid diagrams, and the writes
// with the version check (AC-B250 to AC-B252).
import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AnyStateMachine, initialTransition, transition } from "xstate";
import { openDb } from "../../src/server/storage/db";
import { insertStep, patchStep } from "../../src/server/tasks/implement";
import {
  ASK_EVENTS,
  askMachine,
  CLOSABLE,
  COMMAND_FIND_EVENTS,
  COMMAND_FIND_STATES,
  type CommandFindContext,
  type CommandFindState,
  commandFindMachine,
  EXTERNAL_EVENTS,
  externalMachine,
  machineMermaid,
  PART_EVENTS,
  type PartContext,
  PHASE_EVENTS,
  PHASE_GUARDS,
  PHASES,
  type Phase,
  type PhaseContext,
  PROPOSAL_EVENTS,
  partMachine,
  phaseMachine,
  proposalMachine,
  REPO_ASK_EVENTS,
  RESERVED,
  repoAskMachine,
  TASK_EVENTS,
  type TaskContext,
  taskMachine,
} from "../../src/server/tasks/machine";
import { decide } from "../../src/server/tasks/proposals";
import { advance, advancePart, ciState, recoverTasks, SEND_STOPPED, stopForRun, TASK_CHANGED } from "../../src/server/tasks/tasks";
import type { CiState } from "../../src/shared/dto";
import {
  ASK_STATES,
  type AskState,
  EXTERNAL_STATES,
  type ExternalState,
  PART_STATES,
  type PartState,
  PROPOSAL_DECISIONS,
  type ProposalDecision,
  REPO_ASK_STATES,
  type RepoAskState,
  TASK_STATE_TEXT,
  TASK_STATES,
  type TaskState,
} from "../../src/shared/task";
import { openTwice } from "./fixture";

for (const m of ["tasks/machine", "tasks/tasks"])
  console.log(`machine.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

type TaskEventType = (typeof TASK_EVENTS)[number];
type PartEventType = (typeof PART_EVENTS)[number];
type PhaseEventType = (typeof PHASE_EVENTS)[number];
type PhaseGuard = (typeof PHASE_GUARDS)[number];

// The context of the table: every guard that the table rows need passes. The guard cases below vary one fact at a time.
// spec-pr-path.md section 3.2: a sized plan goes to implementing, also a large plan for a spec PR. spec.md section 6.35: closedFrom
// ready lets REOPEN go back to ready.
const BASE: TaskContext = { size: "large", stoppedFrom: "implementing", closedFrom: "ready" };

// spec.md section 6.2, main transitions. A pair that the table leaves out is refused.
const TASK_TABLE: Record<TaskState, Partial<Record<TaskEventType, TaskState>>> = {
  interview: { ASKED: "interview", ANSWERED: "spec_draft", STOP: "stopped", FAIL: "failed" },
  spec_draft: { APPROVE: "implementing", STOP: "stopped", FAIL: "failed" },
  implementing: { PART_READY: "implementing", LAST_PR_OPEN: "ready", STOP: "stopped", FAIL: "failed" },
  ready: { ALL_MERGED: "done", CLOSE: "done", START_BUILDING: "implementing", STOP: "stopped", FAIL: "failed" },
  done: { CLOSE: "done", REOPEN: "ready" },
  failed: {},
  stopped: { RESUME: "implementing", CLOSE: "done", FAIL: "failed" },
};

// Part states (spec.md section 6.2): planned → implementing → self_reviewed → pr_open → changes_requested → approved → merged, with
// the side states declined and abandoned. spec.md section 6.20.7: the plan approval follows a PR that the app did not create.
// merged-below.md: MISSED takes a part back to its PR step when the target did not get its code, so merged is no end state. MERGED
// ends such a part when "Move" finds the code in the target.
const PART_TABLE: Record<PartState, Partial<Record<PartEventType, PartState>>> = {
  planned: { START: "implementing", ABANDON: "abandoned", ADOPT_OPEN: "pr_open", ADOPT_MERGED: "merged" },
  implementing: { REVIEWED: "self_reviewed", RESTART: "implementing", ABANDON: "abandoned" },
  self_reviewed: { PR_OPENED: "pr_open", MERGED: "merged", RESTART: "implementing", ABANDON: "abandoned" },
  pr_open: {
    CHANGES_REQUESTED: "changes_requested",
    GATE_PASSED: "approved",
    MERGED: "merged",
    DECLINED: "declined",
    MISSED: "self_reviewed",
  },
  // part-session.md G3: a withdrawn "Needs work" with a failing gate.
  changes_requested: { GATE_PASSED: "approved", GATE_FAILED: "pr_open", MERGED: "merged", DECLINED: "declined", MISSED: "self_reviewed" },
  approved: {
    CHANGES_REQUESTED: "changes_requested",
    GATE_FAILED: "pr_open",
    MERGED: "merged",
    DECLINED: "declined",
    MISSED: "self_reviewed",
  },
  merged: { MISSED: "self_reviewed" },
  declined: { REOPENED: "pr_open", MERGED: "merged", ABANDON: "abandoned", MISSED: "self_reviewed" },
  abandoned: {},
};

// The one guard of each guarded part event (part-session.md section 9.3.2). The other part events have no guard.
const PART_GUARDS: Partial<Record<PartEventType, "gate" | "unpushed">> = { GATE_PASSED: "gate", RESTART: "unpushed" };

// part-session.md section 9.3.3, Transitions: the rows of each (phase, event) in their order. The first row whose guard holds wins; a
// null guard always holds. A pair that the table leaves out, or a pair with no row that holds, is refused.
type Row = [PhaseGuard | null, Phase];
const RUN_CUT = (state: Phase): Row[] => [
  ["firstCut", state],
  [null, "idle"],
];
const RUN_DONE: Row[] = [
  ["unchanged", "idle"],
  [null, "checking"],
];
const ENDED: Partial<Record<PhaseEventType, Row[]>> = { WAIT: [[null, "idle"]], STOPPED: [[null, "idle"]] };
const PHASE_TABLE: Record<Phase, Partial<Record<PhaseEventType, Row[]>>> = {
  idle: {
    GO: [
      // jenkins-logs.md section 4: a look at a red build comes before setup and baseline.
      ["look", "following"],
      // fix-setup-checks.md section 6.1: a waiting repair row comes before a setup that is due again.
      ["repair", "following"],
      ["setup", "setup"],
      ["baseline", "baseline"],
      ["follow", "following"],
      ["run", "building"],
      ["checks", "checking"],
      ["critic", "critic"],
      ["review", "reviewing"],
    ],
    UPDATE: [[null, "updating"]],
  },
  setup: { CLEAN: [[null, "idle"]], ...ENDED },
  baseline: { CLEAN: [[null, "idle"]], ...ENDED },
  building: {
    RUN_DONE: [[null, "checking"]],
    RUN_OPEN: [
      ["continuesLeft", "idle"],
      [null, "idle"],
    ],
    RUN_CUT: RUN_CUT("building"),
    ...ENDED,
  },
  checking: {
    CHECKS_GREEN: [[null, "idle"]],
    CHECKS_RED: [
      ["afterUpdate", "idle"],
      ["redBefore", "idle"],
      ["triesLeft", "fixing"],
      [null, "idle"],
    ],
    ...ENDED,
  },
  fixing: { RUN_DONE, RUN_CUT: RUN_CUT("fixing"), ...ENDED },
  critic: { POINTS: [[null, "judging"]], CLEAN: [[null, "idle"]], STOPPED: [[null, "idle"]] },
  judging: { RUN_DONE: [[null, "checking"]], RUN_CUT: RUN_CUT("judging"), ...ENDED },
  reviewing: {
    POINTS: [
      ["roundsLeft", "judging"],
      [null, "idle"],
    ],
    CLEAN: [[null, "idle"]],
    ...ENDED,
  },
  following: { RUN_DONE, RUN_CUT: RUN_CUT("following"), ...ENDED },
  updating: { CLEAN: [[null, "checking"]], CONFLICT: [[null, "resolving"]], ...ENDED },
  resolving: { RUN_DONE: [[null, "updating"]], ...ENDED },
};
const NO_FACTS = Object.fromEntries(PHASE_GUARDS.map((g) => [g, false])) as PhaseContext;
const expectedPhase = (state: Phase, type: PhaseEventType, context: PhaseContext): Phase | null =>
  (PHASE_TABLE[state][type] ?? []).find(([g]) => g === null || context[g])?.[1] ?? null;
// Every true/false combination of the given facts, with the other facts false.
function combos<K extends string>(keys: readonly K[], base: Record<K, boolean>): Record<K, boolean>[] {
  return Array.from({ length: 2 ** keys.length }, (_, n) => ({
    ...base,
    ...Object.fromEntries(keys.map((k, i) => [k, ((n >> i) & 1) === 1])),
  }));
}
const phaseGuardsOf = (state: Phase) => [
  ...new Set(
    Object.values(PHASE_TABLE[state])
      .flat()
      .flatMap(([g]) => (g ? [g] : [])),
  ),
];

// can() and transition() of one pair. null: refused.
function taskStep(state: TaskState, type: TaskEventType, context: TaskContext = BASE) {
  const snapshot = taskMachine.resolveState({ value: state, context });
  const can = snapshot.can({ type });
  const [next, actions] = transition(taskMachine, snapshot, { type });
  expect(actions).toEqual([]);
  expect(snapshot.value).toBe(state);
  return { can, to: next.value as TaskState };
}

function partStep(state: PartState, type: PartEventType, context: PartContext = { gate: true, unpushed: true }) {
  const snapshot = partMachine.resolveState({ value: state, context });
  const can = snapshot.can({ type });
  const [next, actions] = transition(partMachine, snapshot, { type });
  expect(actions).toEqual([]);
  return { can, to: next.value as PartState };
}

function phaseStep(state: Phase, type: PhaseEventType, context: PhaseContext = NO_FACTS) {
  const snapshot = phaseMachine.resolveState({ value: state, context });
  const can = snapshot.can({ type });
  const [next, actions] = transition(phaseMachine, snapshot, { type });
  expect(actions).toEqual([]);
  return { can, to: next.value as Phase };
}

// A BFS with transition() from the initial state. contexts: the contexts to try in a state. Returns the reached states and the edges to
// another state.
function explore(machine: AnyStateMachine, events: readonly string[], contexts: (state: string) => object[]) {
  const start = String(initialTransition(machine)[0].value);
  const seen = new Set([start]);
  const leaves = new Map<string, Set<string>>();
  for (const queue = [start]; queue.length; ) {
    const state = queue.shift() as string;
    const out = new Set<string>();
    for (const context of contexts(state))
      for (const type of events) {
        const snapshot = machine.resolveState({ value: state, context });
        if (!snapshot.can({ type })) continue;
        const to = String(transition(machine, snapshot, { type })[0].value);
        if (to !== state) out.add(to);
        if (!seen.has(to)) {
          seen.add(to);
          queue.push(to);
        }
      }
    leaves.set(state, out);
  }
  return { seen, leaves };
}

// closedFrom takes the value of stoppedFrom: each guard reads one of them, so the BFS meets every value of both.
const TASK_CONTEXTS: TaskContext[] = [null, "small", "medium", "large"].flatMap((size) =>
  [null, ...TASK_STATES].map((stoppedFrom) => ({ size, stoppedFrom, closedFrom: stoppedFrom }) as TaskContext),
);
const PART_CONTEXTS = combos(["gate", "unpushed"] as const, { gate: false, unpushed: false });

const expectTask = (state: TaskState, type: TaskEventType, to: TaskState | null, context: TaskContext = BASE) =>
  expect({ state, type, ...taskStep(state, type, context) }).toEqual({ state, type, can: to !== null, to: to ?? state });

describe("task machine", () => {
  test("its states and events are the stored values of spec.md section 6.2", () => {
    expect(Object.keys(taskMachine.config.states ?? {}).sort()).toEqual([...TASK_STATES].sort());
    const used = new Set(Object.values(TASK_TABLE).flatMap((row) => Object.keys(row)));
    // BUILD creates the task. No state takes it.
    expect([...used, "BUILD"].sort()).toEqual([...TASK_EVENTS].sort());
    const [first, actions] = initialTransition(taskMachine);
    expect(first.value).toBe("interview");
    expect(actions).toEqual([]);
  });

  for (const state of TASK_STATES)
    test(`${state}: every event of the table, allowed and refused`, () => {
      for (const type of TASK_EVENTS) expectTask(state, type, TASK_TABLE[state][type] ?? null);
    });

  test("AC-SP1: APPROVE of small, medium, and large goes to implementing; no size is refused (spec-pr-path.md section 3.2)", () => {
    for (const size of ["small", "medium", "large"] as const) expectTask("spec_draft", "APPROVE", "implementing", { ...BASE, size });
    expectTask("spec_draft", "APPROVE", null, { ...BASE, size: null });
  });

  test("RESUME goes back to the state in stopped_from and refuses any other value", () => {
    for (const from of ["interview", "spec_draft", "implementing", "ready"] as const)
      expectTask("stopped", "RESUME", from, { ...BASE, stoppedFrom: from });
    for (const from of [null, "done", "failed", "stopped"] as const) expectTask("stopped", "RESUME", null, { ...BASE, stoppedFrom: from });
  });

  test("AC-TB7: ALL_MERGED waits while a checklist row is open (task-builder-v2.md section 11.1)", () => {
    expectTask("ready", "ALL_MERGED", null, { ...BASE, openChecklist: true });
    expectTask("ready", "ALL_MERGED", "done", { ...BASE, openChecklist: false });
    expectTask("ready", "CLOSE", "done", { ...BASE, openChecklist: true });
  });

  // add-repo.md section 4.5: a merged part with an added repository that has commits and no PR.
  test("WAR-7: ALL_MERGED waits for each other repository that goes on; every other event ignores the fact", () => {
    for (const openChecklist of [false, true])
      for (const otherOpen of [undefined, false, true])
        expectTask("ready", "ALL_MERGED", openChecklist || otherOpen ? null : "done", { ...BASE, openChecklist, otherOpen });
    for (const state of TASK_STATES)
      for (const event of TASK_EVENTS) {
        const context = { ...BASE, stoppedFrom: "ready", closedFrom: "ready" } as const;
        const free = taskStep(state, event, context);
        const late = taskStep(state, event, { ...context, otherOpen: true });
        if (event === "ALL_MERGED") expect([state, late.can]).toEqual([state, false]);
        else expect([state, event, late]).toEqual([state, event, free]);
      }
  });

  // spec.md section 6.35, the REOPEN table: only done takes REOPEN, and only with closedFrom ready or stopped.
  test("AC-B470: REOPEN in every state under every closedFrom value; done goes back to closedFrom, everything else refuses", () => {
    const closable: (TaskState | null | undefined)[] = [...CLOSABLE];
    expect(closable.sort()).toEqual(TASK_STATES.filter((s) => s !== "done" && TASK_TABLE[s].CLOSE === "done").sort());
    for (const state of TASK_STATES)
      for (const closedFrom of [null, undefined, ...TASK_STATES]) {
        const back = state === "done" && closable.includes(closedFrom);
        expectTask(state, "REOPEN", back ? (closedFrom as TaskState) : null, { ...BASE, closedFrom });
      }
  });

  test("AC-B470: closedFrom changes no other event: CLOSE of done stays in done, and RESUME still reads stoppedFrom", () => {
    for (const closedFrom of [null, ...TASK_STATES]) {
      expectTask("done", "CLOSE", "done", { ...BASE, closedFrom });
      expectTask("stopped", "RESUME", "spec_draft", { ...BASE, closedFrom, stoppedFrom: "spec_draft" });
    }
  });
});

// task-builder-v2.md section 11.3, the TB-5a rows: RAISE inserts in open, ASSUME in assumed. WITHDRAW waits for TB-6.
const ASK_TABLE: Record<AskState, Partial<Record<(typeof ASK_EVENTS)[number], AskState>>> = {
  open: { ANSWER: "answered" },
  assumed: { OVERRIDE: "overridden" },
  answered: {},
  overridden: { REVERT: "assumed" },
  withdrawn: {},
};

describe("ask machine (task-builder-v2.md section 11.3)", () => {
  test("its states are the CHECK list of 065_task_question_ask.sql, and RAISE starts in open", () => {
    expect(Object.keys(askMachine.config.states ?? {}).sort()).toEqual([...ASK_STATES].sort());
    const sql = readFileSync(join(import.meta.dir, "../../src/server/storage/migrations/065_task_question_ask.sql"), "utf8");
    expect(/state IN \(([^)]*)\)/.exec(sql)?.[1]).toBe(ASK_STATES.map((s) => `'${s}'`).join(", "));
    expect(initialTransition(askMachine)[0].value).toBe("open");
  });

  for (const state of ASK_STATES)
    test(`${state}: every event of the table, allowed and refused`, () => {
      for (const type of ASK_EVENTS) {
        const snapshot = askMachine.resolveState({ value: state, context: {} });
        const [next, actions] = transition(askMachine, snapshot, { type });
        expect(actions).toEqual([]);
        const to = ASK_TABLE[state][type] ?? null;
        expect({ state, type, can: snapshot.can({ type }), to: next.value }).toEqual({ state, type, can: to !== null, to: to ?? state });
      }
    });

  test("only the final states have no exit, and answered and overridden are reachable from the two inserts", () => {
    const seen = new Set<string>();
    for (const start of ["open", "assumed"])
      for (const type of ASK_EVENTS) {
        const snapshot = askMachine.resolveState({ value: start, context: {} });
        if (snapshot.can({ type })) seen.add(String(transition(askMachine, snapshot, { type })[0].value));
      }
    expect([...seen].sort()).toEqual(["answered", "overridden"]);
    const final = ASK_STATES.filter((s) => askMachine.config.states?.[s]?.type === "final");
    expect(final).toEqual(ASK_STATES.filter((s) => Object.keys(ASK_TABLE[s]).length === 0));
  });

  test("moveAsk is the only writer of task_question.state after the insert, and each event has a sender", () => {
    const root = join(import.meta.dir, "../../src");
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f));
    // Other columns (advice_json) may have their own writers. Only the state column is the machine's.
    const writers = files.filter((f) =>
      /UPDATE task_question SET(?:(?!WHERE)[^"`;])*\bstate\s*=/.test(readFileSync(join(root, f), "utf8")),
    );
    expect(writers.map((f) => f.replaceAll("\\", "/"))).toEqual(["server/tasks/asks.ts"]);
    const senders = ["server/tasks/tasks.ts", "server/tasks/loop.ts"].map((f) => readFileSync(join(root, f), "utf8")).join("\n");
    for (const e of ASK_EVENTS) expect({ e, sent: senders.includes(`"${e}"`) }).toEqual({ e, sent: true });
  });
});

// task-builder-v2.md section 11.4: the checklist row machine. ADD is the insert in state open.
const EXTERNAL_TABLE: Record<ExternalState, Partial<Record<(typeof EXTERNAL_EVENTS)[number], ExternalState>>> = {
  open: { DONE: "done", WAIVE: "waived" },
  done: { REOPEN: "open" },
  waived: { REOPEN: "open" },
};

describe("checklist item machine (task-builder-v2.md section 11.4)", () => {
  const step = (state: ExternalState, type: (typeof EXTERNAL_EVENTS)[number]) => {
    const snapshot = externalMachine.resolveState({ value: state, context: {} });
    const [next, actions] = transition(externalMachine, snapshot, { type });
    expect(actions).toEqual([]);
    return { can: snapshot.can({ type }), to: next.value as ExternalState };
  };

  test("its states are the CHECK list of 057_task_external.sql, and ADD starts in open", () => {
    expect(Object.keys(externalMachine.config.states ?? {}).sort()).toEqual([...EXTERNAL_STATES].sort());
    const sql = readFileSync(join(import.meta.dir, "../../src/server/storage/migrations/057_task_external.sql"), "utf8");
    expect(/state IN \(([^)]*)\)/.exec(sql)?.[1]).toBe(EXTERNAL_STATES.map((s) => `'${s}'`).join(", "));
    expect(initialTransition(externalMachine)[0].value).toBe("open");
  });

  for (const state of EXTERNAL_STATES)
    test(`${state}: every event of the table, allowed and refused`, () => {
      for (const type of EXTERNAL_EVENTS) {
        const to = EXTERNAL_TABLE[state][type] ?? null;
        expect({ state, type, ...step(state, type) }).toEqual({ state, type, can: to !== null, to: to ?? state });
      }
    });

  test("each state is reachable, and no state is a dead end: the FINISHED guard reads the states", () => {
    const { seen, leaves } = explore(externalMachine, EXTERNAL_EVENTS, () => [{}]);
    expect([...seen].sort()).toEqual([...EXTERNAL_STATES].sort());
    for (const s of EXTERNAL_STATES) expect({ s, exits: (leaves.get(s)?.size ?? 0) > 0 }).toEqual({ s, exits: true });
  });

  test("advanceExternal is the only writer of task_external.state, and each event has a sender", () => {
    const root = join(import.meta.dir, "../../src");
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f));
    const writers = files.filter((f) => /UPDATE task_external SET state/.test(readFileSync(join(root, f), "utf8")));
    expect(writers.map((f) => f.replaceAll("\\", "/"))).toEqual(["server/tasks/external.ts"]);
    const route = readFileSync(join(root, "server/tasks/tasks.ts"), "utf8");
    for (const e of EXTERNAL_EVENTS) expect({ e, sent: route.includes(`"${e}"`) }).toEqual({ e, sent: true });
  });

  test("the Mermaid diagram", () => {
    expect(machineMermaid(externalMachine)).toBe(
      [
        "stateDiagram-v2",
        "  [*] --> open",
        "  open --> done: DONE",
        "  open --> waived: WAIVE",
        "  done --> open: REOPEN",
        "  waived --> open: REOPEN",
      ].join("\n"),
    );
  });
});

// fix-setup-checks.md section 6.3: the decision of one command change. The repair run adds it in state open. APPROVE needs same: the
// approved command still equals old. A pair that the table leaves out is refused.
const PROPOSAL_TABLE: Record<ProposalDecision, Partial<Record<(typeof PROPOSAL_EVENTS)[number], ProposalDecision>>> = {
  open: { APPROVE: "approved", DISCARD: "discarded", DROP: "discarded" },
  approved: {},
  discarded: {},
};

describe("command change decision machine (fix-setup-checks.md section 6.3)", () => {
  const step = (state: ProposalDecision, type: (typeof PROPOSAL_EVENTS)[number], same: boolean) => {
    const snapshot = proposalMachine.resolveState({ value: state, context: { same } });
    const [next, actions] = transition(proposalMachine, snapshot, { type });
    expect(actions).toEqual([]);
    return { can: snapshot.can({ type }), to: next.value as ProposalDecision };
  };

  test("its states are the stored decisions, its events are the table, and the run adds a change in open", () => {
    expect(Object.keys(proposalMachine.config.states ?? {}).sort()).toEqual([...PROPOSAL_DECISIONS].sort());
    expect([...new Set(Object.values(PROPOSAL_TABLE).flatMap((row) => Object.keys(row)))].sort()).toEqual([...PROPOSAL_EVENTS].sort());
    expect(initialTransition(proposalMachine)[0].value).toBe("open");
  });

  test("guard grid: each state and event with same true and false; APPROVE needs same, DISCARD and DROP do not", () => {
    for (const same of [false, true])
      for (const state of PROPOSAL_DECISIONS)
        for (const type of PROPOSAL_EVENTS) {
          const row = PROPOSAL_TABLE[state][type];
          const to = row && (type !== "APPROVE" || same) ? row : null;
          expect({ state, type, same, ...step(state, type, same) }).toEqual({ state, type, same, can: to !== null, to: to ?? state });
        }
  });

  test("decide() follows the machine and gives null for a refused event", () => {
    expect(decide("open", "APPROVE", true)).toBe("approved");
    expect(decide("open", "APPROVE", false)).toBeNull();
    expect(decide("open", "DISCARD")).toBe("discarded");
    expect(decide("open", "DROP")).toBe("discarded");
    for (const s of ["approved", "discarded"] as const)
      for (const type of PROPOSAL_EVENTS) expect({ s, type, to: decide(s, type, true) }).toEqual({ s, type, to: null });
  });

  test("each state is reachable; approved and discarded are final, so a decided change never opens again", () => {
    const { seen, leaves } = explore(proposalMachine, PROPOSAL_EVENTS, () => [{ same: false }, { same: true }]);
    expect([...seen].sort()).toEqual([...PROPOSAL_DECISIONS].sort());
    expect([...(leaves.get("open") ?? [])].sort()).toEqual(["approved", "discarded"]);
    for (const s of ["approved", "discarded"] as const) expect(proposalMachine.config.states?.[s]?.type).toBe("final");
  });

  test("proposals.ts is the only writer of a decision, and each event has a sender", () => {
    const root = join(import.meta.dir, "../../src");
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f));
    // decide() and the initial state of the machine give every stored decision.
    const writers = files.filter((f) => /decision: "(open|approved|discarded)"/.test(readFileSync(join(root, f), "utf8")));
    expect(writers).toEqual([]);
    const senders = files.filter((f) => /\bdecide\(/.test(readFileSync(join(root, f), "utf8"))).map((f) => f.replaceAll("\\", "/"));
    expect(senders.sort()).toEqual(["server/tasks/loop.ts", "server/tasks/proposals.ts"]);
    const text = senders.map((f) => readFileSync(join(root, f), "utf8")).join("\n");
    for (const e of PROPOSAL_EVENTS) expect({ e, sent: text.includes(`"${e}"`) }).toEqual({ e, sent: true });
  });

  test("the Mermaid diagram", () => {
    expect(machineMermaid(proposalMachine)).toBe(
      [
        "stateDiagram-v2",
        "  [*] --> open",
        "  open --> approved: APPROVE if same",
        "  open --> discarded: DISCARD",
        "  open --> discarded: DROP",
        "  approved --> [*]",
        "  discarded --> [*]",
      ].join("\n"),
    );
  });
});

// find-commands.md section 2.6: "Find the commands" of one task. A row holds the guard that must pass, or null. The 409 rows of the
// table are refusals: the pair is left out, or its guard fails.
type FindEventType = (typeof COMMAND_FIND_EVENTS)[number];
type FindGuard = keyof CommandFindContext;
const FIND_TABLE: Record<CommandFindState, Partial<Record<FindEventType, [FindGuard | null, CommandFindState][]>>> = {
  idle: { FIND: [["startable", "running"]] },
  running: {
    FOUND: [
      ["live", "open"],
      [null, "idle"],
    ],
    NONE: [[null, "idle"]],
    FAILED: [[null, "idle"]],
    STOPPED: [[null, "idle"]],
    RESTART: [[null, "idle"]],
  },
  open: { DECIDED: [["decidable", "idle"]], DROP: [[null, "idle"]] },
};
const FIND_CONTEXTS = combos(["startable", "live", "decidable"] as const, { startable: false, live: false, decidable: false });

// add-repo.md section 4.1: the stored state of a repository request. The rows of the table that end in open, adding, or lapsed write no
// state, so they are refusals here. A pair that the table leaves out is refused.
const REPO_ASK_TABLE: Record<RepoAskState, Partial<Record<(typeof REPO_ASK_EVENTS)[number], RepoAskState>>> = {
  open: { ADD: "added", REFUSE: "refused" },
  added: {},
  refused: {},
};

describe("repository request machine (add-repo.md section 4.1)", () => {
  const step = (state: RepoAskState, type: (typeof REPO_ASK_EVENTS)[number], context: { live: boolean; ready: boolean }) => {
    const snapshot = repoAskMachine.resolveState({ value: state, context });
    const [next, actions] = transition(repoAskMachine, snapshot, { type });
    expect(actions).toEqual([]);
    return { can: snapshot.can({ type }), to: next.value as RepoAskState };
  };
  const CONTEXTS = combos(["live", "ready"] as const, { live: false, ready: false });

  test("its states are the stored states, its events are the table, and a run end writes open", () => {
    expect(Object.keys(repoAskMachine.config.states ?? {}).sort()).toEqual([...REPO_ASK_STATES].sort());
    expect(Object.keys(REPO_ASK_TABLE.open).sort()).toEqual([...REPO_ASK_EVENTS].sort());
    expect(initialTransition(repoAskMachine)[0].value).toBe("open");
  });

  test("guard grid: ADD needs live and ready, REFUSE needs live, and a decided request takes no event", () => {
    for (const context of CONTEXTS)
      for (const state of REPO_ASK_STATES)
        for (const type of REPO_ASK_EVENTS) {
          const row = REPO_ASK_TABLE[state][type];
          const to = row && context.live && (type === "REFUSE" || context.ready) ? row : null;
          expect({ state, type, context, ...step(state, type, context) }).toEqual({
            state,
            type,
            context,
            can: to !== null,
            to: to ?? state,
          });
        }
  });

  test("the 409 rows: a busy task, a failed check, a lapsed request, and a second click keep the state", () => {
    // Busy or lapsed: live is false, also after every check passed (Stop during the fetch).
    for (const type of REPO_ASK_EVENTS) expect(step("open", type, { live: false, ready: true })).toEqual({ can: false, to: "open" });
    expect(step("open", "ADD", { live: true, ready: false })).toEqual({ can: false, to: "open" });
    for (const s of ["added", "refused"] as const)
      for (const type of REPO_ASK_EVENTS) expect(step(s, type, { live: true, ready: true })).toEqual({ can: false, to: s });
  });

  test("each state is reachable, and added and refused are final", () => {
    const { seen, leaves } = explore(repoAskMachine, REPO_ASK_EVENTS, () => CONTEXTS);
    expect([...seen].sort()).toEqual([...REPO_ASK_STATES].sort());
    expect([...(leaves.get("open") ?? [])].sort()).toEqual(["added", "refused"]);
    for (const s of ["added", "refused"] as const) expect(repoAskMachine.config.states?.[s]?.type).toBe("final");
  });

  test("the Mermaid diagram", () => {
    expect(machineMermaid(repoAskMachine)).toBe(
      [
        "stateDiagram-v2",
        "  [*] --> open",
        "  open --> added: ADD if ready",
        "  open --> refused: REFUSE if live",
        "  added --> [*]",
        "  refused --> [*]",
      ].join("\n"),
    );
  });
});

describe("command find machine (find-commands.md section 2.6)", () => {
  const step = (state: CommandFindState, type: FindEventType, context: CommandFindContext) => {
    const snapshot = commandFindMachine.resolveState({ value: state, context });
    const [next, actions] = transition(commandFindMachine, snapshot, { type });
    expect(actions).toEqual([]);
    return { can: snapshot.can({ type }), to: next.value as CommandFindState };
  };

  test("its states and events are the table, and a task starts in idle", () => {
    expect(Object.keys(commandFindMachine.config.states ?? {}).sort()).toEqual([...COMMAND_FIND_STATES].sort());
    expect([...new Set(Object.values(FIND_TABLE).flatMap((row) => Object.keys(row)))].sort()).toEqual([...COMMAND_FIND_EVENTS].sort());
    expect(initialTransition(commandFindMachine)[0].value).toBe("idle");
  });

  test("guard grid: each state and event under every combination of startable, live, and decidable", () => {
    for (const context of FIND_CONTEXTS)
      for (const state of COMMAND_FIND_STATES)
        for (const type of COMMAND_FIND_EVENTS) {
          const to = (FIND_TABLE[state][type] ?? []).find(([g]) => g === null || context[g])?.[1] ?? null;
          expect({ state, type, context, ...step(state, type, context) }).toEqual({
            state,
            type,
            context,
            can: to !== null,
            to: to ?? state,
          });
        }
  });

  test("the 409 rows: FIND in running and in open, FIND without startable, and DECIDED without decidable stay where they are", () => {
    const all: CommandFindContext = { startable: true, live: true, decidable: true };
    expect(step("running", "FIND", all)).toEqual({ can: false, to: "running" });
    expect(step("open", "FIND", all)).toEqual({ can: false, to: "open" });
    expect(step("idle", "FIND", { ...all, startable: false })).toEqual({ can: false, to: "idle" });
    expect(step("open", "DECIDED", { ...all, decidable: false })).toEqual({ can: false, to: "open" });
    // The task left implementing or ready during the run: the changes drop, and the state is idle.
    expect(step("running", "FOUND", { ...all, live: false })).toEqual({ can: true, to: "idle" });
  });

  test("each state is reachable, and each state has an exit", () => {
    const { seen, leaves } = explore(commandFindMachine, COMMAND_FIND_EVENTS, () => FIND_CONTEXTS);
    expect([...seen].sort()).toEqual([...COMMAND_FIND_STATES].sort());
    for (const s of COMMAND_FIND_STATES) expect({ s, exits: (leaves.get(s)?.size ?? 0) > 0 }).toEqual({ s, exits: true });
  });

  test("find-commands.ts sends FIND, FOUND, NONE, FAILED, STOPPED, and DECIDED; DROP and RESTART come from the shared code", () => {
    const root = join(import.meta.dir, "../../src/server");
    const finder = readFileSync(join(root, "tasks/find-commands.ts"), "utf8");
    for (const e of ["FIND", "FOUND", "NONE", "FAILED", "STOPPED", "DECIDED"])
      expect({ e, sent: finder.includes(`"${e}"`) }).toEqual({ e, sent: true });
    for (const e of ["DROP", "RESTART"]) expect({ e, sent: finder.includes(`"${e}"`) }).toEqual({ e, sent: false });
    // DROP: dropProposals of a task Stop and the task end reads the finder rows too. A part Skip passes its part, and a finder row has none.
    expect(readFileSync(join(root, "tasks/proposals.ts"), "utf8")).toContain(
      "AND ((kind = 'fix' AND item = 'repair') OR (kind = 'spec' AND item = 'commands'))",
    );
    // RESTART: the run recovery fails each running run, and recoverTasks leaves a finder run out of the task work.
    expect(readFileSync(join(root, "review/run-rows.ts"), "utf8")).toMatch(/recover: `UPDATE review_run SET status = 'failed'/);
    expect(readFileSync(join(root, "tasks/tasks.ts"), "utf8")).toContain("AND r.idem_key IS NOT 'task:' || t.id || ':commands'");
  });

  test("the Mermaid diagram", () => {
    expect(machineMermaid(commandFindMachine)).toBe(
      [
        "stateDiagram-v2",
        "  [*] --> idle",
        "  idle --> running: FIND if startable",
        "  running --> open: FOUND if live",
        "  running --> idle: FOUND",
        "  running --> idle: NONE",
        "  running --> idle: FAILED",
        "  running --> idle: STOPPED",
        "  running --> idle: RESTART",
        "  open --> idle: DECIDED if decidable",
        "  open --> idle: DROP",
      ].join("\n"),
    );
  });
});

describe("part machine", () => {
  test("its states and events are the stored values of spec.md section 6.2", () => {
    expect(Object.keys(partMachine.config.states ?? {}).sort()).toEqual([...PART_STATES].sort());
    expect([...new Set(Object.values(PART_TABLE).flatMap((row) => Object.keys(row)))].sort()).toEqual([...PART_EVENTS].sort());
    expect(initialTransition(partMachine)[0].value).toBe("planned");
  });

  for (const state of PART_STATES)
    test(`${state}: every event of the table, allowed and refused`, () => {
      for (const type of PART_EVENTS) {
        const to = PART_TABLE[state][type] ?? null;
        expect({ state, type, ...partStep(state, type) }).toEqual({ state, type, can: to !== null, to: to ?? state });
      }
    });

  test("the PR gate result decides GATE_PASSED", () => {
    for (const state of ["pr_open", "changes_requested"] as const) {
      expect(partStep(state, "GATE_PASSED", { gate: false })).toEqual({ can: false, to: state });
      expect(partStep(state, "GATE_PASSED", { gate: true })).toEqual({ can: true, to: "approved" });
    }
  });

  test("guard grid: each state and event under each gate and unpushed value; RESTART needs unpushed", () => {
    for (const context of PART_CONTEXTS)
      for (const state of PART_STATES)
        for (const type of PART_EVENTS) {
          const guard = PART_GUARDS[type];
          const to = PART_TABLE[state][type] && (!guard || context[guard]) ? (PART_TABLE[state][type] as PartState) : null;
          expect({ state, type, context, ...partStep(state, type, context) }).toEqual({
            state,
            type,
            context,
            can: to !== null,
            to: to ?? state,
          });
        }
    // An absent unpushed counts as false.
    expect(partStep("implementing", "RESTART", { gate: true })).toEqual({ can: false, to: "implementing" });
  });
});

describe("phase machine (part-session.md section 9.3.3)", () => {
  test("its states, events, and guards", () => {
    expect(Object.keys(phaseMachine.config.states ?? {})).toEqual([...PHASES]);
    expect([...new Set(Object.values(PHASE_TABLE).flatMap((row) => Object.keys(row)))].sort()).toEqual([...PHASE_EVENTS].sort());
    expect(Object.keys(phaseMachine.implementations.guards).sort()).toEqual([...PHASE_GUARDS].sort());
    const [first, actions] = initialTransition(phaseMachine);
    expect(first.value).toBe("idle");
    expect(actions).toEqual([]);
  });

  for (const state of PHASES)
    test(`${state}: every event with no fact true, allowed and refused`, () => {
      for (const type of PHASE_EVENTS) {
        const to = expectedPhase(state, type, NO_FACTS);
        expect({ state, type, ...phaseStep(state, type) }).toEqual({ state, type, can: to !== null, to: to ?? state });
      }
    });

  test("guard grid: each state and event under every combination of the guards that its rows read", () => {
    let pairs = 0;
    for (const state of PHASES)
      for (const type of PHASE_EVENTS) {
        const guards = [...new Set((PHASE_TABLE[state][type] ?? []).flatMap(([g]) => (g ? [g] : [])))];
        for (const context of combos(guards, NO_FACTS)) {
          const to = expectedPhase(state, type, context);
          expect({ state, type, context, ...phaseStep(state, type, context) }).toEqual({
            state,
            type,
            context,
            can: to !== null,
            to: to ?? state,
          });
          pairs++;
        }
      }
    // idle GO alone has 2^9 combinations.
    expect(pairs).toBeGreaterThan(512);
  });

  test("GO with every fact true picks the look or the repair run; without both it picks setup; with no fact true it is refused", () => {
    const all = Object.fromEntries(PHASE_GUARDS.map((g) => [g, true])) as PhaseContext;
    expect(phaseStep("idle", "GO", all)).toEqual({ can: true, to: "following" });
    expect(phaseStep("idle", "GO", { ...all, look: false, repair: false })).toEqual({ can: true, to: "setup" });
    expect(phaseStep("idle", "GO")).toEqual({ can: false, to: "idle" });
  });

  // fix-setup-checks.md section 6.1: the repair run maps to following. It ends with WAIT or STOPPED, or goes on after a first cut.
  test("repair: GO with repair alone goes to following, and following ends at idle by WAIT, STOPPED, or a second cut", () => {
    expect(phaseStep("idle", "GO", { ...NO_FACTS, repair: true })).toEqual({ can: true, to: "following" });
    expect(phaseStep("idle", "GO", { ...NO_FACTS, repair: true, setup: true, baseline: true })).toEqual({ can: true, to: "following" });
    expect(phaseStep("following", "WAIT")).toEqual({ can: true, to: "idle" });
    expect(phaseStep("following", "STOPPED")).toEqual({ can: true, to: "idle" });
    expect(phaseStep("following", "RUN_CUT", { ...NO_FACTS, firstCut: true })).toEqual({ can: true, to: "following" });
    expect(phaseStep("following", "RUN_CUT")).toEqual({ can: true, to: "idle" });
  });
});

// jenkins-logs.md section 4: each row of the transition table. The state is a function of the step rows and of the build that the last sync
// stored, so a row gives the rows after its event. restart: the state after an app restart, when recoverTasks failed the open rows.
describe("the states of a red build (jenkins-logs.md section 4)", () => {
  const HEAD = "a".repeat(40);
  type Look = Parameters<typeof ciState>[0];
  type Fix = Parameters<typeof ciState>[1];
  const build = (state: "FAILED" | "SUCCESSFUL" | "INPROGRESS", head = HEAD, other = 1) => ({
    head,
    state: "failed" as const,
    counts: { successful: 0, inProgress: 0, failed: (state === "FAILED" ? 1 : 0) + other, cancelled: 0, unknown: 0 },
    builds: [
      { key: "app", name: "app build", state, url: null },
      { key: "qa", name: "QA tests", state: "FAILED" as const, url: null },
    ],
    readAt: 1,
  });
  const look = (state: Look["state"], caused: "change" | "other" | "unclear" | null = null): Look => ({
    state,
    detail: {
      ...{ pr: 1, head: HEAD, build: { key: "app", name: "app build", url: null }, log: "1.log", facts: [], target: null, error: null },
      result: caused && { caused, why: "Why.", lines: [] },
    },
  });
  const fix = (state: Look["state"], result: NonNullable<Fix>["result"] = null, committed = false): Fix => ({ state, result, committed });
  const rows: { name: string; look: Look; fix?: Fix; build?: ReturnType<typeof build>; to: CiState | null; restart: CiState | null }[] = [
    // Red, and a click whose log the app cannot read, or whose build is green or runs again: the app writes no row (ci.test.ts).
    { name: "Red: a click with a log starts the look", look: look("waiting"), to: "looking", restart: "failed" },
    { name: "Looking: the run works", look: look("running"), to: "looking", restart: "failed" },
    { name: "Looking: the run ends with a line of the log, this PR", look: look("ok", "change"), to: "change", restart: "change" },
    { name: "Looking: the run ends with a line of the log, something else", look: look("ok", "other"), to: "other", restart: "other" },
    { name: "Looking: not clear, or no line of the log", look: look("ok", "unclear"), to: "unclear", restart: "unclear" },
    { name: "Looking: Stop gives Red back", look: look("cancelled"), to: null, restart: null },
    { name: "Looking: the run fails or hits a limit", look: look("failed"), to: "failed", restart: "failed" },
    // The newest look decides, so "Try again" is the first row again.
    { name: "Failed look: Try again", look: look("waiting"), to: "looking", restart: "failed" },
    { name: "Caused here: Let Claude fix it", look: look("ok", "change"), fix: fix("waiting"), to: "fixing", restart: "fixing" },
    { name: "Caused elsewhere: Fix it anyway", look: look("ok", "other"), fix: fix("running"), to: "fixing", restart: "fixing" },
    { name: "Not clear: Fix it anyway", look: look("ok", "unclear"), fix: fix("running"), to: "fixing", restart: "fixing" },
    // A cut fix has the reason and Continue of every follow-up. Its row counts until a Stop.
    { name: "Fixing: the run fails", look: look("ok", "change"), fix: fix("failed"), to: "fixing", restart: "fixing" },
    {
      name: "Fixing: changed files and green checks",
      look: look("ok", "change"),
      fix: fix("ok", "done", true),
      to: "fixed",
      restart: "fixed",
    },
    { name: "Fixing: a Stop after the commit", look: look("ok", "change"), fix: fix("ok", "stopped", true), to: "fixed", restart: "fixed" },
    { name: "Fixing: no changed file", look: look("ok", "other"), fix: fix("ok", "no_change"), to: "no_change", restart: "no_change" },
    {
      name: "Fixing: Stop gives the finding back",
      look: look("ok", "other"),
      fix: fix("cancelled", "stopped"),
      to: "other",
      restart: "other",
    },
    { name: "Fixing: a step that did not start", look: look("ok", "unclear"), fix: fix("cancelled"), to: "unclear", restart: "unclear" },
    {
      ...{ name: "Fixed: the push gives a new commit", look: look("ok", "change"), fix: fix("ok", "done", true) },
      ...{ build: build("FAILED", "b".repeat(40)), to: null, restart: null },
    },
    { name: "Any: the build is green", look: look("ok", "change"), build: build("SUCCESSFUL"), to: null, restart: null },
    { name: "Any: the build runs again", look: look("ok", "change"), build: build("INPROGRESS"), to: null, restart: null },
    { name: "Any: a new commit on the PR", look: look("running"), build: build("FAILED", "b".repeat(40)), to: null, restart: null },
  ];
  const open = (s: Look["state"]) => (s === "waiting" || s === "running" ? "failed" : s);
  for (const r of rows)
    test(r.name, () => {
      const b = r.build ?? build("FAILED");
      expect(ciState(r.look, r.fix ?? null, b)).toBe(r.to);
      expect(ciState({ ...r.look, state: open(r.look.state) }, r.fix ? { ...r.fix, state: open(r.fix.state) } : null, b)).toBe(r.restart);
    });

  test("no stored build, no red build, and a list without the build", () => {
    const found = look("ok", "change");
    expect(ciState(found, null, null)).toBeNull();
    expect(ciState(found, null, { ...build("SUCCESSFUL", HEAD, 0), builds: null })).toBeNull();
    // Bitbucket did not list the builds, or the list is cut: the finding stays while a build of the commit is red.
    expect(ciState(found, null, { ...build("FAILED"), builds: null })).toBe("change");
    expect(ciState(found, null, { ...build("FAILED"), builds: [] })).toBe("change");
    // A build without a key is found by its name.
    const named = { ...found, detail: { ...found.detail, build: { name: "app build", url: null } } };
    expect(ciState(named, null, build("SUCCESSFUL"))).toBeNull();
  });
});

describe("reachability and dead ends (part-session.md section 9.7, invariants 1 and 2)", () => {
  const cases = [
    {
      name: "task",
      machine: taskMachine,
      states: TASK_STATES,
      events: TASK_EVENTS,
      contexts: () => TASK_CONTEXTS,
      // spec.md section 6.35: done has REOPEN edges, so only failed is a terminal.
      terminals: ["failed"],
    },
    {
      name: "part",
      machine: partMachine,
      states: PART_STATES,
      events: PART_EVENTS,
      contexts: () => PART_CONTEXTS,
      terminals: ["abandoned"],
    },
    {
      name: "phase",
      machine: phaseMachine,
      states: PHASES,
      events: PHASE_EVENTS,
      contexts: (s: string) => combos(phaseGuardsOf(s as Phase), NO_FACTS),
      terminals: [],
    },
  ];
  for (const c of cases)
    test(`${c.name}: every state is reachable, and only the terminals have no edge to another state`, () => {
      const { seen, leaves } = explore(c.machine, c.events, c.contexts);
      expect([...seen].sort()).toEqual([...c.states].sort());
      expect(
        [...leaves]
          .filter(([, out]) => out.size === 0)
          .map(([s]) => s)
          .sort(),
      ).toEqual([...c.terminals].sort());
    });
});

// ps4-plan.md sections 2.1 and 2.3: the edges that Hold, Skip, Start again, and Continue with part send in their order.
describe("Hold, Skip, and Start again (ps4-plan.md WP-4)", () => {
  test("Hold: building, fixing, judging, and following take STOPPED to idle; idle refuses STOPPED", () => {
    for (const from of ["building", "fixing", "judging", "following"] as const)
      expect([from, phaseStep(from, "STOPPED")]).toEqual([from, { can: true, to: "idle" }]);
    expect(phaseStep("idle", "STOPPED").can).toBe(false);
  });

  test("Skip and Start again: implementing and self_reviewed take ABANDON and RESTART; RESTART needs unpushed; a part with a PR takes neither", () => {
    for (const from of ["implementing", "self_reviewed"] as const) {
      expect([from, partStep(from, "ABANDON")]).toEqual([from, { can: true, to: "abandoned" }]);
      expect([from, partStep(from, "RESTART")]).toEqual([from, { can: true, to: "implementing" }]);
      expect([from, partStep(from, "RESTART", { gate: true, unpushed: false }).can]).toEqual([from, false]);
    }
    for (const from of ["pr_open", "changes_requested", "approved", "merged", "abandoned"] as const)
      expect([from, partStep(from, "ABANDON").can, partStep(from, "RESTART").can]).toEqual([from, false, false]);
  });

  test("gap 18: a Skip in stopped, then RESUME to implementing, LAST_PR_OPEN to ready, and ALL_MERGED to done", () => {
    expect(taskStep("stopped", "RESUME")).toEqual({ can: true, to: "implementing" });
    expect(taskStep("stopped", "LAST_PR_OPEN").can).toBe(false);
    expect(taskStep("stopped", "ALL_MERGED").can).toBe(false);
    expect(taskStep("implementing", "LAST_PR_OPEN")).toEqual({ can: true, to: "ready" });
    expect(taskStep("ready", "ALL_MERGED")).toEqual({ can: true, to: "done" });
  });

  // part-session.md section 9.3.1, RESUME with stoppedFrom ready: loop.resume sends it and runs the gap 18 check in the same transaction,
  // so a sync that merged every PR while the task stopped reaches done.
  test("gap 18 from ready: stopped RESUME goes back to ready, and ALL_MERGED then reaches done", () => {
    const fromReady = { ...BASE, stoppedFrom: "ready" } as const;
    expect(taskStep("stopped", "RESUME", fromReady)).toEqual({ can: true, to: "ready" });
    expect(taskStep("stopped", "ALL_MERGED", fromReady).can).toBe(false);
    expect(taskStep("ready", "ALL_MERGED", fromReady)).toEqual({ can: true, to: "done" });
  });
});

// spec-pr-path.md SP-6: Build without a spec PR with a code PR on the spec branch. The PUT of the target is no machine event. The spec part
// takes declined ABANDON, code part 1 keeps its state, and the task takes LAST_PR_OPEN. A reset of the approvals on the server reaches the
// code part through the sync as GATE_FAILED or CHANGES_REQUESTED, as for any PR.
describe("SP-6: the move of the code PR (spec-pr-path.md SP-6)", () => {
  test("the spec part: declined takes ABANDON only from the user; an open or merged spec part takes no ABANDON", () => {
    expect(partStep("declined", "ABANDON")).toEqual({ can: true, to: "abandoned" });
    for (const from of ["pr_open", "changes_requested", "approved", "merged"] as const)
      expect([from, partStep(from, "ABANDON").can]).toEqual([from, false]);
  });

  test("code part 1: its PR states take no ABANDON and no RESTART, so the move keeps the state; the sync events after a reset", () => {
    for (const from of ["pr_open", "changes_requested", "approved"] as const) {
      expect([from, partStep(from, "ABANDON").can, partStep(from, "RESTART", { gate: true, unpushed: true }).can]).toEqual([
        from,
        false,
        false,
      ]);
      expect([from, partStep(from, "MERGED"), partStep(from, "DECLINED")]).toEqual([
        from,
        { can: true, to: "merged" },
        { can: true, to: "declined" },
      ]);
    }
    expect(partStep("approved", "GATE_FAILED")).toEqual({ can: true, to: "pr_open" });
    expect(partStep("approved", "CHANGES_REQUESTED")).toEqual({ can: true, to: "changes_requested" });
    expect(partStep("pr_open", "GATE_FAILED").can).toBe(false);
  });

  test("the task: implementing takes LAST_PR_OPEN to ready, and ready stays ready on the drop", () => {
    expect(taskStep("implementing", "LAST_PR_OPEN")).toEqual({ can: true, to: "ready" });
    expect(taskStep("ready", "LAST_PR_OPEN").can).toBe(false);
  });
});

// ps4-plan.md section 2.1, row Update (AC-B355 to AC-B357): the orders that driveUpdate and endUpdate send, from idle back to idle.
describe("Update and resolve (ps4-plan.md WP-5)", () => {
  const walk = (steps: [PhaseEventType, Partial<PhaseContext>?][]) => {
    let at: Phase = "idle";
    const out: string[] = [];
    for (const [type, facts] of steps) {
      const r = phaseStep(at, type, { ...NO_FACTS, ...facts });
      expect([at, type, r.can]).toEqual([at, type, true]);
      at = r.to;
      out.push(`${type}>${at}`);
    }
    return out;
  };

  test("a clean update, a conflict, red checks, and the own review after a resolve", () => {
    expect(walk([["UPDATE"], ["CLEAN"], ["CHECKS_GREEN"]])).toEqual(["UPDATE>updating", "CLEAN>checking", "CHECKS_GREEN>idle"]);
    expect(walk([["UPDATE"], ["CONFLICT"], ["RUN_DONE"], ["CONFLICT"], ["RUN_DONE"], ["CLEAN"]]).at(-1)).toBe("CLEAN>checking");
    // afterUpdate wins over triesLeft: red checks after an update run no fix.
    expect(walk([["UPDATE"], ["CLEAN"], ["CHECKS_RED", { afterUpdate: true, triesLeft: true }]]).at(-1)).toBe("CHECKS_RED>idle");
    expect(phaseStep("checking", "CHECKS_RED", { ...NO_FACTS, triesLeft: true }).to).toBe("fixing");
    expect(
      walk([["UPDATE"], ["CONFLICT"], ["RUN_DONE"], ["CLEAN"], ["CHECKS_GREEN"], ["GO", { review: true, checks: false }], ["CLEAN"]]),
    ).toEqual([
      "UPDATE>updating",
      "CONFLICT>resolving",
      "RUN_DONE>updating",
      "CLEAN>checking",
      "CHECKS_GREEN>idle",
      "GO>reviewing",
      "CLEAN>idle",
    ]);
  });

  test("an abort sends WAIT and a Stop sends STOPPED from updating, resolving, and checking; idle refuses both", () => {
    for (const from of ["updating", "resolving", "checking"] as const)
      for (const type of ["WAIT", "STOPPED"] as const)
        expect([from, type, phaseStep(from, type)]).toEqual([from, type, { can: true, to: "idle" }]);
    for (const type of ["WAIT", "STOPPED"] as const) expect(phaseStep("idle", type).can).toBe(false);
  });

  test("UPDATE leaves only idle; CONFLICT leaves only updating; resolving takes no CLEAN and no CONFLICT", () => {
    for (const from of PHASES) {
      expect([from, phaseStep(from, "UPDATE").can]).toEqual([from, from === "idle"]);
      expect([from, phaseStep(from, "CONFLICT").can]).toEqual([from, from === "updating"]);
    }
    expect([phaseStep("resolving", "CLEAN").can, phaseStep("resolving", "RUN_DONE").to]).toEqual([false, "updating"]);
  });
});

// ps4-plan.md section 2.1, rows Critic and Review judging with push-back (AC-B359 to AC-B363): the orders that criticRun, reviewRound,
// and followRun send.
describe("critic, judging, and push-back (ps4-plan.md WP-6)", () => {
  const walk = (steps: [PhaseEventType, Partial<PhaseContext>?][], from: Phase = "idle") => {
    let at = from;
    return steps.map(([type, facts]) => {
      const r = phaseStep(at, type, { ...NO_FACTS, ...facts });
      expect([at, type, r.can]).toEqual([at, type, true]);
      at = r.to;
      return `${type}>${at}`;
    });
  };

  test("GO picks the critic after the gate and before the own review; a waiting follow-up comes first", () => {
    expect(phaseStep("idle", "GO", { ...NO_FACTS, critic: true, review: true }).to).toBe("critic");
    expect(phaseStep("idle", "GO", { ...NO_FACTS, checks: true, critic: true }).to).toBe("checking");
    expect(phaseStep("idle", "GO", { ...NO_FACTS, follow: true, critic: true }).to).toBe("following");
    expect(phaseStep("idle", "GO", { ...NO_FACTS, review: true }).to).toBe("reviewing");
  });

  test("a clean or failed critic, a critic with kept points, and a cancelled critic", () => {
    expect(walk([["GO", { critic: true }], ["CLEAN"]])).toEqual(["GO>critic", "CLEAN>idle"]);
    expect(walk([["GO", { critic: true }], ["POINTS"], ["RUN_DONE"], ["CHECKS_GREEN"]])).toEqual([
      "GO>critic",
      "POINTS>judging",
      "RUN_DONE>checking",
      "CHECKS_GREEN>idle",
    ]);
    expect(walk([["GO", { critic: true }], ["STOPPED"]])).toEqual(["GO>critic", "STOPPED>idle"]);
    // A failed critic sends CLEAN: the phase critic has no WAIT edge.
    expect(phaseStep("critic", "WAIT").can).toBe(false);
  });

  test("review judging with push-back ends at idle, so the questions come at idle; a judging run with no change still takes RUN_DONE to checking", () => {
    expect(walk([["GO", { review: true }], ["POINTS", { roundsLeft: true }], ["RUN_DONE"], ["CHECKS_GREEN"]])).toEqual([
      "GO>reviewing",
      "POINTS>judging",
      "RUN_DONE>checking",
      "CHECKS_GREEN>idle",
    ]);
    expect(phaseStep("judging", "RUN_DONE", { ...NO_FACTS, unchanged: true }).to).toBe("checking");
    for (const type of ["WAIT", "STOPPED"] as const) expect(phaseStep("judging", type).to).toBe("idle");
  });

  test("RUN_OPEN: a build run with open tasks goes back to idle, so GO builds again; only building takes it", () => {
    expect(
      walk([
        ["GO", { run: true }],
        ["RUN_OPEN", { continuesLeft: true }],
        ["GO", { run: true }],
        ["RUN_OPEN", { continuesLeft: true }],
        ["GO", { run: true }],
        ["RUN_OPEN"],
      ]),
    ).toEqual(["GO>building", "RUN_OPEN>idle", "GO>building", "RUN_OPEN>idle", "GO>building", "RUN_OPEN>idle"]);
    // A queued follow-up comes first after an automatic continue, as after the user's Continue.
    expect(
      walk([
        ["GO", { run: true }],
        ["RUN_OPEN", { continuesLeft: true }],
        ["GO", { follow: true, run: true }],
      ]),
    ).toEqual(["GO>building", "RUN_OPEN>idle", "GO>following"]);
    for (const state of PHASES.filter((p) => p !== "building"))
      expect(phaseStep(state, "RUN_OPEN", { ...NO_FACTS, continuesLeft: true }).can).toBe(false);
  });

  test("Fix these too and Fix it anyway: following with a change goes to checking; with no change back to idle", () => {
    expect(walk([["GO", { follow: true }], ["RUN_DONE"], ["CHECKS_GREEN"], ["GO", { review: true }], ["CLEAN"]])).toEqual([
      "GO>following",
      "RUN_DONE>checking",
      "CHECKS_GREEN>idle",
      "GO>reviewing",
      "CLEAN>idle",
    ]);
    expect(
      walk([
        ["GO", { follow: true }],
        ["RUN_DONE", { unchanged: true }],
      ]),
    ).toEqual(["GO>following", "RUN_DONE>idle"]);
  });
});

describe("senders (part-session.md section 9.7, invariant 7)", () => {
  // A sender passes the event to advance(), advancePart(), or the phase send helper as `type: "E"`, or returns it from an event helper
  // (gates.ts eventOf: `return "E"`; tasks.ts adoption: `? "E" : "F"`). BUILD has no sender: the create route uses initialTransition.
  const root = join(import.meta.dir, "../../src/server");
  const sources = (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => /\.ts$/.test(f) && !f.replaceAll("\\", "/").endsWith("tasks/machine.ts"))
    .map((f) => readFileSync(join(root, f), "utf8"))
    .join("\n");
  const sent = (e: string) => new RegExp(`(?:type: |return |\\? |" : )"${e}"`).test(sources);
  const events = [...new Set([...TASK_EVENTS, ...PART_EVENTS, ...PHASE_EVENTS])].filter((e) => e !== "BUILD");

  test("each event has a sender or is in RESERVED with its owner package", () => {
    expect(events.filter((e) => !sent(e) && !RESERVED[e])).toEqual([]);
    for (const owner of Object.values(RESERVED)) expect(owner?.length).toBeGreaterThan(0);
  });

  // The checklist machine has an event REOPEN too, so the task event gets its own check.
  test("AC-B470: the task REOPEN has its own sender, reopen() of tasks.ts", () => {
    expect(readFileSync(join(root, "tasks/tasks.ts"), "utf8")).toMatch(
      /advance\(db, \{ task: id, version: t\.version \}, \{ type: "REOPEN" \}/,
    );
  });

  test("no RESERVED event has a sender", () => {
    expect(Object.keys(RESERVED).filter(sent)).toEqual([]);
    expect(Object.keys(RESERVED).filter((e) => !(events as string[]).includes(e))).toEqual([]);
  });
});

describe("purity", () => {
  // Keys that run code or start an actor in XState v5.
  const EFFECTS = ["entry", "exit", "invoke", "actions", "after", "always", "onDone", "onError"];
  const effectKeys = (v: unknown, path: string): string[] =>
    v === null || typeof v !== "object"
      ? []
      : Object.entries(v).flatMap(([k, x]) => [...(EFFECTS.includes(k) ? [`${path}.${k}`] : []), ...effectKeys(x, `${path}.${k}`)]);

  test("the machine configs have no entry, exit, or transition actions and no invoke", () => {
    for (const m of [taskMachine, partMachine, phaseMachine, proposalMachine, repoAskMachine, commandFindMachine]) {
      expect(effectKeys(m.config, m.id)).toEqual([]);
      expect(Object.keys(m.implementations.actions)).toEqual([]);
      expect(Object.keys(m.implementations.actors)).toEqual([]);
      expect(Object.keys(m.implementations.delays)).toEqual([]);
    }
  });

  test("machine.ts imports only xstate and types", () => {
    const text = readFileSync(join(import.meta.dir, "../../src/server/tasks/machine.ts"), "utf8");
    const imports = text.match(/^import[^;]*;/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((i) => !i.startsWith("import type ") && !/ from "xstate";$/.test(i))).toEqual([]);
  });

  test("no source file under src/ uses createActor", () => {
    const root = join(import.meta.dir, "../../src");
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((f) => readFileSync(join(root, f), "utf8").includes("createActor"))).toEqual([]);
  });
});

describe("machineMermaid", () => {
  test("the task machine diagram", () => {
    expect(machineMermaid(taskMachine)).toBe(`stateDiagram-v2
  [*] --> interview
  interview --> interview: ASKED
  interview --> spec_draft: ANSWERED
  interview --> stopped: STOP
  interview --> failed: FAIL
  spec_draft --> implementing: APPROVE if sized
  spec_draft --> stopped: STOP
  spec_draft --> failed: FAIL
  implementing --> implementing: PART_READY
  implementing --> ready: LAST_PR_OPEN
  implementing --> stopped: STOP
  implementing --> failed: FAIL
  ready --> done: ALL_MERGED if nothingLeft
  ready --> done: CLOSE
  ready --> implementing: START_BUILDING
  ready --> stopped: STOP
  ready --> failed: FAIL
  stopped --> interview: RESUME if stoppedFrom interview
  stopped --> spec_draft: RESUME if stoppedFrom spec_draft
  stopped --> implementing: RESUME if stoppedFrom implementing
  stopped --> ready: RESUME if stoppedFrom ready
  stopped --> done: CLOSE
  stopped --> failed: FAIL
  done --> done: CLOSE
  done --> ready: REOPEN if closedFrom ready
  done --> stopped: REOPEN if closedFrom stopped
  failed --> [*]`);
  });

  test("the part machine diagram", () => {
    expect(machineMermaid(partMachine)).toBe(`stateDiagram-v2
  [*] --> planned
  planned --> implementing: START
  planned --> abandoned: ABANDON
  planned --> pr_open: ADOPT_OPEN
  planned --> merged: ADOPT_MERGED
  implementing --> self_reviewed: REVIEWED
  implementing --> implementing: RESTART if unpushed
  implementing --> abandoned: ABANDON
  self_reviewed --> pr_open: PR_OPENED
  self_reviewed --> merged: MERGED
  self_reviewed --> implementing: RESTART if unpushed
  self_reviewed --> abandoned: ABANDON
  pr_open --> changes_requested: CHANGES_REQUESTED
  pr_open --> approved: GATE_PASSED if gate
  pr_open --> merged: MERGED
  pr_open --> declined: DECLINED
  pr_open --> self_reviewed: MISSED
  changes_requested --> approved: GATE_PASSED if gate
  changes_requested --> pr_open: GATE_FAILED
  changes_requested --> merged: MERGED
  changes_requested --> declined: DECLINED
  changes_requested --> self_reviewed: MISSED
  approved --> changes_requested: CHANGES_REQUESTED
  approved --> pr_open: GATE_FAILED
  approved --> merged: MERGED
  approved --> declined: DECLINED
  approved --> self_reviewed: MISSED
  merged --> self_reviewed: MISSED
  declined --> pr_open: REOPENED
  declined --> merged: MERGED
  declined --> self_reviewed: MISSED
  declined --> abandoned: ABANDON
  abandoned --> [*]`);
  });

  test("the phase machine diagram (part-session.md section 9.3.7)", () => {
    expect(machineMermaid(phaseMachine)).toBe(`stateDiagram-v2
  [*] --> idle
  idle --> following: GO if look
  idle --> following: GO if repair
  idle --> setup: GO if setup
  idle --> baseline: GO if baseline
  idle --> following: GO if follow
  idle --> building: GO if run
  idle --> checking: GO if checks
  idle --> critic: GO if critic
  idle --> reviewing: GO if review
  idle --> updating: UPDATE
  setup --> idle: CLEAN
  setup --> idle: WAIT
  setup --> idle: STOPPED
  baseline --> idle: CLEAN
  baseline --> idle: WAIT
  baseline --> idle: STOPPED
  building --> checking: RUN_DONE
  building --> idle: RUN_OPEN if continuesLeft
  building --> idle: RUN_OPEN
  building --> building: RUN_CUT if firstCut
  building --> idle: RUN_CUT
  building --> idle: WAIT
  building --> idle: STOPPED
  checking --> idle: CHECKS_GREEN
  checking --> idle: CHECKS_RED if afterUpdate
  checking --> idle: CHECKS_RED if redBefore
  checking --> fixing: CHECKS_RED if triesLeft
  checking --> idle: CHECKS_RED
  checking --> idle: WAIT
  checking --> idle: STOPPED
  fixing --> idle: RUN_DONE if unchanged
  fixing --> checking: RUN_DONE
  fixing --> fixing: RUN_CUT if firstCut
  fixing --> idle: RUN_CUT
  fixing --> idle: WAIT
  fixing --> idle: STOPPED
  critic --> judging: POINTS
  critic --> idle: CLEAN
  critic --> idle: STOPPED
  judging --> checking: RUN_DONE
  judging --> judging: RUN_CUT if firstCut
  judging --> idle: RUN_CUT
  judging --> idle: WAIT
  judging --> idle: STOPPED
  reviewing --> judging: POINTS if roundsLeft
  reviewing --> idle: POINTS
  reviewing --> idle: CLEAN
  reviewing --> idle: WAIT
  reviewing --> idle: STOPPED
  following --> idle: RUN_DONE if unchanged
  following --> checking: RUN_DONE
  following --> following: RUN_CUT if firstCut
  following --> idle: RUN_CUT
  following --> idle: WAIT
  following --> idle: STOPPED
  updating --> checking: CLEAN
  updating --> resolving: CONFLICT
  updating --> idle: WAIT
  updating --> idle: STOPPED
  resolving --> updating: RUN_DONE
  resolving --> idle: WAIT
  resolving --> idle: STOPPED`);
  });
});

// ---------- advance(): the state from SQLite, can(), transition(), and the write with the version check ----------

describe("advance", () => {
  const dir = mkdtempSync(join(tmpdir(), "rl-machine-"));
  const db: Database = openDb(join(dir, "tasks.sqlite"));
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  const newTask = (state: TaskState = "interview", size: string | null = null) =>
    (
      db
        .query(`INSERT INTO task (project, repo, key, title, state, size, target_branch, spec_dir, created_at, updated_at)
          VALUES ('P', 'r', $key, 'T', $state, $size, 'main', 'specs/K/', 1, 1) RETURNING id`)
        .get({ key: `K-${Math.floor(Math.random() * 1e9)}`, state, size }) as { id: number }
    ).id;
  const row = (id: number) =>
    db.query("SELECT state, stopped_from, version, updated_at FROM task WHERE id = $id").get({ id }) as {
      state: TaskState;
      stopped_from: TaskState | null;
      version: number;
      updated_at: number;
    };

  test("a small task walks to implementing; each write raises the version", () => {
    const id = newTask();
    expect(advance(db, { task: id, version: 0 }, { type: "ASKED" }, {}, 5)).toEqual({ status: 200, state: "interview", version: 1 });
    expect(advance(db, { task: id, version: 1 }, { type: "ANSWERED" }, {}, 6)).toEqual({ status: 200, state: "spec_draft", version: 2 });
    db.query("UPDATE task SET size = 'small' WHERE id = $id").run({ id });
    expect(advance(db, { task: id, version: 2 }, { type: "APPROVE" }, {}, 7)).toEqual({ status: 200, state: "implementing", version: 3 });
    expect(row(id)).toEqual({ state: "implementing", stopped_from: null, version: 3, updated_at: 7 });
  });

  // spec-pr-path.md section 3.2: the plan review choice is no machine fact, so every stored value gives the same transition.
  test("AC-SP1: advance reads no planReview: a large plan goes to implementing with self, spec-pr, none, or another value", () => {
    const walk = (settings: string) => {
      const id = newTask("spec_draft", "large");
      db.query("UPDATE task SET settings_json = $s WHERE id = $id").run({ id, s: settings });
      const r = advance(db, { task: id, version: 0 }, { type: "APPROVE" });
      return "state" in r ? r.state : null;
    };
    expect(walk('{"planReview":"self"}')).toBe("implementing");
    expect(walk('{"planReview":"spec-pr"}')).toBe("implementing");
    expect(walk("{}")).toBe("implementing");
    expect(walk('{"planReview":"other"}')).toBe("implementing");
  });

  test("a refused event returns 409 with the sentence of the state and writes nothing", () => {
    const id = newTask("interview");
    expect(advance(db, { task: id, version: 0 }, { type: "APPROVE" })).toEqual({
      status: 409,
      error: TASK_STATE_TEXT.interview,
      state: "interview",
      version: 0,
    });
    expect(row(id)).toEqual({ state: "interview", stopped_from: null, version: 0, updated_at: 1 });
  });

  test("an old version returns 409 and writes nothing; an unknown task returns 404", () => {
    const id = newTask("interview");
    expect(advance(db, { task: id, version: 3 }, { type: "ASKED" })).toEqual({
      status: 409,
      error: TASK_CHANGED,
      state: "interview",
      version: 0,
    });
    expect(row(id).version).toBe(0);
    expect(advance(db, { task: 999_999, version: 0 }, { type: "ASKED" })).toEqual({ status: 404, error: "Task not found." });
  });

  test("STOP stores stopped_from, and RESUME goes back and clears it", () => {
    const id = newTask("spec_draft", "large");
    expect(advance(db, { task: id, version: 0 }, { type: "STOP" }).status).toBe(200);
    expect(row(id)).toMatchObject({ state: "stopped", stopped_from: "spec_draft", version: 1 });
    expect(advance(db, { task: id, version: 1 }, { type: "STOP" }).status).toBe(409);
    expect(advance(db, { task: id, version: 1 }, { type: "RESUME" })).toEqual({ status: 200, state: "spec_draft", version: 2 });
    expect(row(id)).toMatchObject({ state: "spec_draft", stopped_from: null });
  });

  // spec.md section 6.35: what CLOSE and REOPEN write. A held part row stays through both; FAIL and ALL_MERGED still clear it.
  test("AC-B471: CLOSE stores closed_from and keeps stopped_from and a held part; REOPEN gives all back; CLOSE of done keeps closed_from", () => {
    const id = newTask("implementing", "small");
    const held = JSON.stringify({ kind: "held", step: null, text: "On hold." });
    db.query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, blocked_json, created_at, updated_at)
      VALUES ($id, 1, 'part', 'One', 'feature/K-1-one', 'main', 'implementing', $held, 1, 1)`).run({ id, held });
    const closed = () => db.query("SELECT closed_from FROM task WHERE id = $id").get({ id }) as { closed_from: TaskState | null };
    const partReason = () =>
      (db.query("SELECT blocked_json FROM task_part WHERE task = $id").get({ id }) as { blocked_json: string | null }).blocked_json;
    expect(advance(db, { task: id, version: 0 }, { type: "STOP" }).status).toBe(200);
    expect(advance(db, { task: id, version: 1 }, { type: "CLOSE" })).toEqual({ status: 200, state: "done", version: 2 });
    expect([row(id).stopped_from, closed().closed_from, partReason()]).toEqual(["implementing", "stopped", held]);
    expect(advance(db, { task: id, version: 2 }, { type: "CLOSE" })).toEqual({ status: 200, state: "done", version: 3 });
    expect([row(id).stopped_from, closed().closed_from]).toEqual(["implementing", "stopped"]);
    expect(advance(db, { task: id, version: 3 }, { type: "REOPEN" })).toEqual({ status: 200, state: "stopped", version: 4 });
    expect([row(id).stopped_from, closed().closed_from, partReason()]).toEqual(["implementing", null, held]);
    expect(advance(db, { task: id, version: 4 }, { type: "RESUME" })).toEqual({ status: 200, state: "implementing", version: 5 });
    expect(advance(db, { task: id, version: 5 }, { type: "LAST_PR_OPEN" })).toEqual({ status: 200, state: "ready", version: 6 });
    expect(advance(db, { task: id, version: 6 }, { type: "CLOSE" })).toEqual({ status: 200, state: "done", version: 7 });
    expect([row(id).stopped_from, closed().closed_from, partReason()]).toEqual([null, "ready", held]);
    expect(advance(db, { task: id, version: 7 }, { type: "REOPEN" })).toEqual({ status: 200, state: "ready", version: 8 });
    // A done task whose PRs merged has no closed_from: a later CLOSE keeps it null, and REOPEN is refused.
    expect(advance(db, { task: id, version: 8 }, { type: "ALL_MERGED" })).toEqual({ status: 200, state: "done", version: 9 });
    expect([closed().closed_from, partReason()]).toEqual([null, null]);
    expect(advance(db, { task: id, version: 9 }, { type: "CLOSE" }).status).toBe(200);
    expect(closed().closed_from).toBeNull();
    expect(advance(db, { task: id, version: 10 }, { type: "REOPEN" })).toEqual({
      status: 409,
      error: TASK_STATE_TEXT.done,
      state: "done",
      version: 10,
    });
  });

  // spec-pr-path.md section 3.2: the stored plan review choice is no machine fact, so a large plan for a spec PR builds too.
  test("AC-SP1: APPROVE of a large plan for a spec PR goes to implementing; a plan without a size is refused", () => {
    const id = newTask("spec_draft", "large");
    db.query(`UPDATE task SET settings_json = '{"planReview":"spec-pr"}' WHERE id = $id`).run({ id });
    expect(advance(db, { task: id, version: 0 }, { type: "APPROVE" })).toEqual({ status: 200, state: "implementing", version: 1 });
    const none = newTask("spec_draft");
    expect(advance(db, { task: none, version: 0 }, { type: "APPROVE" })).toEqual({
      status: 409,
      error: TASK_STATE_TEXT.spec_draft,
      state: "spec_draft",
      version: 0,
    });
  });

  test("inside a caller transaction, a later failure undoes the state write and the step row", () => {
    const id = newTask("interview");
    expect(() =>
      db.transaction(() => {
        expect(advance(db, { task: id, version: 0 }, { type: "ANSWERED" }).status).toBe(200);
        db.query("INSERT INTO task_step (task, ord, kind, state, started_at) VALUES ($id, 1, 'spec', 'running', 1)").run({ id });
        throw new Error("run start failed");
      })(),
    ).toThrow("run start failed");
    expect(row(id)).toMatchObject({ state: "interview", version: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM task_step WHERE task = $id").get({ id })).toEqual({ n: 0 });
  });

  test("advancePart writes the part state and raises the task version", () => {
    const id = newTask("implementing", "large");
    const part = (
      db
        .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
          VALUES ($id, 1, 'part', 'One', 'feature/K-1-one', 'main', 'planned', 1, 1) RETURNING id`)
        .get({ id }) as { id: number }
    ).id;
    expect(advancePart(db, { task: id, version: 0, part }, { type: "START" }, {}, 9)).toEqual({
      status: 200,
      state: "implementing",
      version: 1,
    });
    expect(db.query("SELECT state, updated_at FROM task_part WHERE id = $part").get({ part })).toEqual({
      state: "implementing",
      updated_at: 9,
    });
    expect(row(id).version).toBe(1);
    expect(advancePart(db, { task: id, version: 0, part }, { type: "REVIEWED" })).toMatchObject({ status: 409, error: TASK_CHANGED });
    expect(advancePart(db, { task: id, version: 1, part }, { type: "MERGED" })).toMatchObject({
      status: 409,
      error: "This part is building.",
      state: "implementing",
    });
    expect(advancePart(db, { task: id + 1, version: 1, part }, { type: "REVIEWED" })).toEqual({ status: 404, error: "Part not found." });
    expect(row(id).version).toBe(1);
  });

  test("AC-B297: recoverTasks fails the running step of a running task run; the task keeps its state with the reason error/restart", () => {
    const id = newTask("implementing", "small");
    const done = newTask("done", "small");
    const run = (task: number) =>
      (
        db
          .query(`INSERT INTO review_run (pr, task, kind, profile, note, idem_key, source_head, target_head, status, started_at)
            VALUES (NULL, $task, 'implement', 'general', '', $key, 'a', 'b', 'running', 1) RETURNING id`)
          .get({ task, key: `t${task}` }) as { id: number }
      ).id;
    const r1 = run(id);
    run(done);
    db.query("INSERT INTO task_step (task, ord, kind, run, state, started_at) VALUES ($id, 1, 'implement', $run, 'running', 1)").run({
      id,
      run: r1,
    });
    db.query("INSERT INTO task_step (task, ord, kind, state, started_at) VALUES ($id, 2, 'check', 'ok', 1)").run({ id });
    recoverTasks(db, 50);
    expect(row(id)).toMatchObject({ state: "implementing", stopped_from: null, version: 1 });
    const b = db.query("SELECT blocked_json FROM task WHERE id = $id").get({ id }) as { blocked_json: string };
    expect(JSON.parse(b.blocked_json)).toMatchObject({ kind: "error", cause: "restart", step: 1 });
    expect(row(done)).toMatchObject({ state: "done", version: 0 });
    expect(db.query("SELECT ord, state, ended_at FROM task_step WHERE task = $id ORDER BY ord").all({ id })).toEqual([
      { ord: 1, state: "failed", ended_at: 50 },
      { ord: 2, state: "ok", ended_at: null },
    ]);
  });

  // part-session.md section 9.7, invariant 8, as the fixtures check it. The update driver keeps its row open beside one resolve or check
  // row of the same update.
  test("invariant 8: an open update row with one open resolve or check row of the same update is no hit; every other pair is", () => {
    const hits = (rows: [Parameters<typeof insertStep>[1]["kind"], string, "waiting" | "running"][]) => {
      const task = newTask("ready", "small");
      const part = (
        db
          .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
            VALUES ($task, 1, 'single', 'T', 'b', 'main', 'self_reviewed', 1, 1) RETURNING id`)
          .get({ task }) as { id: number }
      ).id;
      for (const [kind, item, state] of rows) insertStep(db, { task, part, kind, item, state });
      return openTwice(db)
        .filter((x) => x.part === part)
        .map((x) => x.rows);
    };
    expect(
      hits([
        ["update", "U1", "running"],
        ["resolve", "U1", "running"],
      ]),
    ).toEqual([]);
    expect(
      hits([
        ["update", "U2", "running"],
        ["check", "U2", "running"],
      ]),
    ).toEqual([]);
    expect(
      hits([
        ["update", "U1", "running"],
        ["check", "U2", "running"],
      ]),
    ).toEqual(["update:U1 check:U2"]);
    expect(
      hits([
        ["update", "U1", "running"],
        ["implement", "build", "waiting"],
      ]),
    ).toEqual(["update:U1 implement:build"]);
    expect(
      hits([
        ["update", "U1", "running"],
        ["resolve", "U1", "running"],
        ["check", "U1", "running"],
      ]),
    ).toEqual(["update:U1 resolve:U1 check:U1"]);
    expect(
      hits([
        ["fix", "checks", "waiting"],
        ["check", "checks", "running"],
      ]),
    ).toEqual(["fix:checks check:checks"]);
    // ps4-plan.md WP-7: one waiting message beside one open row is no hit. Two messages, or a running instruct row, are.
    expect(
      hits([
        ["implement", "build", "running"],
        ["instruct", "I1", "waiting"],
      ]),
    ).toEqual([]);
    expect(
      hits([
        ["implement", "build", "running"],
        ["instruct", "I1", "waiting"],
        ["instruct", "I2", "waiting"],
      ]),
    ).toEqual(["implement:build instruct:I1 instruct:I2"]);
    expect(
      hits([
        ["implement", "build", "running"],
        ["instruct", "I1", "running"],
      ]),
    ).toEqual(["implement:build instruct:I1"]);
  });

  test("ps4-plan.md WP-7: STOP (a Stop or a failed build) ends the waiting messages of the task as stopped and marks a running one", () => {
    const part = (task: number, ord: number) =>
      (
        db
          .query(`INSERT INTO task_part (task, ord, kind, title, branch, base_branch, state, created_at, updated_at)
            VALUES ($task, $ord, 'part', 'P', $branch, 'main', 'implementing', 1, 1) RETURNING id`)
          .get({ task, ord, branch: `feature/K-${task}-${ord}` }) as { id: number }
      ).id;
    const message = (task: number, p: number, item: string, state: "waiting" | "running") => {
      const s = insertStep(db, { task, part: p, kind: "instruct", item, state });
      patchStep(db, s, { instruct: { text: item, part: p, blockedBefore: null, result: null, committed: false } });
      return s;
    };
    const of = (id: number) =>
      db
        .query(`SELECT state, json_extract(detail_json, '$.instruct.result') AS result, json_extract(detail_json, '$.notes[#-1]') AS note
          FROM task_step WHERE id = $id`)
        .get({ id });
    for (const stop of ["route", "failed"] as const) {
      const id = newTask("implementing");
      const other = newTask("implementing");
      const one = part(id, 1);
      const waiting = message(id, one, "I1", "waiting");
      const running = message(id, part(id, 2), "I2", "running");
      const build = insertStep(db, { task: id, part: one, kind: "implement", item: "build", state: "running" });
      const kept = message(other, part(other, 1), "I3", "waiting");
      // A row with the default detail '{}' has no notes array: the note must still land.
      const bare = insertStep(db, { task: id, part: one, kind: "instruct", item: "I4", state: "waiting" });
      if (stop === "route") expect(advance(db, { task: id, version: 0 }, { type: "STOP" }).status).toBe(200);
      else stopForRun(db, { task: id, version: 0 }, null, { status: "failed", text: "The build stopped: x" });
      expect([stop, row(id).state, of(waiting), of(running), of(build), of(kept)]).toEqual([
        stop,
        "stopped",
        { state: "cancelled", result: "stopped", note: SEND_STOPPED },
        { state: "running", result: "stopped", note: null },
        { state: "running", result: null, note: null },
        { state: "waiting", result: null, note: null },
      ]);
      expect([db.query("SELECT detail_json FROM task_step WHERE id = $id").get({ id: bare }), of(bare)]).toEqual([
        { detail_json: JSON.stringify({ notes: [SEND_STOPPED] }) },
        { state: "cancelled", result: null, note: SEND_STOPPED },
      ]);
    }
  });
});
