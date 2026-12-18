// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The commands editor of one task (docs/plans/review-v2/task-commands.md section 3.4). "Commands of this task" opens it with no row.
// "Change the time limit" (spec.md section 6.7) opens it with the focus on the time limit of the setup command or the check that
// reached it. Save stores the list of the task only, unless "Also save it for new tasks" is ticked (R8). The build does not start again
// by itself: Continue or "Run setup again" runs setup with the new limit, and "Run the checks again" runs the checks.
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import type { TaskDto } from "../../shared/dto";
import { limitText, type StepDetail, type TaskCommand } from "../../shared/task";
import { dialogKeys } from "../fix/CloneDialog";
import { CommandsEditor } from "./CommandsEditor";
import { type CommandDraft, draftsToCommands, toDraft } from "./commands";
import { saveOwnCommands } from "./data";

const FORM = "time-limit-form";
const PREFIX = "time-limit-cmd";

type Late = StepDetail["commands"][number];
type Task = Pick<TaskDto, "id" | "version" | "key" | "project" | "repo" | "commands">;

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
export function TimeLimitDialog(props: { task: Task; late: Late | null; check: boolean; onClose: () => void }) {
  const { task, late } = props;
  const [rowId] = useState(() => (late ? rowOf(task.commands, late, props.check) : undefined));
  const head = commandsDialogHead(task, late, props.check);
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent
        className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col sm:max-w-[640px]"
        initialFocus={() => (rowId ? document.getElementById(`${PREFIX}-${rowId}-timeout`) : null)}
        onKeyDown={dialogKeys(props.onClose)}
      >
        <DialogHeader>
          <DialogTitle>{head.title}</DialogTitle>
          <DialogDescription>{head.text}</DialogDescription>
        </DialogHeader>
        <CommandsForm task={task} missing={late !== null && !rowId} onClose={props.onClose} />
      </DialogContent>
    </Dialog>
  );
}

// task: the task at save time, so the save sends its newest version. missing: the late command is not in the list now.
export function CommandsForm({ task, missing, onClose }: { task: Task; missing: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<CommandDraft[]>(() => task.commands.map(toDraft));
  const [defaults, setDefaults] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useId();
  return (
    <>
      <form
        id={FORM}
        aria-label="Commands that the app runs"
        className="-mx-1 grid min-h-0 flex-1 gap-2 overflow-auto px-1"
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
        <fieldset disabled={busy} className="m-0 grid min-w-0 gap-2 border-0 p-0">
          <CommandsEditor idPrefix={PREFIX} drafts={drafts} newPrefix="cmd" onChange={(next) => setDrafts(next)} />
          <label htmlFor={box} className="flex min-h-6 cursor-pointer items-center gap-2 text-sm">
            <input
              id={box}
              type="checkbox"
              checked={defaults}
              className="m-0 size-4 accent-foreground"
              onChange={(e) => setDefaults(e.currentTarget.checked)}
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
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" form={FORM} disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}
