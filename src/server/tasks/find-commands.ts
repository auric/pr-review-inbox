// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Find the commands" (docs/plans/review-v2/find-commands.md section 2). One read-only run reads a snapshot of the fetched head of the
// target branch. It proposes command changes. It has no task step while it runs, and it moves no task or part state. Thus the busy
// guard of messages, updates, and Undo stays free. Its finish writes one step row. A change runs only after the user's Approve writes
// it to the command list of the task. The machine is commandFindMachine (machine.ts).
import type { Database } from "bun:sqlite";
import { transition } from "xstate";
import { oneLine } from "../../shared/consult";
import { MAX_TASK_COMMANDS, type TaskCommandsInput } from "../../shared/dto";
import {
  type CommandProposal,
  findCommandsJsonSchema,
  findCommandsResult,
  PLAN_CHECK_TURNS,
  type StepDetailInput,
  stepDetail,
  TASK_STATE_TEXT,
  type TaskCommand,
} from "../../shared/task";
import type { Live } from "../live";
import { findCommandsAgent } from "../review/catalog";
import type { ReviewJobs, TaskRunStart } from "../review/jobs";
import { type Ending, judgeTask } from "../review/judge";
import { buildFindCommandsPrompt } from "../review/prompt";
import type { ContextFile } from "../review/workspace";
import type { Settings } from "../settings";
import { patchStep } from "./implement";
import { type CommandFindContext, type CommandFindEvent, type CommandFindState, commandFindMachine } from "./machine";
import { checkFound, decideAll, droppedAll, foundList, PROPOSALS_DROPPED, STALE_PROPOSAL } from "./proposals";
import {
  blockedOf,
  commandFindOf,
  commandsFile,
  defaultIds,
  findKey,
  removeFromDefaults,
  saveToDefaults,
  setTaskCommands,
  TASK_CHANGED,
  type TaskResult,
  type TaskRow,
  taskCommands,
  taskDto,
  taskProfile,
  taskRow,
  WORKING,
} from "./tasks";

export type FinderDeps = { review: ReviewJobs; settings: Settings; live: Live; working: (id: number) => boolean };

export const FIND_RUNNING = "Claude looks for the commands already.";
export const FIND_OPEN = "Approve or discard the found commands first.";
export const FIND_NONE = "Claude found no new command.";
export const FIND_STOPPED = "Stopped. The search for commands did not end.";
export const FIND_NO_LIST = "This task has no command list yet. Approve the plan first.";
export const FIND_COMMAND_WAITS = "A command change of a repair waits for you. Approve or discard it first.";
export const NO_FOUND = "No found command waits for this step.";

const Q = {
  // The commands of each check row of the task, newest row first. A setup row has the item setup.
  checks: `SELECT s.item, json_extract(c.value, '$.id') AS id, json_extract(c.value, '$.name') AS name,
      json_extract(c.value, '$.argv') AS argv, json_extract(c.value, '$.timeoutSec') AS timeout
    FROM task_step s, json_each(s.detail_json, '$.commands') c WHERE s.task = $task AND s.kind = 'check' ORDER BY s.id DESC, c.key`,
  // loop.ts runPart: a code part needs a test command, and a spec part needs none.
  codePart: "SELECT 1 FROM task_part WHERE task = $task AND kind <> 'spec' LIMIT 1",
  row: "SELECT detail_json FROM task_step WHERE id = $id AND task = $task AND kind = 'spec' AND item = 'commands'",
  insert: `INSERT INTO task_step (task, part, kind, run, state, item, detail_json, ord, started_at, ended_at)
    VALUES ($task, NULL, 'spec', $run, $state, 'commands', $detail, (SELECT COALESCE(MAX(ord), 0) + 1 FROM task_step WHERE task = $task),
      $started, $now)`,
};

// The next state, or null when the machine refuses the event.
function findNext(state: CommandFindState, type: CommandFindEvent["type"], context: Partial<CommandFindContext> = {}) {
  const s = commandFindMachine.resolveState({
    value: state,
    context: { startable: false, live: false, decidable: false, ...context },
  });
  return s.can({ type }) ? (transition(commandFindMachine, s, { type })[0].value as CommandFindState) : null;
}

const needsTest = (db: Database, task: number) => db.query(Q.codePart).get({ task }) !== null;
const live = (t: TaskRow) => t.state === "implementing" || t.state === "ready";

