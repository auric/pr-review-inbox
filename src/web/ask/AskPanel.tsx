// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Ask in the panel slot of the detail (plan r2 UI-ASK, pr-view-v4 2.4): questions about the PR and their answers as conversations
// (docs/plans/review-v2/spec.md sections 2.14 and 2.21). The box follows the newest conversation, or the earlier one that the user
// picked with Follow up. Nothing posts from Ask itself.
import { useQueryClient } from "@tanstack/react-query";
import { Braces, CircleAlert, CircleStop, Copy, CornerDownRight, FilePlus2, LoaderCircle, RotateCcw, ScrollText, User } from "lucide-react";
import { Fragment, type KeyboardEvent, type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { type AskDto, type MetaDto, MOVED_ON, type PrRow } from "../../shared/dto";
import { MAX_QUESTION, type Severity, severities } from "../../shared/review";
import { fullTime, Text, useSettled } from "../pr/Thread";
import { agoLong } from "../pr/threads";
import { AiAvatar } from "../review/Drafts";
import { useBrief, useCancelRun, useRunSlots } from "../review/data";
import { clockDur, profileOf, SEVERITY, shortHash, tokenText } from "../review/model";
import { RunStatus } from "../review/RunLine";
import { TaskChips } from "../review/TaskChips";
import { useSlots } from "../review/useSlots";
import { useWaitBox } from "../review/useWaitBox";
import { EndWait, useWaitLines } from "../review/Waits";
import { Hint } from "../shell/Hint";
import { failText } from "../shell/model";
import { useNow } from "../shell/Sidebar";
import { BoxCap, useBoxCap } from "./BoxCap";
import { askDraftKey, askKey, MovedOn, useAddAskDraft, useAsks, useStartAsk } from "./data";
import { askAgainOffered, askBox, askConversations, askView, askWaitsText, type BoxMode } from "./model";

const icon = "size-[15px] shrink-0";
const linkish =
  "rl-hit inline-flex cursor-pointer items-center gap-1 rounded text-sm font-medium text-pen hover:underline disabled:cursor-default disabled:opacity-60";

function Elapsed({ from }: { from: number }) {
  const now = useNow(true);
  return <span>{clockDur(Math.max(0, now - from) / 1000)}</span>;
}

function Err({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-start gap-1.5 text-destructive">
      <CircleAlert aria-hidden className={cn(icon, "mt-0.5")} />
      <span>{children}</span>
    </span>
  );
}

// A blocked clipboard leaves the answer selected.
function copyAnswer(id: number, text: string) {
  void copyText(text).then((ok) => {
    if (ok) {
      toast.add({ title: "Copied the answer." });
      return;
    }
    const el = document.getElementById(`ask-${id}-a`);
    if (!el) return;
    const r = document.createRange();
    r.selectNodeContents(el);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(r);
    toast.add({ title: "The clipboard is blocked here. The answer is selected: press Ctrl+C to copy it." });
  });
}

const focusBox = () => document.getElementById("ask-q")?.focus();

// Ask in the panel slot (plan pr-view-v4 2.4): the newest conversation, the box, then the earlier conversations of this PR. It mounts
// open and closes with onClose.
export function AskPanel(props: {
  pr: PrRow;
  meta: MetaDto;
  now: number;
  onClose: () => void;
  // The run log sheet of one run. raw: show its raw output.
  onLog: (run: number, raw?: boolean) => void;
  announce: (text: string) => void;
  // spec.md section 2.21: opens a draft in the Drafts list.
  onDraft: (id: number) => void;
}) {
  const { pr, meta } = props;
  const runner = meta.runner.short;
  const qc = useQueryClient();
  const asks = useAsks(pr.id);
  const brief = useBrief(pr.id).data;
  const start = useStartAsk(pr.id);
  const cancel = useCancelRun();
  const addDraft = useAddAskDraft(pr.id);
  const queue = useRunSlots().data?.queue;
  const own = (x: { kind: string; pr: number | null }) => x.kind === "ask" && x.pr === pr.id;
  const waitBox = useWaitBox(askDraftKey(pr.id), {
    wait: () => queue?.waiting.find(own),
    // One question of a PR waits at a time, so each ask run of the PR is a run of this box.
    runs: () => (asks.data ?? []).map((a) => ({ at: a.run.startedAt, text: a.run.question })),
  });
  const { text, held } = waitBox;
  // The question waits, or it did not start. The line of the PR note says the same.
  const lines = useWaitLines(pr.id, runner);
  const waiting = lines.find((l) => l.id === waitBox.wait?.id);
  const left = queue?.left.find((l) => own(l) && l.text === text.trim());
  const notStarted = text.trim() ? lines.find((l) => l.id === left?.id) : undefined;
  const cap = useBoxCap(text);
  // true: "New question" switched the box to a fresh question.
  const [fresh, setFresh] = useState(false);
  // spec.md section 2.21: the first run of the earlier conversation that the box follows. null, or a conversation that left the list:
  // the newest conversation.
  const [target, setTarget] = useState<number | null>(null);
  const all = askConversations(asks.data ?? []);
  const current = all.find((g) => g[0]?.run.id === target) ?? all[0];
  const earlier = all.filter((g) => g !== current);
  const newest = current?.at(-1) ?? null;
  const mode: BoxMode = !newest ? "first" : fresh ? "new" : "follow";
  // The answers that show when the slot opens stay in [data-mounting] for one frame, so only a new answer plays its entry.
  const steady = useSettled(!!asks.data);

  // spec.md section 2.14: a failed or cancelled newest turn puts its question into an empty box, once per turn.
  const [refilled, setRefilled] = useState<number | null>(null);
  if (newest && (newest.run.status === "failed" || newest.run.status === "cancelled") && refilled !== newest.run.id && !waitBox.clearing) {
    setRefilled(newest.run.id);
    if (!text.trim() && newest.run.question) waitBox.fill(newest.run.question);
  }

  const briefName = profileOf(meta.profiles, brief?.profile ?? "general")?.name ?? "";
  // design.md D18: a follow-up keeps the profile of its parent. A deleted one gives the brief profile.
  const kept = mode === "follow" ? meta.profiles.find((p) => p.id === newest?.run.profile) : undefined;
  const box = askBox(mode, {
    runner,
    profile: kept?.name ?? briefName,
    gone: mode === "follow" && !kept,
    forge: meta.forge.name,
  });

  // Ask cannot start while busy is set. spec.md section 2.14: a follow-up needs the answer above it. A new question runs beside it
  // (section 6.26.1), or it waits for a free question slot.
  const { waits, refused } = useSlots(pr.id, runner, { kind: "ask" });
  const busy = !held && mode === "follow" && newest?.run.status === "running" ? askWaitsText(runner) : null;
  // spoken: the first words of the live region text. parent: the newest turn of the conversation that the question follows.
  const send = (question: string, parent: number | undefined, spoken: string) =>
    start.mutate(
      { question, parent },
      {
        onSuccess: (r) => {
          if ("conflict" in r) {
            toast.add({ title: "The question was not sent", description: refused(r.conflict) });
            return;
          }
          // The question stays in the box until its run exists.
          if ("waiting" in r) return waitBox.hold(r.waiting, question);
          // Text typed while the request was out stays in the box.
          waitBox.started(question);
          cap.clear();
          setFresh(false);
          setTarget(null);
          props.announce(`${spoken}. ${runner} is answering.`);
          requestAnimationFrame(() => document.getElementById(`ask-${r.run.id}`)?.scrollIntoView({ block: "nearest" }));
        },
        onError: (e) => {
          if (e instanceof MovedOn) {
            toast.add({ title: MOVED_ON });
            void qc.invalidateQueries({ queryKey: askKey(pr.id) });
            return;
          }
          toast.add({ title: "The question was not sent", description: failText(e) });
        },
      },
    );
  const ask = () => {
    focusBox();
    if (held) return;
    const question = text.trim();
    if (!question) {
      toast.add({ title: "Type a question first." });
      return;
    }
    if (start.isPending) return;
    if (busy) {
      toast.add({ title: "The question was not sent", description: busy });
      return;
    }
    send(question, mode === "follow" ? newest?.run.id : undefined, mode === "new" ? "New question asked" : "Asked");
  };
  // spec.md section 2.21: Ask again on the newest turn of a conversation sends its question once more as a follow-up of that turn, so
  // the server keeps its profile and the chain stays one line.
  const askAgain = (a: AskDto) => {
    if (start.isPending || !a.run.question) return;
    send(a.run.question, a.run.id, "Asked again");
  };
  // spec.md section 2.21: "Add as draft". The click makes the draft. It stays new until the user accepts it in Drafts.
  const draft = (a: AskDto, severity?: Severity) =>
    addDraft.mutate(
      { run: a.run.id, severity },
      {
        onSuccess: (it) => {
          props.announce(`Added a ${it.kind} to the drafts. Accept it there to post it.`);
          toast.add({ title: `Added a ${it.kind} to the drafts.`, description: "Nothing posts until you accept and post it." });
        },
        onError: (e) => toast.add({ title: "The draft was not added", description: failText(e) }),
      },
    );
  const follow = (g: AskDto[]) => {
    setTarget(g[0]?.run.id ?? null);
    setFresh(false);
    focusBox();
    props.announce("The box follows this conversation now.");
  };
  const switchBox = () => {
    setFresh((f) => !f);
    focusBox();
  };
  const turns = (list: AskDto[]) => (
    <ol
      aria-labelledby={`ask-${list[0]?.run.id}-q`}
      data-mounting={!steady || undefined}
      data-conversation={list[0]?.run.id}
      className="m-0 list-none p-0"
    >
      {list.map((a, i) => (
        <Answer
          key={a.run.id}
          a={a}
          meta={meta}
          now={props.now}
          cancelling={cancel.isPending && cancel.variables === a.run.id}
          onLog={props.onLog}
          onCancel={() => cancel.mutate(a.run.id, { onError: (e) => toast.add({ title: "Cancel failed", description: failText(e) }) })}
          onAgain={i === list.length - 1 && askAgainOffered(a) ? () => askAgain(a) : undefined}
          drafting={addDraft.isPending && addDraft.variables?.run === a.run.id}
          onAddDraft={(severity) => draft(a, severity)}
          onShowDraft={props.onDraft}
        />
      ))}
    </ol>
  );
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      ask();
    }
  };

  return (
    <section
      id="ask"
      aria-labelledby="ask-title"
      className="mt-1.5 mb-0.5 grid max-w-[86ch] gap-3.5 rounded-lg border border-rule-strong px-4 pt-3.5 pb-4"
    >
      <h2 id="ask-title" className="m-0 text-[15px] font-bold">
        Ask {runner}
      </h2>
      {/* Plan r3 Feature C: an ask run reads the fetched task text too. */}
      <TaskChips pr={pr.id} tasks={pr.tasks} meta={meta} id="tk-ask" focusTo="ask-q" compact announce={props.announce} />
      {current ? turns(current) : null}
      <form
        className="grid max-w-[72ch] gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <Field className="gap-1.5">
          <FieldLabel htmlFor="ask-q" className="text-sm font-semibold">
            {box.label}
          </FieldLabel>
          <Textarea
            id="ask-q"
            rows={3}
            maxLength={MAX_QUESTION}
            spellCheck
            value={text}
            readOnly={held}
            aria-describedby={held || notStarted ? "ask-help ask-foot" : "ask-help"}
            placeholder={box.placeholder}
            className="field-sizing-fixed resize-y bg-pane leading-normal"
            onChange={(e) => waitBox.change(e.target.value)}
            onPaste={cap.onPaste}
            onKeyDown={onKeyDown}
          />
          <BoxCap count={cap.count} cut={cap.cut} />
          <FieldDescription id="ask-help" className="text-xs">
            {box.hint}
          </FieldDescription>
        </Field>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <Button
            type="submit"
            size="sm"
            data-primary
            disabled={start.isPending || held || !!busy}
            focusableWhenDisabled
            className="aria-disabled:cursor-default aria-disabled:opacity-50"
            aria-describedby="ask-foot"
            aria-keyshortcuts="Control+Enter"
            title="Key: Ctrl+Enter"
          >
            {start.isPending && <LoaderCircle aria-hidden data-icon="inline-start" className="animate-spin" />}
            Ask
          </Button>
          {/* Cancel takes the place of New question, so the row keeps its height. */}
          {waiting ? (
            <EndWait line={waiting} about="ask-foot" onDone={focusBox} />
          ) : (
            mode !== "first" && (
              <Button type="button" size="sm" variant="outline" onClick={switchBox}>
                {mode === "new" ? "Back to follow up" : "New question"}
              </Button>
            )
          )}
          <Button type="button" size="sm" variant="outline" title="Key: Esc" onClick={props.onClose}>
            Close
          </Button>
          <span id="ask-foot" className="ml-1.5 text-xs text-muted-foreground">
            {(waiting ?? notStarted)?.short ?? busy ?? waits ?? "Ctrl+Enter asks. Esc closes Ask."}
          </span>
        </div>
      </form>
      {asks.error && (
        <p className="m-0 text-sm">
          <Err>Cannot load the answers. {asks.error.message}</Err>
        </p>
      )}
      {earlier.length > 0 && (
        <section aria-labelledby="ask-earlier" className="grid gap-4 border-t border-rule-strong pt-3">
          <h3 id="ask-earlier" className="m-0 text-sm font-semibold text-ink-2">
            Earlier questions
          </h3>
          {earlier.map((g) => (
            <Fragment key={g[0]?.run.id}>
              {turns(g)}
              <p className="m-0 -mt-2">
                <button type="button" className={linkish} aria-describedby={`ask-${g[0]?.run.id}-q`} data-follow onClick={() => follow(g)}>
                  <CornerDownRight aria-hidden className={icon} />
                  Follow up
                </button>
              </p>
            </Fragment>
          ))}
        </section>
      )}
    </section>
  );
}

