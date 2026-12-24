// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Tell box of the Task view (docs/plans/review-v2/spec.md section 6.18.1): free text that starts one change step. The app
// never acts on the text by itself: a git update request shows a note with the "Update from <base>" button (model.ts gitNote). The box
// has secondary buttons only, so the state keeps its one primary action (AC-UX1).
import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { MAX_INSTRUCTION } from "../../shared/task";
import { loadTaskDraft, saveTaskDraft } from "./drafts";
import type { GitNote, TellBox } from "./model";

const count = (n: number) => n.toLocaleString("en-US");

// box: the state of the box (model.ts tellBox). busy: the checks or another run work, so the box keeps its text and cannot send. pending:
// a task action of the page waits for the server. restore: the text of a stopped send, which comes back once when the box is empty.
// onSend: POST /api/tasks/:id/instructions; it rejects with the sentence of a 409. gitNote: the note for the text (model.ts gitNote).
// onUpdate: POST /api/tasks/:id/parts/:part/update; it rejects with the sentence of a 409.
export function TellClaude(props: {
  // The draft slot of the box (drafts.ts): one per task and part.
  draft: { task: number; part: number };
  runner: string;
  box: Exclude<TellBox, "none">;
  pending: boolean;
  restore: { id: number; text: string } | null;
  onSend: (text: string) => Promise<unknown>;
  gitNote?: (text: string) => GitNote | null;
  onUpdate?: () => Promise<unknown>;
}) {
  const { runner } = props;
  // part-session.md section 2.9: a send during a session run of the part goes to it now (live) or waits for its end (queued).
  const hint = {
    open: `${runner} gets your message in a run of this part. The app then runs the checks and its own review. Your text never starts a push or another git action.`,
    live: `${runner} reads this now.`,
    queued: `${runner} reads this when the current run ends.`,
    busy: `${runner} or the checks are working. You can send when this run ends.`,
  }[props.box];
  const slot = `tell:${props.draft.part}`;
  const [text, setText] = useState(() => loadTaskDraft(props.draft.task, slot) || (props.restore?.text ?? ""));
  const write = (next: string) => {
    setText(next);
    saveTaskDraft(props.draft.task, slot, next);
  };
  const [restored, setRestored] = useState(props.restore?.id ?? null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restore = props.restore;
  if ((restore?.id ?? null) !== restored) {
    setRestored(restore?.id ?? null);
    if (restore && !text.trim()) setText(restore.text);
  }
  const size = text.trim().length;
  const over = size > MAX_INSTRUCTION;
  const busy = props.box === "busy" || props.pending || sending;
  const canSend = !busy && size > 0 && !over;
  const note = props.gitNote?.(text) ?? null;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      await props.onSend(text.trim());
      write("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const update = async () => {
    setSending(true);
    setError(null);
    try {
      await props.onUpdate?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      data-tell
      aria-labelledby="tell-label"
      className="grid max-w-[72ch] gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Field className="gap-1.5">
        <FieldLabel id="tell-label" htmlFor="tell-text" className="text-sm font-semibold">
          Tell {runner}
        </FieldLabel>
        <Textarea
          id="tell-text"
          name="instructions"
          rows={3}
          autoComplete="off"
          spellCheck
          value={text}
          aria-invalid={over || undefined}
          aria-describedby={note ? "tell-hint tell-git tell-count" : "tell-hint tell-count"}
          placeholder={`What should ${runner} change? For example: rename the flag to useNewParser.`}
          className="field-sizing-fixed resize-y bg-pane leading-normal"
          onChange={(e) => {
            write(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <FieldDescription id="tell-hint" className="text-xs">
          {hint}
        </FieldDescription>
      </Field>
      {note && (
        <div id="tell-git" role="status" data-git-note className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
          <p className="m-0">
            {note.kind === "offer"
              ? `${runner} does not run git. Use Update from ${note.base} to bring ${note.base} into this branch. ${runner} resolves the conflicts.`
              : note.kind === "current"
                ? `${note.branch} already has the newest ${note.base}.`
                : note.text}
          </p>
          {note.kind === "offer" && (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void update()}>
              Update from {note.base}
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button type="submit" size="sm" variant="outline" disabled={!canSend} aria-keyshortcuts="Control+Enter" title="Key: Ctrl+Enter">
          {sending && <LoaderCircle aria-hidden data-icon="inline-start" className="motion-safe:animate-spin" />}
          {note?.kind === "offer" ? `Send to ${runner} anyway` : `Send to ${runner}`}
        </Button>
        <span id="tell-count" className={cn("text-xs text-muted-foreground tabular-nums", over && "font-medium text-destructive")}>
          {size > 0 ? `${count(size)} of ${count(MAX_INSTRUCTION)} characters` : ""}
        </span>
      </div>
      {error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