// context/earlier.md: the commands that earlier checks of the task ran. It skips a command of the list, by argv or by name. Newest
// first, one entry for each argv, at most MAX_TASK_COMMANDS entries, as one list holds at most that many.
export function earlierFile(db: Database, task: number, commands: readonly TaskCommand[]): ContextFile {
  type Row = { item: string | null; id: string | null; name: string | null; argv: string | null; timeout: number | null };
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const r of db.query(Q.checks).all({ task }) as Row[]) {
    const argv = r.argv === null ? null : (JSON.parse(r.argv) as unknown);
    if (!Array.isArray(argv) || r.name === null) continue;
    const key = JSON.stringify(argv);
    if (seen.has(key) || commands.some((c) => JSON.stringify(c.argv) === key || c.name.trim() === r.name?.trim())) continue;
    seen.add(key);
    const kind = r.item === "setup" ? "setup" : "a check (build, test, or lint)";
    lines.push(`- ${r.id ?? "(no ID)"} ${oneLine(r.name)}: \`${key}\`, ${kind}${r.timeout ? `, time limit ${r.timeout} s` : ""}`);
    if (lines.length >= MAX_TASK_COMMANDS) break;
  }
  return {
    name: "earlier.md",
    text: ["# Earlier commands", "", ...(lines.length ? lines : ["No earlier check ran a command that the list lacks."]), ""].join("\n"),
  };
}

// The finish of a search: one step row in the transaction of the run end.
function finish(db: Database, task: number, run: number, started: number, e: Ending) {
  const t = taskRow(db, task);
  if (!t) return;
  const r = e.status === "cancelled" ? null : findCommandsResult.safeParse(e.result?.task);
  const found = r?.success ? r.data : null;
  const c = found
    ? checkFound({ changes: found.changes, commands: taskCommands(db, task), taken: defaultIds(db, t), needsTest: needsTest(db, task) })
    : null;
  const type: CommandFindEvent["type"] = r === null ? "STOPPED" : !c ? "FAILED" : c.proposals.length ? "FOUND" : "NONE";
  // FOUND goes to open only while the task is implementing or ready. Else its changes drop at once.
  const open = findNext("running", type, { live: live(t) }) === "open";
  const detail: StepDetailInput =
    !found || !c
      ? { notes: [type === "STOPPED" ? FIND_STOPPED : (e.text ?? "The run failed.")] }
      : {
          summary: found.summary,
          proposals: open ? c.proposals : droppedAll(c.proposals),
          notes: type === "NONE" ? [FIND_NONE, ...c.notes] : open ? c.notes : [...c.notes, PROPOSALS_DROPPED],
        };
  const state = type === "STOPPED" ? "cancelled" : type === "FAILED" ? "failed" : "ok";
  db.query(Q.insert).run({ task, run, state, detail: JSON.stringify(stepDetail.parse(detail)), started, now: Date.now() });
}

function findRun(db: Database, deps: FinderDeps, t: TaskRow): TaskRunStart {
  const p = taskProfile(deps.settings.profiles(), t);
  const commands = taskCommands(db, t.id);
  const started = Date.now();
  return {
    task: t.id,
    kind: "spec",
    key: findKey(t.id),
    project: t.project,
    repo: t.repo,
    // find-commands.md section 6, question 3: the fetched head of the target branch, so no commit is given.
    branch: t.target_branch,
    profile: p,
    files: [commandsFile(commands), earlierFile(db, t.id, commands)],
    attachments: [],
    own: [],
    maxTurns: PLAN_CHECK_TURNS,
    schema: findCommandsJsonSchema(),
    agent: findCommandsAgent(p),
    prompt: (head, instructions) =>
      buildFindCommandsPrompt({
        key: t.key,
        project: t.project,
        repo: t.repo,
        branch: t.target_branch,
        head,
        taskFile: false,
        attachments: false,
        answers: false,
        instructions,
      }),
    judge: (o, _ws, servers, gaps) =>
      judgeTask(o, findCommandsResult, "command search", servers, gaps, async (r) => ({ result: r, skipped: [] })),
    started: () => {},
    finish: (d, run, e) => {
      finish(d, t.id, run.id, started, e);
      return undefined;
    },
  };
}

const conflict = (db: Database, id: number, error: string): TaskResult => {
  const t = taskRow(db, id);
  return t ? { status: 409, error, task: taskDto(db, t) } : { status: 404, error: "Task not found." };
};

