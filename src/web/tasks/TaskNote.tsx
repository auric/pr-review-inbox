// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The note of a task in "Task setup" of the Task view (066_task_note.sql). Every runner step of the task reads it at its start.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { taskNoteOver, taskNoteSize } from "../../shared/task";
import { noteEditHelp, noteFolds } from "./model";

// note: null shows only the add action. editable: false hides the actions (a closed task). onSave: PUT /api/tasks/:id/note; it rejects
// with the sentence of a 409.
export function TaskNote(props: { note: string | null; runner: string; editable: boolean; onSave: (note: string) => Promise<unknown> }) {
  const { note, runner } = props;
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // After Save or Cancel the focus goes back to the edit action, which mounts again.
  const [back, setBack] = useState(false);
  const close = () => {
    setText(null);
    setBack(true);
  };
  if (!note && !props.editable) return null;
  if (text !== null) {
    const over = taskNoteOver(text);
    const save = async () => {
      if (over || saving) return;
      setSaving(true);
      setError(null);
      try {
        await props.onSave(text.trim());
        close();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setSaving(false);
      }
    };
    return (
      <form
        data-task-note
        className="grid max-w-[72ch] gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field className="gap-1.5">
          <FieldLabel htmlFor="task-note-text" className="text-sm font-semibold">
            Note for {runner}
          </FieldLabel>
          <Textarea
            id="task-note-text"
            name="note"
            rows={3}
            autoFocus
            spellCheck
            value={text}
            aria-invalid={!!over || undefined}
            aria-describedby="task-note-help task-note-count"
            className="field-sizing-fixed resize-y bg-pane leading-normal"
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") close();
            }}
          />
          <FieldDescription id="task-note-help" className="text-xs">
            {noteEditHelp(runner)} An empty note removes it.
          </FieldDescription>
        </Field>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button type="submit" size="sm" variant="outline" disabled={!!over || saving}>
            Save the note
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={close}>
            Cancel
          </Button>
          <span id="task-note-count" className={cn("text-xs text-muted-foreground tabular-nums", over && "font-medium text-destructive")}>
            {text.trim() ? taskNoteSize(text) : ""}
          </span>
        </div>
        {over && (
          <p role="alert" className="m-0 text-sm text-destructive">
            {over}
          </p>
        )}
        {error && (
          <p role="alert" className="m-0 text-sm text-destructive">
            {error}
          </p>
        )}
      </form>
    );
  }
  const edit = props.editable && (
    <Button type="button" size="xs" variant="link" className="h-auto p-0 text-xs" autoFocus={back} onClick={() => setText(note ?? "")}>
      {note ? "Edit the note" : `Add a note for ${runner}`}
    </Button>
  );
  if (!note) return <div data-task-note>{edit}</div>;
  const label = <span className="text-ink-2">Note for {runner}: </span>;
  return (
    <div data-task-note className="grid max-w-[72ch] gap-0.5 text-sm">
      {noteFolds(note) ? (
        <details>
          <summary className="cursor-pointer">
            {label}
            <span className="[overflow-wrap:anywhere]">{note.split("\n")[0]?.slice(0, 80)}…</span>
          </summary>
          <p className="m-0 mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{note}</p>
        </details>
      ) : (
        <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {label}
          {note}
        </p>
      )}
      <div>{edit}</div>
    </div>
  );
}
