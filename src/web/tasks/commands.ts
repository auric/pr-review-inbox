// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The command line of an approved task command (docs/plans/review-v2/spec.md section 6.3, commands_json). A command stays an argv
// list: the line is only its text form. No shell parses it, so no backslash escape exists, and a Windows path keeps its backslashes.
// Spaces split the arguments. Double or single quotes keep spaces and the other quote. Quoted parts next to text join one argument.
import {
  byKind,
  COMMAND_KINDS,
  COMMAND_TIMEOUT_MAX_SEC,
  type CommandKind,
  defaultTimeoutSec,
  MAX_TASK_COMMAND_ARGS,
  nameClash,
  type TaskCommand,
} from "../../shared/task";
import { timeoutMinutes, timeoutSec } from "./allow";

export function splitArgv(line: string): { argv: string[] } | { error: string } {
  const argv: string[] = [];
  let cur: string | null = null;
  let quote: '"' | "'" | null = null;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur ??= "";
    } else if (/\s/.test(ch)) {
      if (cur !== null) argv.push(cur);
      cur = null;
    } else cur = (cur ?? "") + ch;
  }
  if (quote) return { error: `Close the ${quote === '"' ? "double" : "single"} quote.` };
  if (cur !== null) argv.push(cur);
  if (!argv.length) return { error: "Type the command." };
  if (argv.some((a) => a === "")) return { error: "An argument is empty. Remove the empty quotes." };
  if (argv.length > MAX_TASK_COMMAND_ARGS) return { error: `A command has at most ${MAX_TASK_COMMAND_ARGS} arguments.` };
  return { argv };
}

