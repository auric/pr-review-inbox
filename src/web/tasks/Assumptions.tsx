// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The decisions of the runner (docs/plans/task-builder-v2.md sections 7.3 and 11.3, TB-5a): the details that the runner decided itself
// and went on with. Only the PR grant waits for the user then (spec.md section 6.38). Change sends Tell <runner> with another option or a note, so it works only where Tell
// <runner> works. A row that the removed Confirm answered stays "Confirmed".
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import type { TaskDto, TaskQuestionDto } from "../../shared/dto";
import { ASK_NOTE_MAX } from "../../shared/task";
import { postAsk } from "./data";
import { loadAnswer, saveAnswer } from "./drafts";

type Change = { option?: number; text?: string };

// The rows that show before "Show all".
const DECISIONS_FOLDED = 3;

const optionLine = (o: { label: string; detail: string }) => (o.detail ? `${o.label}. ${o.detail}` : o.label);

// The answer of a confirmed or changed row: the picked option and the note.
const answerLine = (a: TaskQuestionDto) => {
  const picked = a.answer?.choice == null || a.answer.choice === a.recommended ? null : a.options[a.answer.choice];
  return [picked && optionLine(picked), a.answer?.text].filter(Boolean).join(" ");
};

export function Assumptions({ t, runner }: { t: TaskDto; runner: string }) {
  const qc = useQueryClient();
  // A stored change opens its form again. Without a click, the form takes no focus.
  const kept = () => t.assumptions.findIndex((a) => a.state === "assumed" && loadAnswer(t.id, a.id));
  const [changing, setChanging] = useState<number | null>(() => t.assumptions[kept()]?.id ?? null);
  const [all, setAll] = useState(() => kept() >= DECISIONS_FOLDED);
  const act = useMutation({
    mutationFn: (v: { ask: number; input: Change }) => postAsk(qc, t, v.ask, { action: "change", ...v.input }),
    onSuccess: (_, v) => {
      saveAnswer(t.id, v.ask, null);
      setChanging(null);
    },
    onError: () => qc.invalidateQueries({ queryKey: ["task", t.id] }),
  });
  if (!t.assumptions.length) return null;
  const final = t.state === "done" || t.state === "failed";
  const locked = act.isPending || final;
  const changeable = t.state === "implementing" || t.state === "ready";
  const open = !final && t.assumptions.some((a) => a.state === "assumed");
  const held = t.parts.some((p) => p.grantHold);
  const folds = t.assumptions.length > DECISIONS_FOLDED;
  const shown = folds && !all ? t.assumptions.slice(0, DECISIONS_FOLDED) : t.assumptions;
  return (
    <section aria-labelledby="task-assumptions" className="grid gap-2">
      <div className="grid gap-0.5">
        <h3 id="task-assumptions" className="m-0 text-sm font-semibold">
          Decisions {runner} made
        </h3>
        <p className="m-0 text-xs text-muted-foreground">
          {runner} chose these to keep going. {held ? "The PR waits for your click." : "Nothing waits for you."}
          {open &&
            (changeable
              ? " Change one if you disagree."
              : ` You can change one while ${runner} builds the task or when the task is ready.`)}
        </p>
      </div>
      <ul className="m-0 grid list-none divide-y rounded-md border p-0">
        {shown.map((a) => {
          const took = a.recommended === null ? null : a.options[a.recommended];
          const others = a.options.filter((_, i) => i !== a.recommended);
          const answer = a.state === "assumed" ? "" : answerLine(a);
          return (
            <li key={a.id} className="grid gap-1.5 px-2.5 py-2">
              <div className="flex flex-wrap items-start gap-2">
                <div className="grid min-w-0 flex-1 gap-0.5 [overflow-wrap:anywhere]">
                  <span className="text-sm">{a.text}</span>
                  {took && (
                    <span className="text-sm">
                      {runner} took: {optionLine(took)}
                    </span>
                  )}
                  {a.why && <span className="text-sm text-ink-2">Why: {a.why}</span>}
                  {a.state === "assumed" &&
                    others.map((o) => (
                      <span key={o.label} className="text-xs text-muted-foreground">
                        Instead: {a.recommended === null ? o.detail : optionLine(o)}
                      </span>
                    ))}
                  {answer && <span className="text-xs">Your change: {answer}</span>}
                </div>
                {a.state === "assumed" ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={locked || !changeable}
                    aria-expanded={changing === a.id}
                    aria-label={`Change "${a.text}"`}
                    onClick={() => setChanging(changing === a.id ? null : a.id)}
                  >
                    Change
                  </Button>
                ) : (
                  <Badge variant="quiet">{a.state === "overridden" ? "Changed" : "Confirmed"}</Badge>
                )}
              </div>
              {changing === a.id && a.state === "assumed" && (
                <ChangeForm
                  task={t.id}
                  a={a}
                  runner={runner}
                  pending={act.isPending}
                  onSend={(c) => act.mutate({ ask: a.id, input: c })}
                  onCancel={() => {
                    saveAnswer(t.id, a.id, null);
                    setChanging(null);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      {folds && (
        <Button variant="link" size="xs" className="h-auto justify-self-start px-0" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all ${t.assumptions.length}`}
        </Button>
      )}
      {act.error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {act.error.message}
        </p>
      )}
    </section>
  );
}

// One option other than the one the runner took, or a note. A single other option starts picked.
function ChangeForm(props: {
  task: number;
  a: TaskQuestionDto;
  runner: string;
  pending: boolean;
  onSend: (c: Change) => void;
  onCancel: () => void;
}) {
  const { a, runner } = props;
  const others = a.options.flatMap((o, i) => (i === a.recommended ? [] : [{ ...o, i }]));
  const first = others.length === 1 ? (others[0]?.i ?? null) : null;
  const [{ choice: option, text }, setDraft] = useState(() => {
    const d = loadAnswer(props.task, a.id);
    return { choice: others.some((o) => o.i === d?.choice) ? (d?.choice ?? null) : first, text: d?.text ?? "" };
  });
  const [missing, setMissing] = useState(false);
  const write = (next: { choice: number | null; text: string }) => {
    saveAnswer(props.task, a.id, next.text || next.choice !== first ? next : null);
    setDraft(next);
    setMissing(false);
  };
  const send = () => {
    const note = text.trim();
    if (option === null && !note) return setMissing(true);
    props.onSend({ ...(option !== null && { option }), ...(note && { text: note }) });
  };
  return (
    <FieldSet className="gap-2 border-t pt-2" data-invalid={missing || undefined}>
      <FieldLegend className="text-sm font-semibold">Change: {a.text}</FieldLegend>
      {others.map((o) => (
        <label
          key={o.i}
          className="-mx-1.5 grid min-h-6 cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-[5px] px-1.5 py-1 hover:bg-hover"
        >
          <input
            type="radio"
            name={`ta-${a.id}`}
            checked={option === o.i}
            className="m-0 mt-[3px] size-4 accent-foreground"
            onChange={() => write({ choice: o.i, text })}
          />
          <span className="text-sm font-medium">{o.label}</span>
          {o.detail && <span className="col-start-2 text-xs text-muted-foreground">{o.detail}</span>}
        </label>
      ))}
      <div className="grid gap-1 text-sm">
        <label htmlFor={`ta-${a.id}-note`} className="text-ink-2">
          Add a note (optional)
        </label>
        <Textarea
          id={`ta-${a.id}-note`}
          rows={2}
          maxLength={ASK_NOTE_MAX}
          value={text}
          className="min-h-14"
          onChange={(e) => write({ choice: option, text: e.target.value })}
        />
      </div>
      {missing && (
        <p role="alert" className="m-0 text-sm text-destructive">
          Pick another option or write a note.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={props.pending} onClick={send}>
          Send to {runner}
        </Button>
        <Button variant="ghost" size="sm" disabled={props.pending} onClick={props.onCancel}>
          Cancel
        </Button>
        <span className="text-xs text-muted-foreground">
          {runner} gets your change as a Tell {runner} message.
        </span>
      </div>
    </FieldSet>
  );
}
