// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The command changes of a repair run (docs/plans/review-v2/fix-setup-checks.md part C2): the app checks of section 5.4, the stale
// check and the command list of Approve, and the decision machine of section 6.3. A change runs only after the user's Approve writes
// it to the command list of the task (R2, task-commands.md R4). The changes of a finder run (find-commands.md section 2.4) use the same
// checks and decisions. Nothing here writes to the project.
import type { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { initialTransition, transition } from "xstate";
import { oneLine } from "../../shared/consult";
import { MAX_TASK_COMMANDS } from "../../shared/dto";
import {
  type CommandProposal,
  defaultTimeoutSec,
  envForm,
  type FoundCommand,
  type ImplementResult,
  nameClash,
  nameClashText,
  type ProposalDecision,
  stepDetail,
  type TaskCommand,
  taskCommand,
} from "../../shared/task";
import { checkEnv, hostProgram, program } from "./checks";
import { patchStep } from "./implement";
import { type ProposalEvent, proposalMachine } from "./machine";
import { inside } from "./worktree";

type Change = ImplementResult["commandChange"][number];
// clean: git tracks the file, and the part did not change it since its base. changed: the part added or changed it. untracked: git
// does not track it, and an ignored file counts too.
export type FileState = "clean" | "changed" | "untracked";

export const PROPOSALS_DROPPED = "Dropped. The app did not save the command change.";
export const STALE_PROPOSAL = "The command changed since Claude proposed it. Discard this change.";
// A placeholder that passes commandId, for the schema check of a new command. Approve gives the first free cmd<n>.
const NEW_ID = "new";
const NOTE_ITEM = 120;

const short = (s: string) => {
  const t = oneLine(s);
  return t.length > NOTE_ITEM ? `${t.slice(0, NOTE_ITEM)}...` : t;
};
const sameArgv = (a: readonly string[], b: readonly string[]) => JSON.stringify(a) === JSON.stringify(b);

// The real path of p: the nearest folder that exists goes through realpath, so a link, a junction, and a Windows 8.3 name resolve.
function realOf(p: string): string {
  let head = p;
  const rest: string[] = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) return p;
    rest.unshift(basename(head));
    head = up;
  }
  try {
    return join(realpathSync.native(head), ...rest);
  } catch {
    return p;
  }
}

// The command list after the given changes. A change of an approved command takes its argv and time limit. A new command gets the
// first free ID cmd<n>, as the plan approval gives (tasks.ts plan). A new command keeps its kind. A repair run proposes only setup
// commands (problemOf), and a finder run proposes any kind (find-commands.md section 2.4). taken: the IDs of the defaults, which a new
// ID also skips (task-commands.md R2). A string: the reason that the list is not valid.
export function changedList(
  commands: readonly TaskCommand[],
  changes: readonly CommandProposal[],
  taken: readonly string[] = [],
): TaskCommand[] | string {
  const used = new Set([...commands.map((x) => x.id), ...taken]);
  let n = 1;
  const list = commands.map((x) => {
    const c = changes.find((p) => p.id === x.id);
    return c ? { ...x, argv: c.argv, timeoutSec: c.timeoutSec } : x;
  });
  for (const c of changes.filter((p) => p.id === null)) {
    while (used.has(`cmd${n}`)) n++;
    used.add(`cmd${n}`);
    list.push({ id: `cmd${n}`, name: c.name, kind: c.kind, argv: c.argv, timeoutSec: c.timeoutSec });
  }
  const clash = nameClash(list);
  if (clash !== null) return nameClashText(clash);
  if (list.length > MAX_TASK_COMMANDS) return `A repository can have at most ${MAX_TASK_COMMANDS} commands.`;
  return taskCommand.array().safeParse(list).success ? list : "The command list is not valid.";
}