// The inverse of splitArgv: splitArgv(joinArgv(a)) gives a again.
export function joinArgv(argv: readonly string[]): string {
  return argv
    .map((a) => {
      if (a && !/[\s"']/.test(a)) return a;
      if (!a.includes('"')) return `"${a}"`;
      if (!a.includes("'")) return `'${a}'`;
      return a
        .split('"')
        .map((p) => `"${p}"`)
        .join(`'"'`);
    })
    .join(" ");
}

// One row of a command editor. line: the typed command line. minutes: the typed time limit (spec.md section 6.3). reason: why the
// plan proposes a longer time limit.
export type CommandDraft = { id: string; name: string; kind: CommandKind; line: string; minutes: string; reason?: string };

export const toDraft = (c: TaskCommand & { timeoutReason?: string }): CommandDraft => ({
  id: c.id,
  name: c.name,
  kind: c.kind,
  line: joinArgv(c.argv),
  minutes: timeoutMinutes(c.timeoutSec),
  ...(c.timeoutReason && { reason: c.timeoutReason }),
});

// The time limit of a new row, and of a row whose kind changes while it keeps the default of its old kind.
export const defaultMinutes = (kind: CommandKind) => timeoutMinutes(defaultTimeoutSec(kind));
export const commandTimeout = (minutes: string) => timeoutSec(minutes, COMMAND_TIMEOUT_MAX_SEC);
export const LIMIT_PROBLEM = `Enter a time limit from 1 second to ${COMMAND_TIMEOUT_MAX_SEC / 60} minutes.`;

// The problem of a row, or null. running: the rows that run, so a name that two of them share is a problem (check-order.md fix 3).
export function draftProblem(d: CommandDraft, running: readonly CommandDraft[] = []): string | null {
  if (!d.name.trim()) return "Give the command a name.";
  const r = splitArgv(d.line);
  if ("error" in r) return r.error;
  if (running.some((x) => x.id !== d.id && x.name.trim() === d.name.trim())) return "Another command has this name. Give it its own name.";
  return commandTimeout(d.minutes) === null ? LIMIT_PROBLEM : null;
}

// The field of the row that draftProblem names, as the end of its ID in CommandsEditor.tsx.
export const problemField = (d: CommandDraft, problem: string) =>
  problem === LIMIT_PROBLEM ? "timeout" : d.name.trim() && "error" in splitArgv(d.line) ? "line" : "name";

// The problem of a row of an editor. picked: the rows that run on the plan screen. Absent: every row runs. A row that does not run
// clashes with no name.
export function rowProblem(d: CommandDraft, drafts: readonly CommandDraft[], picked?: ReadonlySet<string>): string | null {
  if (picked && !picked.has(d.id)) return draftProblem(d);
  return draftProblem(d, picked ? drafts.filter((x) => picked.has(x.id)) : drafts);
}

// task-builder-v2.md section 6.1 and check-order.md item 5: a warning, not a problem, for an argument such as <dir>.
export function placeholderWarning(line: string): string | null {
  const r = splitArgv(line);
  return "argv" in r && r.argv.some((a) => /<[^<>]+>/.test(a))
    ? "The command holds a placeholder such as <dir>. Replace it with a real value."
    : null;
}

// The commands of the rows, or null while a row has a problem or two rows share a name.
export function draftsToCommands(drafts: readonly CommandDraft[]): TaskCommand[] | null {
  if (nameClash(drafts) !== null) return null;
  const out: TaskCommand[] = [];
  for (const d of drafts) {
    const r = splitArgv(d.line);
    const sec = commandTimeout(d.minutes);
    if ("error" in r || !d.name.trim() || sec === null) return null;
    out.push({ id: d.id, name: d.name.trim(), kind: d.kind, argv: r.argv, timeoutSec: sec });
  }
  return out;
}

// The rows with row i moved by d. The list order is the run order. Out of range: the same list.
export function moveDraft<T>(drafts: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  const row = drafts[i];
  if (row === undefined || j < 0 || j >= drafts.length) return drafts;
  const out = drafts.filter((_, k) => k !== i);
  out.splice(j, 0, row);
  return out;
}

// The first free ID with the prefix, such as cmd3 or new-u2. The server gives a "new-" command a stored ID at the plan approval.
export function freeId(drafts: readonly { id: string }[], prefix: string): string {
  let n = 1;
  while (drafts.some((d) => d.id === `${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

// The unsaved rows of the editor after the list of the task changed from base to now, such as after "Save the choices". A field that
// changed in the list wins, because the user approved that change. Every other edit stays. A new row whose ID the server took gets
// another ID.
export function rebaseDrafts(base: readonly TaskCommand[], now: readonly TaskCommand[], mine: readonly CommandDraft[]): CommandDraft[] {
  const old = new Map(base.map((c) => [c.id, toDraft(c)]));
  const list = now.map(toDraft);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (same(mine, base.map(toDraft))) return list;
  const next = new Map(list.map((d) => [d.id, d]));
  const out: CommandDraft[] = [];
  for (const d of mine) {
    const [b, n] = [old.get(d.id), next.get(d.id)];
    if (!b) out.push(n ? { ...d, id: freeId([...list, ...mine, ...out], "cmd") } : d);
    else if (n)
      out.push({
        ...d,
        ...(n.name !== b.name && { name: n.name }),
        ...(n.kind !== b.kind && { kind: n.kind }),
        ...(n.line !== b.line && { line: n.line }),
        ...(n.minutes !== b.minutes && { minutes: n.minutes }),
      });
  }
  return byKind([...out, ...list.filter((n) => !same(n, old.get(n.id)) && !(old.has(n.id) && mine.some((d) => d.id === n.id)))]);
}

export const KINDS = COMMAND_KINDS;
export const KIND_TEXT: Record<CommandKind, string> = { setup: "Setup", build: "Build", test: "Test", lint: "Lint" };

// find-commands.md section 2.7: the texts of "Find the commands" and of the plan screen.
export const findIdleText = (runner: string) =>
  `${runner} reads the repository files, such as the CI configuration, and proposes commands. You approve each one.`;
export const findRunningText = (runner: string) => `${runner} looks for the commands.`;
export const findLastText = (last: { state: "ok" | "failed" | "cancelled"; text: string }) =>
  last.state === "failed" ? `The search failed: ${last.text}` : last.text;
export const foundText = (runner: string, n: number) => `${runner} proposes ${n === 1 ? "a command change" : `${n} command changes`}.`;
export const removalText = (p: { name: string; argv: readonly string[] }) => `Remove “${p.name}”: ${joinArgv(p.argv)}`;
export const untickedText = (name: string) => `“${name}” does not run for this task. It stays in the list for new tasks.`;
// The notes of the plan screen rows: the commands that the runner did not use, and each saved row that is not ticked.
export function planNotes(
  drafts: readonly Pick<CommandDraft, "id" | "name">[],
  picked: ReadonlySet<string>,
  saved: ReadonlySet<string>,
  unused: ReadonlySet<string>,
  runner: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of drafts) {
    const lines = [
      ...(unused.has(d.id) ? [`${runner} did not use this command.`] : []),
      ...(saved.has(d.id) && !picked.has(d.id) ? [untickedText(d.name.trim() || d.id)] : []),
    ];
    if (lines.length) out.set(d.id, lines.join(" "));
  }
  return out;
}
