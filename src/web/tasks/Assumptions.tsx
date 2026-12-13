// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The runner's assumptions (docs/plans/task-builder-v2.md sections 7.3 and 11.3, TB-5a): the details that the runner decided itself
// and went on with. Confirm keeps a detail. Change sends Tell <runner> with another option or a note, so it works only where Tell
// <runner> works.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import type { TaskDto, TaskQuestionDto } from "../../shared/dto";
import { ASK_NOTE_MAX } from "../../shared/task";
import { postAsk } from "./data";

type Change = { option?: number; text?: string };
type Input = { action: "confirm" } | ({ action: "change" } & Change);

const optionLine = (o: { label: string; detail: string }) => (o.detail ? `${o.label}. ${o.detail}` : o.label);

// The answer of a confirmed or changed row: the picked option and the note.
const answerLine = (a: TaskQuestionDto) => {
  const picked = a.answer?.choice == null || a.answer.choice === a.recommended ? null : a.options[a.answer.choice];
  return [picked && optionLine(picked), a.answer?.text].filter(Boolean).join(" ");
};

export function Assumptions({ t, runner }: { t: TaskDto; runner: string }) {
  const qc = useQueryClient();
  const [changing, setChanging] = useState<number | null>(null);
  const act = useMutation({
    mutationFn: (v: { ask: number; input: Input }) => postAsk(qc, t, v.ask, v.input),
    onSuccess: () => setChanging(null),
    onError: () => qc.invalidateQueries({ queryKey: ["task", t.id] }),
  });
  if (!t.assumptions.length) return null;
  const open = t.assumptions.filter((a) => a.state === "assumed").length;
  const locked = act.isPending || t.state === "done" || t.state === "failed";
  const changeable = t.state === "implementing" || t.state === "ready";
  return (
    <section aria-labelledby="task-assumptions" className="grid gap-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 id="task-assumptions" className="m-0 text-sm font-semibold">
          {runner}'s assumptions
        </h3>
        <span className="text-xs text-muted-foreground">
          {open ? `${open} to check. ${runner} went on with each one.` : "You checked each one."}
        </span>
      </div>
      {open > 0 && !changeable && !locked && (
        <p className="m-0 text-xs text-muted-foreground">
          You can change an assumption while {runner} builds the task or when the task is ready.
        </p>
      )}
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {t.assumptions.map((a) => {
          const took = a.recommended === null ? null : a.options[a.recommended];
          const others = a.options.filter((_, i) => i !== a.recommended);
          const answer = a.state === "assumed" ? "" : answerLine(a);
          return (
            <li key={a.id} className="grid gap-1.5 rounded-md border px-2.5 py-2">
              <div className="flex flex-wrap items-start gap-2">
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-sm">{a.text}</span>
                  {a.why && <span className="text-xs text-muted-foreground">Why: {a.why}</span>}
                  {took && (
                    <span className="text-xs text-muted-foreground">
                      {runner} took: {optionLine(took)}
                    </span>
                  )}
                  {a.state === "assumed" &&
                    others.map((o) => (
                      <span key={o.label} className="text-xs text-muted-foreground">
                        {a.recommended === null ? `${o.label}: ${o.detail}` : `Other way: ${optionLine(o)}`}
                      </span>
                    ))}
                  {answer && <span className="text-xs">Your change: {answer}</span>}
                </div>
                <div className="flex items-center gap-1">
                  {a.state === "assumed" ? (
                    <>
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={locked}
                        aria-label={`Confirm "${a.text}"`}
                        onClick={() => act.mutate({ ask: a.id, input: { action: "confirm" } })}
                      >
                        Confirm
                      </Button>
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
                    </>
                  ) : (
                    <Badge variant="quiet">{a.state === "overridden" ? "Changed" : "Confirmed"}</Badge>
                  )}
                </div>
              </div>
              {changing === a.id && a.state === "assumed" && (
                <ChangeForm
                  a={a}
                  runner={runner}
                  pending={act.isPending}
                  onSend={(c) => act.mutate({ ask: a.id, input: { action: "change", ...c } })}
                  onCancel={() => setChanging(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {act.error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {act.error.message}
        </p>
      )}
    </section>
  );
}

// One option other than the one the runner took, or a note. A single other option starts picked.
function ChangeForm(props: { a: TaskQuestionDto; runner: string; pending: boolean; onSend: (c: Change) => void; onCancel: () => void }) {
  const { a, runner } = props;
  const others = a.options.flatMap((o, i) => (i === a.recommended ? [] : [{ ...o, i }]));
  const [option, setOption] = useState<number | null>(others.length === 1 ? (others[0]?.i ?? null) : null);
  const [text, setText] = useState("");
  const [missing, setMissing] = useState(false);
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
            onChange={() => {
              setOption(o.i);
              setMissing(false);
            }}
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
          onChange={(e) => {
            setText(e.target.value);
            setMissing(false);
          }}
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
