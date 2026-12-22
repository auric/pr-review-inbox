// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Verdicts screen of the Judge comments sheet (docs/plans/judge-comments.md section 3, screen 2): one row per reviewer comment with
// its verdict, reason, and checked quote, a choice per row, and the batch buttons. Also the header button "Judge comments".
import { ChevronRight, CircleStop, Gavel, LoaderCircle, ScrollText } from "lucide-react";
import type { ComponentProps, KeyboardEvent, ReactNode, RefObject } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { ReviewItemDto } from "../../shared/dto";
import { type Choice, MARKER, plural, rowNext } from "../../shared/outcome";
import { ChoiceToggle } from "../components/ChoiceToggle";
import { FindingRevision, Talk, type TalkCtx, TalkLink } from "../review/Discuss";
import { useCancelRun, useRun } from "../review/data";
import { agentCount, toolCalls } from "../review/model";
import { Elapsed, Joined } from "../review/RunLine";
import { failText } from "../shell/model";
import { StepStrip } from "../tasks/StepStrip";
import { DeclineField } from "./FixCard";
import { JudgedBadge, ProofLine } from "./Judged";
import { type Batch, choiceOf, type JudgeRow, needsReason, nowText, takesTalk, tellAll } from "./judge";
import { Conversation, Tell, type TellActs } from "./Tell";

const icon = "size-[15px] shrink-0";

// Key F opens the sheet. count: the reviewer comments without a current verdict (judge.ts needsVerdict). task: the PR of a live task, so
// the click opens the task, and count holds the comments that wait for you. "sort": the click also starts the sort there. rest: the props of a
// tooltip trigger that renders this button, and leadAttrs (pr/lead.ts).
export function JudgeButton({ count, task, ...rest }: { count: number; task?: "sort" | "open" } & ComponentProps<typeof Button>) {
  const comments = plural(count, "comment");
  const name = task === "open" ? "Comments in the task" : "Judge comments";
  return (
    <Button
      variant="outline"
      {...rest}
      id="fix-btn"
      size="sm"
      aria-label={
        task ? `${name}, ${comments} ${count === 1 ? "waits" : "wait"} for you` : `${name}, ${comments} without a current verdict`
      }
      aria-keyshortcuts="Shift+F"
    >
      <Gavel aria-hidden data-icon="inline-start" />
      {name}
      {count > 0 && (
        <span aria-hidden className="rounded-[4px] bg-sel px-1 text-xs font-semibold text-ink-2">
          {count}
        </span>
      )}
    </Button>
  );
}

// The state of a row after its verdict: the fix outcome and the markers.
const stateText = (r: JudgeRow) => [r.outcome, ...r.item.markers.map((m) => MARKER[m])].filter(Boolean).join(". ");

// The row actions that the sheet carries out. decline: "Don't fix" with a reason, as on the fix card. show: the thread in the PR view.
export type RowActs = {
  onDecline?: (r: JudgeRow, run: number, reason: string) => void;
  onShow?: (r: JudgeRow) => void;
  declining?: boolean;
  // The typed text of each "Why not fix it?" field, by thread. It outlives the closed panel.
  reasons?: Map<number, string>;
  tell?: TellActs;
  talk?: TalkActs;
};

// The talk about the verdict of a row (docs/plans/review-v2/verdict-talk.md). open: the threads with an open talk. busy: the items with a
// request out. onToggle closes the talk too, and moves the focus.
export type TalkActs = {
  ctx: TalkCtx;
  open: ReadonlySet<number>;
  busy: ReadonlySet<number>;
  onToggle: (thread: number) => void;
  onTake: (r: JudgeRow, rev: ReviewItemDto) => void;
  onKeep: (r: JudgeRow, rev: ReviewItemDto) => void;
};

function RowTalk({ r, it, ask, acts }: { r: JudgeRow; it: ReviewItemDto; ask: boolean; acts: TalkActs }) {
  const p = r.proposal;
  const close = () => acts.onToggle(r.thread);
  return (
    <div className="pl-8 max-[520px]:pl-0">
      <Talk it={it} folded={!ask || !acts.open.has(r.thread)} onClose={close} ctx={acts.ctx}>
        {ask && p && (
          <FindingRevision
            it={it}
            rev={p.rev}
            busy={acts.busy.has(p.rev.id)}
            runner={acts.ctx.meta.runner.short}
            over={!p.live}
            onTake={() => acts.onTake(r, p.rev)}
            onKeep={() => acts.onKeep(r, p.rev)}
          />
        )}
      </Talk>
    </div>
  );
}