function Answer(props: {
  a: AskDto;
  meta: MetaDto;
  now: number;
  cancelling: boolean;
  onLog: (run: number, raw?: boolean) => void;
  onCancel: () => void;
  // spec.md section 2.21: sends the question again. Absent: the turn offers no Ask again.
  onAgain?: () => void;
  // spec.md section 2.21: "Add as draft". severity: the pick for an answer with a place. drafting: the request is out.
  drafting: boolean;
  onAddDraft: (severity?: Severity) => void;
  onShowDraft: (id: number) => void;
}) {
  const { a, meta } = props;
  const place = a.run.summary?.askPlace;
  // The severity pick of a finding draft. null: the pick is closed.
  const [pick, setPick] = useState<Severity | "" | null>(null);
  const id = a.run.id;
  const v = askView(a, meta.runner.name);
  // The buttons of each answer name their question for screen readers.
  const about = `ask-${id}-q`;
  const log = (
    <button type="button" className={linkish} aria-describedby={about} onClick={() => props.onLog(id)}>
      <ScrollText aria-hidden className={icon} />
      Log
    </button>
  );
  const again = props.onAgain && (
    <button type="button" className={linkish} aria-describedby={about} data-ask-again onClick={props.onAgain}>
      <RotateCcw aria-hidden className={icon} />
      Ask again
    </button>
  );
  let status: ReactNode;
  // Outside the live region: a screen reader reads the region again on each tick of a clock in it.
  let times: ReactNode = null;
  let actions: ReactNode;
  switch (v.kind) {
    case "running":
      status = (
        <span className="inline-flex items-center gap-1.5 text-foreground">
          <LoaderCircle aria-hidden className={cn(icon, "animate-spin motion-reduce:animate-none")} />
          Answering…
        </span>
      );
      times = <Elapsed from={v.startedAt} />;
      actions = (
        <>
          {log}
          <button type="button" className={linkish} aria-describedby={about} disabled={props.cancelling} onClick={props.onCancel}>
            {props.cancelling ? "Cancelling…" : "Cancel"}
          </button>
        </>
      );
      break;
    case "answered":
      status = (
        <span className="text-foreground">
          {meta.runner.short} answered on{" "}
          <code translate="no" className="font-mono text-[0.95em]">
            {shortHash(a.run.sourceHead)}
          </code>
          {/* spec.md section 2.14: the source head moved since this answer. */}
          {a.run.stale?.source && ". The head changed since this answer."}
        </span>
      );
      times = (
        <>
          <Hint label={fullTime(v.at)}>
            <time dateTime={new Date(v.at).toISOString()}>{agoLong(v.at, props.now)}</time>
          </Hint>
          {v.tokens !== null && <span>{tokenText(v.tokens)}</span>}
        </>
      );
      actions = (
        <>
          {v.answer !== null && (
            <button type="button" className={linkish} aria-describedby={about} onClick={() => copyAnswer(id, v.answer ?? "")}>
              <Copy aria-hidden className={icon} />
              Copy
            </button>
          )}
          {/* spec.md section 2.21: a draft at an older head could never post, so an outdated answer offers Ask again instead. */}
          {v.answer?.trim() &&
            (a.draft !== null || !a.run.stale?.source) &&
            (a.draft !== null ? (
              <button
                type="button"
                className={linkish}
                aria-describedby={about}
                data-ask-show-draft
                onClick={() => props.onShowDraft(a.draft as number)}
              >
                <FilePlus2 aria-hidden className={icon} />
                Show draft
              </button>
            ) : (
              <button
                type="button"
                className={linkish}
                aria-describedby={about}
                aria-expanded={place ? pick !== null : undefined}
                data-ask-add-draft
                disabled={props.drafting}
                onClick={() => (place ? setPick((p) => (p === null ? "" : null)) : props.onAddDraft())}
              >
                <FilePlus2 aria-hidden className={icon} />
                {props.drafting ? "Adding…" : "Add as draft"}
              </button>
            ))}
          {again}
          {log}
        </>
      );
      break;
    case "failed":
      status = <Err>{v.text}</Err>;
      actions = (
        <>
          {v.raw && (
            <button type="button" className={linkish} aria-describedby={about} onClick={() => props.onLog(id, true)}>
              <Braces aria-hidden className={icon} />
              Show raw output
            </button>
          )}
          {again}
          {log}
        </>
      );
      break;
    default:
      status = (
        <span className="inline-flex items-center gap-1.5">
          <CircleStop aria-hidden className={icon} />
          You cancelled the question.
        </span>
      );
      actions = (
        <>
          {again}
          {log}
        </>
      );
  }
  return (
    <li id={`ask-${id}`} data-ask={id} className="rl-enter grid grid-cols-[minmax(0,1fr)] gap-2 border-t py-3">
      <p className="m-0 flex gap-2">
        <User aria-hidden className={cn(icon, "mt-[3px] text-muted-foreground")} />
        <span id={about} className="min-w-0 font-medium whitespace-pre-line [overflow-wrap:anywhere]">
          <span className="sr-only">You asked: </span>
          {a.run.question}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2">
        <AiAvatar meta={meta} />
        <RunStatus state={v.kind}>{status}</RunStatus>
        {times}
        <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">{actions}</span>
      </div>
      {v.kind === "answered" && v.answer !== null && (
        <div id={`ask-${id}-a`} className="rl-fade max-w-[72ch] pl-7 [overflow-wrap:anywhere]">
          <Text text={v.answer} diagrams />
        </div>
      )}
      {place && pick !== null && a.draft === null && (
        <div data-ask-draft-pick className="grid max-w-[72ch] gap-2 pl-7">
          <p id={`ask-${id}-pick`} className="m-0 text-sm">
            The answer names{" "}
            <code translate="no" className="font-mono text-[0.95em]">
              {place.anchor.path}:{place.anchor.line}
            </code>
            . The draft becomes a finding there, with the answer as its text. Pick its severity.
          </p>
          <ToggleGroup
            aria-label="Severity"
            aria-describedby={`ask-${id}-pick`}
            variant="outline"
            size="sm"
            spacing={0}
            className="flex-wrap"
            value={pick ? [pick] : []}
            onValueChange={(v) => setPick((v[0] as Severity | undefined) ?? "")}
          >
            {severities.map((s) => (
              <ToggleGroupItem
                key={s}
                value={s}
                className="aria-pressed:bg-foreground aria-pressed:font-semibold aria-pressed:text-background"
              >
                {SEVERITY[s]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" disabled={!pick || props.drafting} onClick={() => pick && props.onAddDraft(pick)}>
              Add finding
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPick(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {v.kind === "answered" && v.gaps.length > 0 && (
        <dl className="rl-fade m-0 grid max-w-[72ch] grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5 pl-7 text-xs text-muted-foreground">
          {v.gaps.map(([k, items]) => (
            <Fragment key={k}>
              <dt className="font-semibold">{k}</dt>
              <dd className="m-0 [overflow-wrap:anywhere]">{items.join(" ")}</dd>
            </Fragment>
          ))}
        </dl>
      )}
    </li>
  );
}
