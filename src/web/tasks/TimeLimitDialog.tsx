// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The commands editor of one task (docs/plans/review-v2/task-commands.md section 3.4). "Commands of this task" opens it with no row.
// "Change the time limit" (spec.md section 6.7) opens it with the focus on the time limit of the setup command or the check that
// reached it. Save stores the list of the task only, unless "Also save it for new tasks" is ticked (R8). The build does not start again
// by itself: Continue or "Run setup again" runs setup with the new limit, and "Run the checks again" runs the checks.
// find-commands.md section 2.7: "Commands of this task" also has "Find the commands". Its open changes stand above the editor. FindLine
// shows the search in the Task view while the dialog is closed.
import { useQueryClient } from "@tanstack/react-query";
import { CircleStop, LoaderCircle, ScrollText } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import type { TaskCommandAskDto, TaskDto } from "../../shared/dto";
import { limitText, type StepDetail, type TaskCommand } from "../../shared/task";
import { dialogKeys } from "../fix/CloneDialog";
import { CommandProposalForm } from "./CommandProposal";
import { CommandsEditor } from "./CommandsEditor";
import {
  type CommandDraft,
  draftsToCommands,
  findIdleText,
  findLastText,
  findRunningText,
  foundText,
  rebaseDrafts,
  toDraft,
} from "./commands";
import { saveOwnCommands, useFindCommands } from "./data";

const FORM = "time-limit-form";
const FIND_FORM = "found-commands";
const PREFIX = "time-limit-cmd";
// The search panel, or the open changes in its place.
const FIND_TOP = "find-commands-top";

type Late = StepDetail["commands"][number];
type Task = Pick<TaskDto, "id" | "version" | "key" | "project" | "repo" | "commands">;
type FindTask = Task & Pick<TaskDto, "commandFind">;

// The unsaved rows of "Commands of this task" per task. base: the list of the task that the rows started from. Every close keeps them.
// Only Cancel and Save drop them.
type Edit = { base: TaskCommand[]; drafts: CommandDraft[]; defaults: boolean };
const edits = new Map<number, Edit>();
// The tasks whose search ran while the dialog was closed. FindLine shows how it ended until the dialog opens.
const unseen = new Set<number>();

// The stored row with the ID of the command, else a row of the same family with its argv, so a renamed row still matches.
const rowOf = (commands: readonly TaskCommand[], late: Late, check: boolean) =>
  (
    commands.find((c) => late.id !== null && c.id === late.id) ??
    commands.find((c) => (c.kind !== "setup") === check && JSON.stringify(c.argv) === JSON.stringify(late.argv))
  )?.id;

// The title and the text of the dialog. late null: "Commands of this task".
export function commandsDialogHead(t: Pick<Task, "key" | "project" | "repo">, late: Late | null, check: boolean) {
  if (!late)
    return {
      title: "Commands of this task",
      text: `The app runs these commands for ${t.key} only. New tasks of ${t.project}/${t.repo} start from Settings, Repository commands and rules.`,
    };
  const limit = limitText(late.timeoutSec ?? 0);
  return {
    title: "Change the time limit",
    text: check
      ? `The check “${late.name}” reached its time limit of ${limit}. Give it more time, then click “Run the checks again”.`
      : `The setup command “${late.name}” reached its time limit of ${limit}. Give it more time, then click Continue or “Run setup again”.`,
  };
}