// fix-setup-checks.md section 5.4, Approve: the approved command no longer equals old, or a new command now has a name of the list.
export function staleProposal(p: CommandProposal, commands: readonly TaskCommand[]): boolean {
  if (p.old === null) return commands.some((x) => x.name.trim() === p.name.trim());
  const s = commands.find((x) => x.id === p.id);
  return !s || !sameArgv(s.argv, p.old.argv) || s.timeoutSec !== p.old.timeoutSec;
}

// The next decision, or null when the proposal machine refuses the event.
export function decide(state: ProposalDecision, type: ProposalEvent["type"], same = false): ProposalDecision | null {
  const s = proposalMachine.resolveState({ value: state, context: { same } });
  return s.can({ type }) ? (transition(proposalMachine, s, { type })[0].value as ProposalDecision) : null;
}

export type ProposalInput = {
  changes: readonly Change[];
  // The approved commands of the repository now.
  commands: readonly TaskCommand[];
  // repo/ of the part, the cwd of the app-run commands, and the task folder that holds the part folders.
  repo: string;
  task: string;
  // The state of a path in repo/, with / separators.
  state: (path: string) => Promise<FileState>;
};

// fix-setup-checks.md section 5.4: the rules of a change that need no repository. They check the ID, the kind, and one change per
// command. They also check the schema, a change that changes nothing, and the env form. earlier: the changes of the run that passed
// before this one.
function ruleProblem(
  c: Pick<Change, "id" | "kind">,
  stored: TaskCommand | null,
  next: CommandProposal,
  earlier: readonly CommandProposal[],
): string | null {
  if (c.id !== null && !stored) return "no approved command has this ID.";
  if (stored && c.kind !== stored.kind) return `the kind ${c.kind} is not the approved kind ${stored.kind}.`;
  if (stored && earlier.some((p) => p.id === stored.id)) return "an earlier change of this run names the same command.";
  if (!taskCommand.safeParse({ ...next, id: next.id ?? NEW_ID }).success)
    return "the argument list, the name, or the time limit is not valid.";
  if (stored && sameArgv(stored.argv, next.argv) && stored.timeoutSec === next.timeoutSec)
    return "the argument list and the time limit equal the approved ones.";
  const env = envForm(next.argv);
  if (env?.split) return "env -S makes more arguments from one text, so the app could not show each variable and switch.";
  // fix-setup-checks.md Q1: the app sets no CI variable, as a normal clone has none.
  if (env?.sets.some((s) => /^CI=/i.test(s))) return "it sets the variable CI. The app sets no CI variable, as a normal clone has none.";
  return null;
}