// POST /api/tasks/:id/find-commands (find-commands.md section 2.6, FIND). It writes only the run row. The state check and the insert of
// taskRun stay in one synchronous block. Thus a second click starts no second run.
export function startFind(db: Database, deps: FinderDeps, id: number, input: { version: number }): TaskResult {
  const t = taskRow(db, id);
  if (!t) return { status: 404, error: "Task not found." };
  if (t.version !== input.version) return conflict(db, id, TASK_CHANGED);
  const state = commandFindOf(db, id, taskCommands(db, id)).state;
  if (state === "running") return conflict(db, id, FIND_RUNNING);
  if (state === "open") return conflict(db, id, FIND_OPEN);
  const problem = !live(t)
    ? TASK_STATE_TEXT[t.state]
    : t.commands_json === null
      ? FIND_NO_LIST
      : blockedOf(t)?.kind === "command"
        ? FIND_COMMAND_WAITS
        : null;
  if (problem) return conflict(db, id, problem);
  const busy = deps.review.busy();
  if (busy) return { status: 409, error: busy.error, running: busy.running };
  if (findNext(state, "FIND", { startable: true }) !== "running") return conflict(db, id, TASK_STATE_TEXT[t.state]);
  const r = deps.review.taskRun(db, findRun(db, deps, t));
  if (r.status === 409) return { status: 409, error: r.conflict.error, running: r.conflict.running };
  deps.live.broadcast("changed", { tasks: [id] });
  return { status: 202, task: taskDto(db, taskRow(db, id) as TaskRow) };
}

// POST /api/tasks/:id/commands/:step of a finder row (find-commands.md section 2.6, DECIDED). All choices apply in one transaction, or
// none. Approve writes the task list, and with defaults the defaults by R8. It sets no reason and starts nothing.
export function decideFound(db: Database, deps: FinderDeps, id: number, step: number, input: TaskCommandsInput): TaskResult {
  const t = taskRow(db, id);
  if (!t) return { status: 404, error: "Task not found." };
  if (t.version !== input.version) return conflict(db, id, TASK_CHANGED);
  const row = db.query(Q.row).get({ id: step, task: id }) as { detail_json: string } | null;
  const props = row ? stepDetail.parse(JSON.parse(row.detail_json)).proposals : [];
  if (!props.length || props.some((p) => p.decision !== "open")) return conflict(db, id, NO_FOUND);
  const given = new Map(input.decisions.map((x) => [x.n, x.choice]));
  if (given.size !== input.decisions.length) return { status: 400, error: "Each change takes one choice." };
  for (const n of given.keys()) if (n >= props.length) return { status: 400, error: `Claude proposed no change ${n + 1}.` };
  if (given.size !== props.length) return { status: 400, error: "Pick Approve or Discard for each change." };
  if (!live(t)) return conflict(db, id, TASK_STATE_TEXT[t.state]);
  if (deps.working(id)) return conflict(db, id, WORKING);
  const own = taskCommands(db, id);
  const next = decideAll(
    props,
    props.map((_, n) => given.get(n) ?? "discard"),
    own,
  );
  if (!next) return conflict(db, id, STALE_PROPOSAL);
  const approved = props.filter((_, n) => next[n] === "approved");
  const list = approved.length ? foundList(own, approved, defaultIds(db, t), needsTest(db, id)) : null;
  if (typeof list === "string") return conflict(db, id, list);
  if (findNext("open", "DECIDED", { decidable: true }) !== "idle") return conflict(db, id, NO_FOUND);
  const removed = approved.filter((p) => p.remove);
  const now = Date.now();
  let notes: string[] = [];
  db.transaction(() => {
    if (list && input.defaults) notes = [...saveToDefaults(db, t, own, list, now), ...removeFromDefaults(db, t, removed, now)];
    if (list) setTaskCommands(db, { task: id, version: t.version }, list, now);
    patchStep(db, step, {
      proposals: props.map((p, n): CommandProposal => ({ ...p, decision: next[n] as CommandProposal["decision"] })),
    });
  })();
  deps.live.broadcast("changed", { tasks: [id] });
  const note = notes.join(" ");
  return { status: 200, task: taskDto(db, taskRow(db, id) as TaskRow), ...(note && { defaultsNote: note }) };
}