// late: the command that reached its time limit, null for "Commands of this task". check: late is a check, not a setup command. The
// caller mounts the dialog only while it is open. The first focus goes to the time limit of the late row.
// runner: the name of the runner. onRunLog: the run log of the running search. finalFocus: the focus after the close, when the button of
// FindLine opened the dialog. That button leaves.
export function TimeLimitDialog(props: {
  task: FindTask;
  late: Late | null;
  check: boolean;
  runner: string;
  onRunLog: (run: number) => void;
  onClose: () => void;
  finalFocus?: () => HTMLElement | null;
}) {
  const { task, late } = props;
  const ask = late ? null : task.commandFind.ask;
  const [rowId] = useState(() => (late ? rowOf(task.commands, late, props.check) : undefined));
  const head = commandsDialogHead(task, late, props.check);
  const { run } = task.commandFind;
  useEffect(() => {
    if (!late && run === null) unseen.delete(task.id);
  }, [late, run, task.id]);
  // A new state of the search replaces its buttons, so the focus moves to the new content. A field of the editor keeps the focus and
  // stays in view.
  const at = `${run !== null}:${ask?.step ?? ""}`;
  const last = useRef(at);
  useEffect(() => {
    if (last.current === at) return;
    last.current = at;
    const a = document.activeElement;
    if (a && document.getElementById(FORM)?.contains(a)) return a.scrollIntoView({ block: "nearest" });
    if (!a || a === document.body || a.matches('[data-slot="dialog-content"]')) document.getElementById(FIND_TOP)?.focus();
  }, [at]);
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent
        className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col sm:max-w-[640px]"
        initialFocus={() => (rowId || ask ? document.getElementById(rowId ? `${PREFIX}-${rowId}-timeout` : FIND_TOP) : null)}
        finalFocus={props.finalFocus}
        onKeyDown={dialogKeys(props.onClose)}
      >
        <DialogHeader>
          <DialogTitle>{head.title}</DialogTitle>
          <DialogDescription>{head.text}</DialogDescription>
        </DialogHeader>
        {!late && !ask && <FindPanel task={task} runner={props.runner} onRunLog={props.onRunLog} />}
        <CommandsForm task={task} missing={late !== null && !rowId} keep={!late} onClose={props.onClose}>
          {ask && <FoundForm task={task} ask={ask} runner={props.runner} />}
        </CommandsForm>
      </DialogContent>
    </Dialog>
  );
}

// task: the task at save time, so the save sends its newest version. missing: the late command is not in the list now. keep: a close
// keeps the unsaved rows. children: the open changes of the search, in the same scroll region.
export function CommandsForm(props: { task: Task; missing: boolean; keep?: boolean; onClose: () => void; children?: ReactNode }) {
  const { task, missing, keep, onClose } = props;
  const qc = useQueryClient();
  const [stored] = useState(() => (keep ? edits.get(task.id) : undefined));
  const [edit, setEdit] = useState<Edit>(() => stored ?? { base: task.commands, drafts: task.commands.map(toDraft), defaults: false });
  // The list of the task can change while the dialog is open, such as after "Save the choices".
  const drafts = rebaseDrafts(edit.base, task.commands, edit.drafts);
  const { defaults } = edit;
  const change = (c: Partial<Edit>) => {
    const next = { base: task.commands, drafts, defaults, ...c };
    if (keep) edits.set(task.id, next);
    setEdit(next);
  };
  const unsaved = JSON.stringify(drafts) !== JSON.stringify(task.commands.map(toDraft));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useId();
  const form = (
    <form
      id={FORM}
      aria-label="Commands that the app runs"
      className="grid gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const commands = draftsToCommands(drafts);
        if (!commands) {
          e.currentTarget.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
          return setProblem("Fix the marked command first.");
        }
        setBusy(true);
        setProblem(null);
        try {
          const note = await saveOwnCommands(qc, task, commands, defaults);
          if (note) toast.add({ title: "Saved for this task.", description: note });
          edits.delete(task.id);
          onClose();
        } catch (err) {
          setProblem((err as Error).message);
          qc.invalidateQueries({ queryKey: ["task", task.id] });
        } finally {
          setBusy(false);
        }
      }}
    >
      {missing && <p className="m-0 text-sm text-ink-2">The command is not in the list now.</p>}
      {stored && unsaved && (
        <p data-unsaved className="m-0 text-sm font-medium text-warn">
          Your changes to this list are not saved yet. Cancel discards them.
        </p>
      )}
      <fieldset disabled={busy} className="m-0 grid min-w-0 gap-2 border-0 p-0">
        <CommandsEditor idPrefix={PREFIX} drafts={drafts} newPrefix="cmd" onChange={(drafts) => change({ drafts })} />
        <label htmlFor={box} className="flex min-h-6 cursor-pointer items-center gap-2 text-sm">
          <input
            id={box}
            type="checkbox"
            checked={defaults}
            className="m-0 size-4 accent-foreground"
            onChange={(e) => change({ defaults: e.currentTarget.checked })}
          />
          Also save it for new tasks of {task.project}/{task.repo}
        </label>
      </fieldset>
      {problem && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
  return (
    <>
      <div className="-mx-1 grid min-h-0 flex-1 content-start gap-4 overflow-auto px-1">
        {props.children}
        {form}
      </div>
      <DialogFooter>
        <Button
          variant="outline"
          onClick={() => {
            if (keep) edits.delete(task.id);
            onClose();
          }}
        >
          Cancel
        </Button>
        <Button type="submit" form={FORM} disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}

// find-commands.md section 2.7: the idle and the running state of "Find the commands", with the line of the last search.
export function FindPanel(props: { task: FindTask; runner: string; onRunLog: (run: number) => void }) {
  const { find, stop } = useFindCommands(props.task);
  const { run, last } = props.task.commandFind;
  const error = find.error ?? stop.error;
  return (
    <section
      id={FIND_TOP}
      tabIndex={-1}
      data-find-commands
      aria-label="Find the commands"
      className="grid gap-2 rounded-md border bg-card px-3 py-2.5 text-sm outline-none"
    >
      <p className="m-0" aria-live="polite">
        {run !== null ? findRunningText(props.runner) : findIdleText(props.runner)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {run !== null ? (
          <>
            <LoaderCircle aria-hidden className="size-4 text-ink-2 motion-safe:animate-spin" />
            <Button type="button" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate(run)}>
              Stop
            </Button>
            <Button type="button" variant="ghost" onClick={() => props.onRunLog(run)}>
              <ScrollText aria-hidden data-icon="inline-start" />
              Run log
            </Button>
          </>
        ) : (
          <Button type="button" variant="outline" disabled={find.isPending} onClick={() => find.mutate()}>
            Find the commands
          </Button>
        )}
      </div>
      {run === null && last && (
        <p data-find-last className="m-0 text-ink-2 [overflow-wrap:anywhere]">
          {findLastText(last)}
        </p>
      )}
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error.message}
        </p>
      )}
    </section>
  );
}