// fix-setup-checks.md section 5.4: each change of a repair run, in order. A refused change goes to the notes with its reason. old holds
// the approved argv and time limit at this check.
export async function checkChanges(o: ProposalInput): Promise<{ proposals: CommandProposal[]; notes: string[] }> {
  const repo = realOf(o.repo);
  const task = realOf(o.task);
  const proposals: CommandProposal[] = [];
  const notes: string[] = [];
  const open = String(initialTransition(proposalMachine)[0].value) as ProposalDecision;
  for (const c of o.changes) {
    const stored = c.id === null ? null : (o.commands.find((x) => x.id === c.id) ?? null);
    const next: CommandProposal = {
      id: stored?.id ?? null,
      kind: stored?.kind ?? c.kind,
      name: stored?.name ?? c.name.trim(),
      argv: [...c.argv],
      timeoutSec: c.timeoutSec,
      why: c.why,
      old: stored ? { argv: stored.argv, timeoutSec: stored.timeoutSec } : null,
      decision: open,
    };
    const problem = await problemOf(c, stored, next);
    if (problem === null) proposals.push(next);
    else
      notes.push(
        `Claude proposed a change to ${c.id === null ? `a new setup command "${short(c.name)}"` : `command ${short(c.id)}`}. The app refused it: ${problem}`,
      );
  }
  return { proposals, notes };

  async function problemOf(c: Change, stored: TaskCommand | null, next: CommandProposal): Promise<string | null> {
    if (c.id === null && c.kind !== "setup") return "only a setup command can be new.";
    const rule = ruleProblem(c, stored, next, proposals);
    if (rule) return rule;
    // An item, and the value of a --name=value item, as a path from cwd: by its text, and by its real path.
    for (const a of next.argv) {
      const named = a.includes("=") ? [a, a.slice(a.indexOf("=") + 1)] : [a];
      for (const p of named.filter(Boolean)) {
        const abs = resolve(o.repo, p);
        const real = realOf(abs);
        if ((inside(o.task, abs) && !inside(o.repo, abs)) || (inside(task, real) && !inside(repo, real)))
          return `${short(a)} names a path in the task folder outside repo/.`;
      }
    }
    const argv0 = next.argv[0] as string;
    // program() takes argv[0] with a slash as a path from cwd, as runChecks does.
    const file = /[\\/]/.test(argv0) ? await programFile(argv0, resolve(o.repo, argv0)) : null;
    if (file) return file;
    const r = program(argv0, o.repo, checkEnv(null));
    if ("error" in r) return r.error;
    // A bare name goes through PATH, and an entry of PATH can name a folder in the task folder.
    const found = /[\\/]/.test(argv0) ? null : await programFile(argv0, r.path);
    if (found) return found;
    const list = changedList(o.commands, [...proposals, next]);
    return typeof list === "string" ? list : null;
  }

  // The program file of argv[0]: refused in the task folder outside repo/, and in repo/ when git does not track it or the part changed it.
  async function programFile(argv0: string, abs: string): Promise<string | null> {
    const real = realOf(abs);
    if ((inside(o.task, abs) && !inside(o.repo, abs)) || (inside(task, real) && !inside(repo, real)))
      return `${short(argv0)} names a path in the task folder outside repo/.`;
    const at = inside(o.repo, abs) ? relative(o.repo, abs) : inside(repo, real) ? relative(repo, real) : null;
    if (at === null) return null;
    const s = await o.state(at.replaceAll("\\", "/"));
    if (s === "untracked") return `${short(argv0)} is not a file that git tracks in the repository.`;
    if (s === "changed") return `${short(argv0)} is a file that this task added or changed.`;
    return null;
  }
}

export const NEEDS_TEST = "The task needs a test command.";

// find-commands.md sections 2.4 and 2.4a: the task list after the approved finder changes. A removal takes its command out first, and
// changedList applies the rest. A new command never takes the ID of a removed one. Thus the R8 merge reads no removal as a change.
// needsTest: a code part of the task needs a test command (loop.ts runPart). A string: the reason that the list is not valid.
export function foundList(
  commands: readonly TaskCommand[],
  changes: readonly CommandProposal[],
  taken: readonly string[],
  needsTest: boolean,
): TaskCommand[] | string {
  const gone = new Set(changes.flatMap((p) => (p.remove && p.id !== null ? [p.id] : [])));
  const list = changedList(
    commands.filter((x) => !gone.has(x.id)),
    changes.filter((p) => !p.remove),
    [...taken, ...gone],
  );
  if (typeof list === "string") return list;
  return gone.size > 0 && needsTest && !list.some((x) => x.kind === "test") ? NEEDS_TEST : list;
}

export type FoundInput = {
  changes: readonly FoundCommand[];
  // The command list of the task now.
  commands: readonly TaskCommand[];
  // The IDs of the defaults (task-commands.md R2).
  taken: readonly string[];
  needsTest: boolean;
};

