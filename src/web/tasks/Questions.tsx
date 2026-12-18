// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Questions form (docs/plans/review-v2/spec.md sections 6.12 and 7.1, AC-UX5): each question with "Why it matters", radio
// buttons with the recommended option preselected and labeled, an optional note, "Send answers", and "Use the recommended answers"
// after the user changes a choice.
// The answered questions of earlier rounds show below as a read-only list. A push-back form can ask for a second opinion
// (pushback.md section 6.23.12). The advice shows under each push-back and never picks an option.
import { Check, Copy, Download, LoaderCircle, ScrollText, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { MAX_TASK_ANSWER, type TaskAdviceDto, type TaskAnswersInput, type TaskQuestionDto } from "../../shared/dto";
import { copyText, useCopied } from "../lib/clipboard";
import { loadAnswer, saveAnswer } from "./drafts";
import { questionsMarkdown, recommendedOf } from "./model";

type Pick = { choice: number | null; text: string };

// The recommended options, then the stored drafts of this task (drafts.ts). A stored option that the question lacks drops out.
const start = (task: number, qs: TaskQuestionDto[]): Record<number, Pick> =>
  Object.fromEntries(
    qs.map((q) => {
      const d = loadAnswer(task, q.id);
      const choice = d && (d.choice === null || d.choice < q.options.length) ? d.choice : recommendedOf(q);
      return [q.id, { choice, text: d?.text ?? "" }];
    }),
  );

// The answers of the form: a choice question sends its option and its note, a text question its text. A choice without an option
// and without a note gets an error line. A push-back question needs its option, also with a note.
export function answersOf(qs: TaskQuestionDto[], picks: Record<number, Pick>): TaskAnswersInput["answers"] | { missing: number } {
  const out: TaskAnswersInput["answers"] = [];
  for (const q of qs) {
    const p = picks[q.id] ?? { choice: null, text: "" };
    const text = p.text.trim();
    if (q.kind === "choice" && p.choice === null && (!text || q.point !== null)) return { missing: q.id };
    out.push({ question: q.id, ...(q.kind === "choice" && p.choice !== null && { choice: p.choice }), ...(text && { text }) });
  }
  return out;
}

// A choice that differs from its recommended option. "Use the recommended answers" shows only then, because the form starts on them.
export const changedPicks = (qs: TaskQuestionDto[], picks: Record<number, Pick>) =>
  qs.some((q) => q.kind === "choice" && recommendedOf(q) !== null && (picks[q.id]?.choice ?? null) !== recommendedOf(q));

// The second opinion of the push-back form. partOf: the part of a push-back question. runs: TaskDto.advice. error: a refused start or stop.
export type AdviceProps = {
  partOf: (q: TaskQuestionDto) => number | null;
  runs: TaskAdviceDto[];
  pending: boolean;
  error: string | null;
  onStart: (part: number) => void;
  onStop: (run: number) => void;
  onRunLog: (run: number) => void;
};

export const ADVICE_LABEL = { accept: "Accept the push-back", fix: "Fix it anyway" } as const;

export function QuestionsForm(props: {
  task: { id: number; key: string; title: string };
  // The interview summary that the screen shows above the form. The Markdown export includes it.
  summary?: string | null;
  questions: TaskQuestionDto[];
  // spec.md section 6.25.6: the part of each loop question in a task with sub-tasks.
  label?: (q: TaskQuestionDto) => string | null;
  busy: boolean;
  // done: the server took the answers. The stored drafts then go.
  onSend: (answers: TaskAnswersInput["answers"], done: () => void) => void;
  onRecommended: (done: () => void) => void;
  advice?: AdviceProps;
}) {
  const { questions } = props;
  const task = props.task.id;
  const noRecommended = questions.some((q) => q.point !== null);
  const [picks, setPicks] = useState(() => start(task, questions));
  const [missing, setMissing] = useState<number | null>(null);
  const set = (id: number, p: Partial<Pick>) => {
    const next = { ...(picks[id] ?? { choice: null, text: "" }), ...p };
    const q = questions.find((x) => x.id === id);
    saveAnswer(task, id, next.text || (q && next.choice !== recommendedOf(q)) ? next : null);
    setPicks((all) => ({ ...all, [id]: next }));
  };
  const clear = () => {
    for (const q of questions) saveAnswer(task, q.id, null);
  };
  const send = () => {
    const a = answersOf(questions, picks);
    if ("missing" in a) {
      setMissing(a.missing);
      document.getElementById(`tq-${a.missing}-0`)?.focus();
      return;
    }
    setMissing(null);
    props.onSend(a, clear);
  };
  return (
    <form
      id="task-questions"
      aria-label="Questions"
      className="grid max-w-[72ch] gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <ExportBar
        markdown={() => questionsMarkdown(props.task, questions, { summary: props.summary, label: props.label })}
        file={`${props.task.key}-questions.md`}
      />
      {questions.map((q, i) => {
        const p = picks[q.id] ?? { choice: null, text: "" };
        const why = `tq-${q.id}-why`;
        const part = props.label?.(q);
        return (
          <FieldSet key={q.id} className="gap-2" data-invalid={missing === q.id || undefined}>
            <FieldLegend className="text-sm font-semibold">
              {questions.length > 1 && <span className="mr-1 text-muted-foreground">{i + 1}.</span>}
              {part ? (
                <Badge variant="soft" className="mr-1.5 align-middle">
                  {part}
                </Badge>
              ) : null}
              {q.text}
            </FieldLegend>
            {q.point ? (
              <PointLines id={why} point={q.point} advice={q.advice} />
            ) : (
              <FieldDescription id={why} className="m-0 text-sm">
                Why it matters: {q.why}
              </FieldDescription>
            )}
            {q.kind === "choice" ? (
              <>
                {q.options.map((o, k) => (
                  <label
                    // biome-ignore lint/suspicious/noArrayIndexKey: the option index is its identity; the answer sends it.
                    key={k}
                    className="-mx-1.5 grid min-h-6 cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-[5px] px-1.5 py-1 hover:bg-hover"
                  >
                    <input
                      id={`tq-${q.id}-${k}`}
                      type="radio"
                      name={`tq-${q.id}`}
                      checked={p.choice === k}
                      aria-describedby={why}
                      className="m-0 mt-[3px] size-4 accent-foreground"
                      onChange={() => set(q.id, { choice: k })}
                    />
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                      <span className="font-medium">{o.label}</span>
                      {recommendedOf(q) === k && <Badge variant="soft">Recommended</Badge>}
                    </span>
                    {o.detail && <span className="col-start-2 text-xs text-muted-foreground">{o.detail}</span>}
                  </label>
                ))}
                <div className="grid gap-1 text-sm">
                  <label htmlFor={`tq-${q.id}-note`} className="text-ink-2">
                    Add a note (optional)
                  </label>
                  <Textarea
                    id={`tq-${q.id}-note`}
                    rows={2}
                    maxLength={MAX_TASK_ANSWER}
                    value={p.text}
                    className="min-h-14"
                    onChange={(e) => set(q.id, { text: e.target.value })}
                  />
                </div>
              </>
            ) : (
              <div className="grid gap-1 text-sm">
                <label htmlFor={`tq-${q.id}-0`} className="text-ink-2">
                  Your answer (optional: without one, the plan says what it picked)
                </label>
                <Textarea
                  id={`tq-${q.id}-0`}
                  rows={3}
                  maxLength={MAX_TASK_ANSWER}
                  value={p.text}
                  aria-describedby={why}
                  onChange={(e) => set(q.id, { text: e.target.value })}
                />
              </div>
            )}
            {missing === q.id && (
              <p role="alert" className="m-0 text-sm text-destructive">
                {q.point === null ? "Pick an option or add a note." : "Pick one option."}
              </p>
            )}
          </FieldSet>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        {/* spec.md section 7.1, AC-UX1: the header holds the one primary button. In the interview it is "Send answers" too. */}
        <Button type="submit" variant="outline" disabled={props.busy}>
          {questions.every((q) => q.point !== null) ? "Send decisions" : "Send answers"}
        </Button>
        {!noRecommended && changedPicks(questions, picks) && (
          <Button type="button" variant="outline" disabled={props.busy} onClick={() => props.onRecommended(clear)}>
            Use the recommended answers
          </Button>
        )}
      </div>
      {props.advice && <SecondOpinion questions={questions} {...props.advice} />}
    </form>
  );
}

// One "Ask for a second opinion" per part with open push-backs, with the state of its newest current run.
function SecondOpinion({
  questions,
  partOf,
  runs,
  pending,
  error,
  onStart,
  onStop,
  onRunLog,
}: AdviceProps & { questions: TaskQuestionDto[] }) {
  const parts = [...new Set(questions.flatMap((q) => (q.point === null ? [] : [partOf(q)])).filter((p): p is number => p !== null))];
  if (!parts.length) return null;
  return (
    <div className="grid gap-2">
      {parts.map((part) => {
        const run = runs.find((r) => r.part === part && r.current) ?? null;
        const running = run?.status === "running";
        const failed = run?.status === "failed";
        return (
          <div key={part} className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" disabled={pending || running} onClick={() => onStart(part)}>
              {running && <LoaderCircle data-icon="inline-start" aria-hidden className="motion-safe:animate-spin" />}
              {running ? "Getting a second opinion…" : failed ? "Try again" : "Ask for a second opinion"}
            </Button>
            {running && run && (
              <Button type="button" variant="ghost" disabled={pending} onClick={() => onStop(run.run)}>
                Stop
              </Button>
            )}
            {run && (
              <Button type="button" variant="ghost" onClick={() => onRunLog(run.run)}>
                <ScrollText aria-hidden data-icon="inline-start" />
                Run log
              </Button>
            )}
            {failed && (
              <p role="alert" className="m-0 text-sm text-destructive">
                The second opinion failed: {run?.error ?? "no reason given."}
              </p>
            )}
          </div>
        );
      })}
      {error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      )}
      <p className="m-0 text-xs text-muted-foreground">
        A second read-only run judges each push-back. Its advice picks no option. You decide.
      </p>
    </div>
  );
}

// The open questions as Markdown for another session. The visible text names each button. The file name keeps only safe characters.
function ExportBar({ markdown, file }: { markdown: () => string; file: string }) {
  const [copied, markCopied] = useCopied();
  const copy = () =>
    copyText(markdown()).then((ok) => {
      if (!ok) return toast.add({ title: "The clipboard is blocked here. Select the text and press Ctrl+C." });
      markCopied();
    });
  const save = () => {
    const url = URL.createObjectURL(new Blob([markdown()], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = file.replace(/[^\w.-]/g, "_");
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={copy}>
        {copied ? (
          <Check key={copied} data-icon="inline-start" aria-hidden className="rl-pop" />
        ) : (
          <Copy data-icon="inline-start" aria-hidden />
        )}
        {copied ? "Copied" : "Copy as Markdown"}
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={save}>
        <Download data-icon="inline-start" aria-hidden />
        Save .md
      </Button>
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </div>
  );
}

// ps5-plan.md section 4.4 (AC-B373): the card lines of a push-back question. The radios point at them with aria-describedby.
function PointLines({
  id,
  point,
  advice,
}: {
  id: string;
  point: NonNullable<TaskQuestionDto["point"]>;
  advice: TaskQuestionDto["advice"];
}) {
  return (
    <div id={id} className="grid gap-0.5 text-sm text-muted-foreground">
      {point.check && <p className="m-0">Check: {point.check}</p>}
      <p className="m-0">Reason: {point.reason}</p>
      <p className="m-0">
        Proof:{" "}
        <code translate="no" className="break-all">
          {point.cite || "none"}
        </code>
      </p>
      {!point.citeFound && (
        <p className="m-0 flex items-center gap-1.5 text-foreground">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          The app did not find this place in the code or the plan.
        </p>
      )}
      {advice && (
        <p data-advice className="m-0 text-foreground">
          Second opinion: {ADVICE_LABEL[advice.recommend]} — {advice.reason}
          {advice.cite && (
            <>
              {" "}
              <code translate="no" className="break-all text-muted-foreground">
                {advice.cite}
              </code>
            </>
          )}
        </p>
      )}
    </div>
  );
}

// The answered questions, oldest round first.
export function AnsweredList({ questions }: { questions: TaskQuestionDto[] }) {
  const done = questions.filter((q) => q.answer !== null);
  if (!done.length) return <p className="m-0 text-sm text-muted-foreground">No question is answered yet.</p>;
  return (
    <dl className="m-0 grid max-w-[72ch] gap-3">
      {done.map((q) => {
        const a = q.answer as NonNullable<TaskQuestionDto["answer"]>;
        const picked = a.choice === null ? null : (q.options[a.choice]?.label ?? null);
        return (
          <div key={q.id} className="grid gap-0.5">
            <dt className="text-sm font-medium">{q.text}</dt>
            <dd className="m-0 text-sm text-ink-2">
              {picked ?? (a.text ? null : "No answer. The plan says what it picked.")}
              {picked && a.text ? " " : null}
              {a.text && <span className="whitespace-pre-wrap">{picked ? `Note: ${a.text}` : a.text}</span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