// The search in the Task view while the dialog is closed: the run with Run log and Stop, the open changes, or the end of a search that
// nobody saw. onStop: the button leaves, so the focus has to move.
export function FindLine(props: {
  task: FindTask;
  runner: string;
  onRunLog: (run: number) => void;
  onShow: () => void;
  onStop: () => void;
}) {
  const { id, commandFind } = props.task;
  const { run, ask, last } = commandFind;
  const { stop } = useFindCommands(props.task);
  useEffect(() => {
    if (run !== null) unseen.add(id);
  }, [run, id]);
  const text =
    run !== null
      ? findRunningText(props.runner)
      : ask
        ? foundText(props.runner, ask.proposals.length)
        : last && unseen.has(id)
          ? findLastText(last)
          : null;
  if (text === null) return null;
  const n = ask?.proposals.length ?? 0;
  return (
    <div data-find-line className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2">
      {run !== null && <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />}
      <p role="status" className="m-0 min-w-0 [overflow-wrap:anywhere]">
        {text}
      </p>
      {run !== null && (
        <>
          <Button variant="outline" size="xs" onClick={() => props.onRunLog(run)}>
            <ScrollText aria-hidden data-icon="inline-start" />
            Run log
          </Button>
          <Button
            variant="outline"
            size="xs"
            disabled={stop.isPending}
            onClick={() => {
              stop.mutate(run);
              props.onStop();
            }}
          >
            <CircleStop aria-hidden data-icon="inline-start" />
            Stop
          </Button>
        </>
      )}
      <Button variant="outline" size="xs" onClick={props.onShow}>
        {n === 0 ? "Show the commands" : n === 1 ? "Show the change" : "Show the changes"}
      </Button>
      {stop.error && (
        <p role="alert" className="m-0 text-destructive">
          {stop.error.message}
        </p>
      )}
    </div>
  );
}

// find-commands.md section 2.7: the open changes of the newest search. "Save the choices" sends one choice for each change. It does not
// save the rows of the editor.
function FoundForm(props: { task: Task; ask: TaskCommandAskDto; runner: string }) {
  const { task, ask } = props;
  const { decide } = useFindCommands(task);
  const [hold, setHold] = useState<string | null>(null);
  return (
    <section id={FIND_TOP} tabIndex={-1} aria-label="Found commands" className="grid gap-2 outline-none">
      <CommandProposalForm
        key={ask.step}
        formId={FIND_FORM}
        submitLabel="Save the choices"
        ask={ask}
        runner={props.runner}
        repo={`${task.project}/${task.repo}`}
        onHold={setHold}
        onSend={(decisions, defaults) =>
          decide.mutate(
            { step: ask.step, decisions, defaults },
            { onSuccess: (note) => note && toast.add({ title: "Saved for this task.", description: note }) },
          )
        }
      />
      {decide.error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {decide.error.message}
        </p>
      )}
      <Button
        type="submit"
        form={FIND_FORM}
        variant="outline"
        className="justify-self-end"
        disabled={hold !== null || decide.isPending}
        aria-describedby={hold !== null ? `${FIND_FORM}-hold` : undefined}
      >
        {decide.isPending ? "Saving…" : "Save the choices"}
      </Button>
    </section>
  );
}