// open: the details show (Enter on Details). choice: the choice of the row now.
export function VerdictRow({
  r,
  choice,
  open,
  onChoice,
  onOpen,
  acts = {},
}: {
  r: JudgeRow;
  choice: Choice | null;
  open: boolean;
  onChoice: (c: Choice | null) => void;
  onOpen: () => void;
  acts?: RowActs;
}) {
  const id = `jr-${r.thread}`;
  const state = stateText(r);
  const reason = needsReason(r, choice);
  const choosable = !r.judging && (!!r.verdict || r.choice !== null);
  const target = { kind: "thread" as const, id: r.thread };
  const reworking = r.item.markers.includes("reworking");
  const can = rowNext(r.item, { kind: "tell" }) !== null;
  const ask = !!acts.talk && takesTalk(r);
  return (
    <li data-judge-row={r.thread} data-stale={r.stale || undefined} className="grid gap-1 border-b px-1 py-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1 text-sm">
        <Button
          id={`${id}-head`}
          variant="ghost"
          size="icon-sm"
          data-nav="head"
          aria-expanded={open}
          aria-controls={open ? `${id}-more` : undefined}
          aria-label={`Details, ${r.who}, ${r.place}`}
          className="-my-1 size-6 self-center"
          onClick={onOpen}
        >
          <ChevronRight aria-hidden className={`${icon} transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
        </Button>
        <b id={`${id}-who`} className="font-semibold">
          {r.who}
        </b>
        <code translate="no" className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
          {r.place}
        </code>
        <span className="ml-auto flex items-center gap-1.5 text-xs">
          {r.judging ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <LoaderCircle aria-hidden className="size-[13px] animate-spin motion-reduce:animate-none" />
              Judging…
            </span>
          ) : r.verdict ? (
            <JudgedBadge v={r.verdict} />
          ) : null}
        </span>
      </div>
      <p className="m-0 truncate pl-8 text-sm text-ink-2">{r.text}</p>
      {r.notJudged && <p className="m-0 pl-8 text-xs font-medium text-ink-2">Not judged: {r.notJudged}</p>}
      {(r.reason || r.proof !== null) && (
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-8 text-xs text-muted-foreground">
          {r.reason && <span className="[overflow-wrap:anywhere]">Reason: {r.reason}</span>}
          <ProofLine r={r} />
        </p>
      )}
      {(choosable || state) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-8" data-nav={choosable ? "choice" : undefined}>
          {choosable && (
            <>
              <span id={`${id}-choice`} className="sr-only">
                What to do with the comment of {r.who}
              </span>
              <ChoiceToggle
                value={choice}
                onChange={onChoice}
                labelledBy={`${id}-choice`}
                disabled={r.stale || r.done || reworking}
                clear
              />
            </>
          )}
          {state && <span className="text-xs font-medium text-ink-2">{state}</span>}
        </div>
      )}
      {acts.tell && <Conversation turns={open ? r.turns : r.turns.slice(-1)} target={target} can={can} acts={acts.tell} className="pl-8" />}
      {((acts.tell && can) || ask) && (
        <div className="flex flex-wrap items-center gap-1.5 pl-8">
          {acts.talk && ask && r.draft && (
            <TalkLink
              it={r.draft}
              open={acts.talk.open.has(r.thread)}
              runner={acts.talk.ctx.meta.runner.short}
              onClick={() => acts.talk?.onToggle(r.thread)}
            />
          )}
          {acts.tell && can && (
            <Tell
              id={`${id}-tell`}
              k={String(r.thread)}
              targets={[target]}
              label={`Tell ${acts.tell.short}…`}
              button={`Tell ${acts.tell.short}`}
              acts={acts.tell}
            />
          )}
        </div>
      )}
      {acts.talk && r.draft && !r.judging && <RowTalk r={r} it={r.draft} ask={ask} acts={acts.talk} />}
      {reason &&
        !reworking &&
        (r.fix !== null && acts.onDecline ? (
          <div className="pl-6">
            <DeclineField
              id={`${id}-reason`}
              finding={false}
              busy={!!acts.declining}
              onCancel={() => {
                acts.reasons?.delete(r.thread);
                onChoice(r.choice);
              }}
              keep={{
                text: acts.reasons?.get(r.thread) ?? "",
                onText: (text) => acts.reasons?.set(r.thread, text),
                onLeave: () => document.getElementById(`${id}-head`)?.focus({ preventScroll: true }),
              }}
              onSubmit={(text) => acts.onDecline?.(r, r.fix as number, text)}
            />
          </div>
        ) : (
          <p className="m-0 pl-8 text-xs text-muted-foreground">
            Push back on a valid comment declines its proposed fix. Propose fixes first, or write your reply in the thread.
          </p>
        ))}
      {open && (
        <div id={`${id}-more`} className="ml-8 grid gap-1.5 rounded-md bg-muted/50 px-3 py-2 text-sm">
          <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{r.full}</p>
          {r.draft?.body.trim() && (
            <p className="m-0 whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]">
              <span className="font-semibold">Reply draft: </span>
              {r.draft.body}
            </p>
          )}
          {r.edits > 0 && (
            <p className="m-0 text-xs text-muted-foreground">
              {plural(r.edits, "proposed edit")} {r.edits === 1 ? "waits" : "wait"} under the thread.
            </p>
          )}
          {acts.onShow && (
            <Button variant="link" size="sm" className="rl-hit h-auto justify-self-start px-0" onClick={() => acts.onShow?.(r)}>
              Show in the thread
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

// Up and Down move to the same control of the next or the previous row (section 3, Keys). t opens the talk of the row, as on a finding.
function moveRows(e: KeyboardEvent<HTMLUListElement>) {
  if (e.key === "t" && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target as HTMLElement).closest("textarea, input")) {
    const link = (e.target as HTMLElement).closest("li[data-judge-row]")?.querySelector<HTMLElement>("[id^='talk-link-']");
    if (!link) return;
    e.preventDefault();
    // An open talk keeps its place: the focus goes to its box.
    const box = link.getAttribute("aria-expanded") === "true" && document.getElementById(`${link.getAttribute("aria-controls")}-box`);
    return box ? box.focus() : link.click();
  }
  if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.defaultPrevented) return;
  const at = e.target as HTMLElement;
  if (at.closest("textarea, input")) return;
  const nav = at.closest<HTMLElement>("[data-nav]")?.dataset.nav ?? "head";
  let li = at.closest("li[data-judge-row]");
  do li = e.key === "ArrowDown" ? (li?.nextElementSibling ?? null) : (li?.previousElementSibling ?? null);
  while (li && !li.querySelector(`[data-nav='${nav}']`));
  const box = li?.querySelector<HTMLElement>(`[data-nav='${nav}']`);
  const to = nav === "choice" ? (box?.querySelector<HTMLElement>("[aria-pressed='true']") ?? box?.querySelector("button")) : box;
  if (!to) return;
  e.preventDefault();
  to.focus();
}

// docs/plans/judge-panel.md section 5. steps: the step strip of a running flow, or null. text: the state line. run: the run of the step,
// or null for no run to show. tools: the display names of the tools. onAgain: "Judge again" after a stop or a failure.
export type Progress = {
  steps: ComponentProps<typeof StepStrip>["steps"] | null;
  text: string | null;
  run: number | null;
  tools: Readonly<Record<string, string>>;
  onLog: (run: number) => void;
  onAgain: (() => void) | null;
};

function Counters({ run, tools, bar }: { run: number; tools: Progress["tools"]; bar: boolean }) {
  const d = useRun(run).data;
  if (!d) return null;
  const agents = agentCount(d.events);
  const now = nowText(d.events, tools);
  return (
    <div data-progress className={`text-xs text-muted-foreground ${bar ? "flex min-w-0 flex-wrap gap-x-3" : "grid gap-0.5"}`}>
      <span className="tabular-nums">
        <Joined
          parts={[
            plural(toolCalls(d.events), "tool call"),
            agents > 0 && plural(agents, "agent"),
            <Elapsed key="t" from={d.run.startedAt} />,
          ]}
        />
      </span>
      {/* The line keeps its height between two calls, so the rows below do not move. */}
      {(now || !bar) && <span className="block min-h-[1lh] max-w-[60ch] truncate">{now && `Now: ${now}`}</span>}
    </div>
  );
}

// The progress strip of the run chain: on top of the Verdicts screen, or in the bottom bar (bar) while that screen does not show. The
// counters stay outside the live region, so a screen reader reads one line per step.
export function ChainProgress({ p, bar = false }: { p: Progress; bar?: boolean }) {
  const cancel = useCancelRun();
  const { run } = p;
  const running = p.steps !== null;
  return (
    <div
      data-judgebar={bar || undefined}
      className={
        bar
          ? "flex flex-wrap items-center gap-x-3 gap-y-1"
          : "sticky -top-1 z-[1] grid gap-1.5 bg-pane pb-1 has-[>p:only-child:empty]:hidden"
      }
    >
      {p.steps && <StepStrip steps={p.steps} />}
      <p id={bar ? undefined : "judge-state"} role="status" tabIndex={-1} className="m-0 text-sm font-medium text-ink-2 empty:hidden">
        {p.text}
      </p>
      {running && run !== null && <Counters run={run} tools={p.tools} bar={bar} />}
      {(run !== null || p.onAgain) && (
        <div className="flex flex-wrap items-center gap-x-1.5">
          {run !== null && (
            <Button variant="ghost" size="sm" className="text-ink-2" onClick={() => p.onLog(run)}>
              <ScrollText aria-hidden data-icon="inline-start" />
              Log
            </Button>
          )}
          {running && run !== null && (
            <Button
              variant="ghost"
              size="sm"
              className="text-ink-2"
              disabled={cancel.isPending}
              onClick={() =>
                cancel.mutate(run, {
                  // The button leaves with the run, so the focus goes to the state line, or to the opener of the panel.
                  onSuccess: () => document.getElementById(bar ? "fix-btn" : "judge-state")?.focus({ preventScroll: true }),
                  onError: (e) => toast.add({ title: "Cancel failed", description: failText(e) }),
                })
              }
            >
              <CircleStop aria-hidden data-icon="inline-start" />
              {cancel.isPending ? "Cancelling…" : "Cancel"}
            </Button>
          )}
          {p.onAgain && (
            <Button variant="outline" size="sm" onClick={p.onAgain}>
              <Gavel aria-hidden data-icon="inline-start" />
              Judge again
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// The body of screen 2.
export function VerdictsBody(props: {
  rows: JudgeRow[];
  picks: ReadonlyMap<number, Choice | null>;
  open: ReadonlySet<number>;
  progress: Progress;
  onChoice: (thread: number, c: Choice | null) => void;
  onOpen: (thread: number) => void;
  acts: RowActs;
  declining: ReadonlySet<number>;
}) {
  const { tell } = props.acts;
  const all = tellAll(props.rows);
  return (
    <>
      <ChainProgress p={props.progress} />
      {tell && all.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Tell
            id="judge-tell"
            k="all"
            targets={all.map((id) => ({ kind: "thread", id }))}
            label="Something does not work…"
            button={`Tell ${tell.short} about ${plural(all.length, "fix", "fixes")}`}
            acts={tell}
          />
        </div>
      )}
      {props.rows.length ? (
        <ul aria-label="Verdicts" className="m-0 list-none border-t p-0" onKeyDown={moveRows}>
          {props.rows.map((r) => (
            <VerdictRow
              key={r.thread}
              r={r}
              choice={choiceOf(r, props.picks)}
              open={props.open.has(r.thread)}
              onChoice={(c) => props.onChoice(r.thread, c)}
              onOpen={() => props.onOpen(r.thread)}
              acts={{ ...props.acts, declining: props.declining.has(r.thread) }}
            />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">No verdict yet. Judge the comments first.</p>
      )}
    </>
  );
}

// The batch buttons. The first one with rows is the primary; Ctrl+Enter runs it. busy: the reason why no run can start, or null.
export function VerdictsFooter(props: {
  batch: Batch;
  busy: string | null;
  starting: boolean;
  onPropose: () => void;
  onApply: () => void;
  onAccept: () => void;
  accepting: boolean;
  // The primary button takes the focus when the screen opens.
  primaryRef?: RefObject<HTMLButtonElement | null>;
  extra: ReactNode;
}) {
  const { batch: b } = props;
  const parts = [
    b.propose.length > 0 && {
      id: "judge-propose",
      text: `Propose fixes for ${b.propose.length}`,
      run: props.onPropose,
      off: !!props.busy || props.starting,
    },
    b.apply.length > 0 && { id: "judge-apply", text: `Apply ${plural(b.apply.length, "fix", "fixes")}…`, run: props.onApply, off: false },
    b.accept.length > 0 && {
      id: "judge-accept",
      text: `Accept ${plural(b.accept.length, "reply", "replies")}`,
      run: props.onAccept,
      off: props.accepting,
    },
  ].filter((x): x is { id: string; text: string; run: () => void; off: boolean } => !!x);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.busy && b.propose.length > 0 && (
        <p id="judge-busy" className="m-0 w-full text-sm text-muted-foreground">
          {props.busy}
        </p>
      )}
      {parts.map((p, i) => (
        <Button
          key={p.id}
          ref={i === 0 ? props.primaryRef : undefined}
          id={p.id}
          data-primary={i === 0 || undefined}
          variant={i === 0 ? "default" : "outline"}
          disabled={p.off}
          focusableWhenDisabled
          aria-describedby={p.id === "judge-propose" && props.busy ? "judge-busy" : undefined}
          className="aria-disabled:cursor-default aria-disabled:opacity-50"
          onClick={p.run}
        >
          {p.text}
        </Button>
      ))}
      {props.extra}
    </div>
  );
}
