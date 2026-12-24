// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Tell …" (docs/plans/judge-feedback.md sections 4.1 and 4.5): the field for a message about a fix, on a fix card, on a row of the Judge
// panel, and above the rows for all fixes. Below it, the conversation of one point.
import { ChevronRight, LoaderCircle, MessageSquareText, RotateCcw, Wrench } from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { MAX_QUESTION } from "../../shared/review";
import type { DraftStore } from "../ask/data";
import { Inline } from "../review/Drafts";
import { type FixTarget, kb, outputTail, type TellTurn } from "./model";

export type TellActs = {
  short: string;
  // The typed text and the pasted output of each field, by its key. They outlive the closed panel, a failed start, and the page.
  drafts: DraftStore;
  outputs: DraftStore;
  // The pasted output of each follow-up that this page started, by run. The server sends only its size.
  sent: Map<number, string>;
  // Resolves to null when the run started, else to the reason.
  send: (targets: FixTarget[], text: string, output: string) => Promise<string | null>;
  // "Send again", or with anyway "Change it anyway": the same text.
  resend: (target: FixTarget, turn: TellTurn, anyway: boolean) => void;
};

function TellField(props: {
  id: string;
  k: string;
  targets: FixTarget[];
  button: string;
  acts: TellActs;
  onClose: (sent?: boolean) => void;
}) {
  const { id, k, acts } = props;
  const ref = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const submit = async () => {
    if (sending) return;
    const text = acts.drafts.get(k).trim();
    if (!text) {
      setError("Type what does not work first.");
      return ref.current?.focus();
    }
    setSending(true);
    const why = await acts.send(props.targets, text, acts.outputs.get(k));
    setSending(false);
    setError(why);
    if (why !== null) return ref.current?.focus();
    acts.drafts.delete(k);
    acts.outputs.delete(k);
    props.onClose(true);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submit();
    }
  };
  return (
    <Field id={id} data-invalid={!!error || undefined} className="w-full max-w-[60ch] basis-full gap-1.5" onKeyDown={onKeyDown}>
      <FieldLabel htmlFor={`${id}-text`}>What does not work?</FieldLabel>
      <Textarea
        ref={ref}
        id={`${id}-text`}
        rows={2}
        defaultValue={acts.drafts.get(k)}
        maxLength={MAX_QUESTION}
        aria-invalid={!!error || undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        spellCheck
        className="field-sizing-fixed min-h-[4.5em] resize-y bg-pane leading-normal"
        onChange={(e) => {
          if (error) setError(null);
          acts.drafts.set(k, e.target.value);
        }}
      />
      {error && (
        <FieldError id={`${id}-error`} className="text-xs">
          {error}
        </FieldError>
      )}
      <details open={!!acts.outputs.get(k) || undefined} className="group text-sm">
        <summary className="flex w-fit cursor-pointer items-center gap-1 rounded text-ink-2">
          <ChevronRight aria-hidden className="size-[15px] transition-transform group-open:rotate-90 motion-reduce:transition-none" />
          Paste output
        </summary>
        <Textarea
          aria-label="Build or test output"
          rows={4}
          defaultValue={acts.outputs.get(k)}
          spellCheck={false}
          className="mt-1 field-sizing-fixed resize-y bg-pane font-mono text-xs leading-normal"
          onChange={(e) => acts.outputs.set(k, outputTail(e.target.value))}
        />
        <p className="m-0 mt-1 text-xs text-muted-foreground">Build or test output. The app sends its last 32 KB.</p>
      </details>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          disabled={sending}
          focusableWhenDisabled
          aria-keyshortcuts="Control+Enter"
          title="Key: Ctrl+Enter"
          onClick={() => void submit()}
        >
          {sending && <LoaderCircle aria-hidden data-icon="inline-start" className="animate-spin motion-reduce:animate-none" />}
          {props.button}
        </Button>
        <Button size="sm" variant="outline" title="Key: Esc" onClick={() => props.onClose()}>
          Close
        </Button>
        <span className="ml-1 text-xs text-muted-foreground">Ctrl+Enter sends. Esc closes the field and keeps the text.</span>
      </div>
    </Field>
  );
}

// The button and its field, for a wrapping flex row. k: the key of the kept text. label: the button that opens the field.
export function Tell(props: { id: string; k: string; targets: FixTarget[]; label: string; button: string; acts: TellActs }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={opener}
        size="sm"
        variant="outline"
        aria-expanded={open}
        aria-controls={open ? props.id : undefined}
        onClick={() => setOpen((on) => !on)}
      >
        <MessageSquareText aria-hidden data-icon="inline-start" />
        {props.label}
      </Button>
      {open && (
        <TellField
          id={props.id}
          k={props.k}
          targets={props.targets}
          button={props.button}
          acts={props.acts}
          onClose={(sent) => {
            setOpen(false);
            // A start moves the focus to the state of the run.
            if (!sent) opener.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

// turns: oldest first. can: a new follow-up can start for the point now. The buttons belong to the newest turn of the point.
export function Conversation(props: { turns: TellTurn[]; target: FixTarget; can: boolean; acts: TellActs; className?: string }) {
  const { turns, acts, target } = props;
  const last = turns.at(-1);
  if (!last) return null;
  const { short } = acts;
  const anyway = last.kind === "kept" && !last.anyway;
  const again = last.kind === "lost";
  return (
    <section aria-label="Conversation" data-conversation className={cn("grid gap-1.5 text-sm", props.className)}>
      {turns.map((t) => (
        <div key={t.run} data-turn={t.kind} className="grid gap-0.5 [overflow-wrap:anywhere]">
          <p className="m-0 whitespace-pre-wrap">
            <b className="font-semibold">You:</b> {t.text}
            {t.output > 0 && <span className="text-muted-foreground"> · {`pasted output ${kb(t.output)}`}</span>}
          </p>
          <p className="m-0 text-ink-2">
            {t.kind === "running" || t.kind === "lost" ? t.said : t.kind === "kept" ? `${short} ${t.said}: ` : `${short}: ${t.said}. `}
            {t.answer && <Inline text={t.answer} />}
          </p>
        </div>
      ))}
      {props.can && (anyway || again) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Button size="sm" variant="outline" onClick={() => acts.resend(target, last, anyway || last.anyway)}>
            {anyway ? <Wrench aria-hidden data-icon="inline-start" /> : <RotateCcw aria-hidden data-icon="inline-start" />}
            {anyway ? "Change it anyway" : "Send again"}
          </Button>
          {last.output > 0 && !acts.sent.has(last.run) && (
            <span className="text-xs text-muted-foreground">This sends your text without the pasted output.</span>
          )}
        </div>
      )}
    </section>
  );
}
