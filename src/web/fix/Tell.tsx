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
import type { RunWaitDto } from "../../shared/dto";
import { MAX_QUESTION } from "../../shared/review";
import { type DraftStore, moveDraft } from "../ask/data";
import { Inline } from "../review/Drafts";
import { useRunSlots } from "../review/data";
import { useSlots } from "../review/useSlots";
import { useWaitBox } from "../review/useWaitBox";
import { EndWait, useWaitLines } from "../review/Waits";
import { useFixes } from "./data";
import { cardKey, type FixTarget, kb, outputTail, type TellTurn, tellRuns } from "./model";

// null: the run started. RunWaitDto: the start waits. A text: the reason why it did not start.
export type TellSent = string | RunWaitDto | null;
export type TellActs = {
  pr: number;
  short: string;
  // The typed text and the pasted output of each field, by its key. They outlive the closed panel, a failed start, and the page.
  drafts: DraftStore;
  outputs: DraftStore;
  send: (targets: FixTarget[], text: string, output: string) => Promise<TellSent>;
  // "Send again", or with anyway "Change it anyway": the same text and the same pasted output.
  resend: (target: FixTarget, turn: TellTurn, anyway: boolean) => void;
};

function TellField(props: {
  id: string;
  k: string;
  from?: number;
  targets: FixTarget[];
  button: string;
  acts: TellActs;
  onClose: (sent?: boolean) => void;
}) {
  const { id, k, acts } = props;
  const ref = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useState(() => {
    const key = (store: string, x: string) => `rl:${store}:${acts.pr}:${x}`;
    const old = props.from === undefined ? null : cardKey({ kind: "finding", id: props.from });
    if (old && moveDraft(key("tell", old), key("tell", k))) moveDraft(key("tell-output", old), key("tell-output", k));
  });
  const [output, setOutput] = useState(() => acts.outputs.get(k));
  // The slots do not name the points of a fix, so only the record of the click finds the entry of this field.
  const queue = useRunSlots().data?.queue;
  const fixes = useFixes(acts.pr, true).data;
  const { waits } = useSlots(acts.pr, acts.short, { kind: "fix" });
  const waited = useRef(false);
  const box = useWaitBox(`rl:tell:${acts.pr}:${k}`, {
    wait: (sent) => (sent ? queue?.waiting.find((w) => w.kind === "fix" && w.pr === acts.pr && w.at === sent.at) : undefined),
    runs: (sent) => tellRuns(fixes, [...(sent?.targets ?? []), ...props.targets.map(cardKey)]),
    get: () => acts.drafts.get(k),
    set: (text) => acts.drafts.set(k, text),
    onRan: () => {
      acts.outputs.delete(k);
      setOutput("");
      // The run of the text on screen started. A field that opens after that start stays open and empty.
      if (waited.current) props.onClose(!document.getElementById(id)?.contains(document.activeElement));
    },
  });
  useLayoutEffect(() => {
    if (box.held) waited.current = true;
  });
  const lines = useWaitLines(acts.pr, acts.short);
  const line = box.held ? lines.find((l) => l.id === box.wait?.id) : undefined;
  const left = queue?.left.find((l) => l.kind === "fix" && l.id === box.sent?.id && l.text === box.text.trim());
  const reason = error ?? lines.find((l) => l.id === left?.id)?.short;
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const submit = async () => {
    if (sending || box.held) return;
    const text = box.text.trim();
    if (!text) {
      setError("Type what does not work first.");
      return ref.current?.focus();
    }
    setSending(true);
    const why = await acts.send(props.targets, text, acts.outputs.get(k));
    setSending(false);
    setError(typeof why === "string" ? why : null);
    if (why !== null) {
      if (typeof why !== "string") box.hold(why.waiting, text, props.targets.map(cardKey));
      return ref.current?.focus();
    }
    box.started(text);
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
    <Field id={id} data-invalid={!!reason || undefined} className="w-full max-w-[60ch] basis-full gap-1.5" onKeyDown={onKeyDown}>
      <FieldLabel htmlFor={`${id}-text`}>What does not work?</FieldLabel>
      <Textarea
        ref={ref}
        id={`${id}-text`}
        rows={2}
        value={box.text}
        readOnly={box.held}
        maxLength={MAX_QUESTION}
        aria-invalid={!!reason || undefined}
        aria-describedby={reason ? `${id}-error` : `${id}-foot`}
        spellCheck
        className="field-sizing-fixed min-h-[4.5em] resize-y bg-pane leading-normal"
        onChange={(e) => {
          if (error) setError(null);
          box.change(e.target.value);
        }}
      />
      {reason && (
        <FieldError id={`${id}-error`} className="text-xs">
          {reason}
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
          value={output}
          readOnly={box.held}
          spellCheck={false}
          className="mt-1 field-sizing-fixed resize-y bg-pane font-mono text-xs leading-normal"
          onChange={(e) => {
            setOutput(e.target.value);
            acts.outputs.set(k, outputTail(e.target.value));
          }}
        />
        <p className="m-0 mt-1 text-xs text-muted-foreground">Build or test output. The app sends its last 32 KB.</p>
      </details>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          disabled={sending || box.held}
          className="aria-disabled:cursor-default aria-disabled:opacity-50"
          focusableWhenDisabled
          aria-keyshortcuts="Control+Enter"
          title="Key: Ctrl+Enter"
          onClick={() => void submit()}
        >
          {sending && <LoaderCircle aria-hidden data-icon="inline-start" className="animate-spin motion-reduce:animate-none" />}
          {props.button}
        </Button>
        {line && <EndWait line={line} about={`${id}-foot`} onDone={() => ref.current?.focus()} />}
        <Button size="sm" variant="outline" title="Key: Esc" onClick={() => props.onClose()}>
          Close
        </Button>
        <span id={`${id}-foot`} className="ml-1 text-xs text-muted-foreground">
          {line?.short ?? waits ?? "Ctrl+Enter sends. Esc closes the field and keeps the text."}
        </span>
      </div>
    </Field>
  );
}

// The button and its field, for a wrapping flex row. k: the key of the kept text. from: the finding that a re-review copied to this one. label: the button that opens the field.
export function Tell(props: { id: string; k: string; from?: number; targets: FixTarget[]; label: string; button: string; acts: TellActs }) {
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
          from={props.from}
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
        </div>
      )}
    </section>
  );
}