// find-commands.md sections 2.4 and 2.4a: each change of a finder run, in order. A refused change goes to the notes with its reason.
// The run reads a snapshot of the target branch, so no path of a part is checked. A new command may have any kind.
export function checkFound(o: FoundInput): { proposals: CommandProposal[]; notes: string[] } {
  const proposals: CommandProposal[] = [];
  const notes: string[] = [];
  const open = String(initialTransition(proposalMachine)[0].value) as ProposalDecision;
  for (const c of o.changes) {
    const stored = c.id === null ? null : (o.commands.find((x) => x.id === c.id) ?? null);
    const next: CommandProposal =
      c.op === "remove" && stored
        ? { ...stored, why: c.why, old: { argv: stored.argv, timeoutSec: stored.timeoutSec }, decision: open, remove: true }
        : {
            id: stored?.id ?? null,
            kind: stored?.kind ?? c.kind,
            name: stored?.name ?? c.name.trim(),
            argv: [...c.argv],
            timeoutSec: c.timeoutSec ?? stored?.timeoutSec ?? defaultTimeoutSec(c.kind),
            why: c.why,
            old: stored ? { argv: stored.argv, timeoutSec: stored.timeoutSec } : null,
            decision: open,
          };
    const problem = problemOf(c, stored, next);
    if (problem === null) proposals.push(next);
    else {
      const what =
        c.op === "remove"
          ? `the removal of command ${short(c.id ?? "")}`
          : c.id === null
            ? `a new ${c.kind} command "${short(c.name)}"`
            : `a change to command ${short(c.id)}`;
      notes.push(`Claude proposed ${what}. The app refused it: ${problem}`);
    }
  }
  return { proposals, notes };

  function problemOf(c: FoundCommand, stored: TaskCommand | null, next: CommandProposal): string | null {
    if ((c.op === "add") !== (c.id === null)) return c.op === "add" ? "a new command has no ID." : `${c.op} needs the ID of a command.`;
    if (c.op === "remove") {
      if (!stored) return "no command of this task has this ID.";
      if (proposals.some((p) => p.id === stored.id)) return "an earlier change of this run names the same command.";
    } else {
      const rule = ruleProblem(c, stored, next, proposals);
      if (rule) return rule;
      // tasks.ts commandsOf: a command with the argv of a listed command is the same command.
      if (!stored && [...o.commands, ...proposals.filter((p) => !p.remove)].some((x) => sameArgv(x.argv, next.argv)))
        return "a command of the list has the same argument list.";
      const host = hostProgram(next.argv[0] as string);
      if (host !== null && "error" in host) return host.error;
    }
    const list = foundList(o.commands, [...proposals, next], o.taken, o.needsTest);
    return typeof list === "string" ? list : null;
  }
}

// find-commands.md section 2.5: the decision of each change for the given choices. null: the machine refuses a choice, such as an
// Approve of a stale change. commands: the task list now.
export function decideAll(
  proposals: readonly CommandProposal[],
  choices: readonly ("approve" | "discard")[],
  commands: readonly TaskCommand[],
): ProposalDecision[] | null {
  const next = proposals.map((p, n) => decide(p.decision, choices[n] === "approve" ? "APPROVE" : "DISCARD", !staleProposal(p, commands)));
  return next.some((x) => x === null) ? null : (next as ProposalDecision[]);
}

// fix-setup-checks.md section 6.3: each open change after DROP.
export const droppedAll = (proposals: readonly CommandProposal[]): CommandProposal[] =>
  proposals.map((p) => ({ ...p, decision: decide(p.decision, "DROP") ?? p.decision }));

// find-commands.md section 2.5: the open changes of a repair row, and of a finder row, which has no part.
const OPEN = `SELECT id, detail_json FROM task_step WHERE task = $task AND ($part IS NULL OR part = $part)
  AND ((kind = 'fix' AND item = 'repair') OR (kind = 'spec' AND item = 'commands'))
  AND EXISTS (SELECT 1 FROM json_each(detail_json, '$.proposals') WHERE json_extract(value, '$.decision') = 'open')`;

// fix-setup-checks.md section 6.3: Stop, Skip, Start this part again, and the end of the task drop each open change of the task, or
// of the part. part null: every part. find-commands.md section 2.5: a finder row has no part, so only a task Stop and the task end drop it.
export function dropProposals(db: Database, task: number, part: number | null) {
  for (const r of db.query(OPEN).all({ task, part }) as { id: number; detail_json: string }[]) {
    const d = stepDetail.parse(JSON.parse(r.detail_json));
    patchStep(db, r.id, { proposals: droppedAll(d.proposals), notes: [...d.notes, PROPOSALS_DROPPED] });
  }
}
