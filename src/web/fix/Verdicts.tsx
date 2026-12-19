// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Verdicts screen of the Judge comments sheet (docs/plans/judge-comments.md section 3, screen 2): one row per reviewer comment with
// its verdict, reason, and checked quote, a choice per row, and the batch buttons. Also the header button "Judge comments".
import { ChevronRight, CircleAlert, CircleCheck, Gavel, LoaderCircle } from "lucide-react";
import type { ComponentProps, KeyboardEvent, ReactNode, RefObject } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { type Choice, MARKER, plural, VERDICT } from "../../shared/outcome";
import { ChoiceToggle } from "../components/ChoiceToggle";
import { DeclineField } from "./FixCard";
import { type Batch, choiceOf, type JudgeRow, needsReason } from "./judge";

const icon = "size-[15px] shrink-0";

// Key F opens the sheet. count: the reviewer comments without a current verdict (judge.ts needsVerdict). rest: the props of a tooltip
// trigger that renders this button.
export function JudgeButton({ count, ...rest }: { count: number } & ComponentProps<typeof Button>) {
  return (
    <Button
      {...rest}
      id="fix-btn"
      size="sm"
      variant="outline"
      aria-label={`Judge comments, ${plural(count, "comment")} without a current verdict`}
      aria-keyshortcuts="Shift+F"
    >
      <Gavel aria-hidden data-icon="inline-start" />
      Judge comments
      <span aria-hidden className="rounded-[4px] bg-sel px-1 text-xs font-semibold text-ink-2">
        {count}
      </span>
    </Button>
  );
}

// The checked quote proves that the text exists at the head, not the argument (section 11), so the line names only the place.
function ProofLine({ r }: { r: JudgeRow }) {
  if (r.proof === null) return null;
  return r.proof === "found" ? (
    <span className="inline-flex items-center gap-1">
      <CircleCheck aria-hidden className="size-[13px] shrink-0" />
      Quote found at{" "}
      <code translate="no" className="font-mono [overflow-wrap:anywhere]">
        {r.at}
      </code>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 font-medium text-ink-2">
      <CircleAlert aria-hidden className="size-[13px] shrink-0" />
      Proof not found
    </span>
  );
}

// The state of a row after its verdict: the fix outcome and the markers.
function stateText(r: JudgeRow): string {
  const marks = [r.stale && MARKER.stale, r.code && MARKER.code].filter(Boolean);
  return [r.outcome, ...marks].filter(Boolean).join(". ");
}

// The row actions that the sheet carries out. decline: "Don't fix" with a reason, as on the fix card. show: the thread in the PR view.
export type RowActs = {
  onDecline?: (r: JudgeRow, run: number, reason: string) => void;
  onShow?: (r: JudgeRow) => void;
  declining?: boolean;
};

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
  const choosable = !!r.verdict || r.declined;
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
            <Badge variant="outline" data-verdict={r.verdict}>
              {VERDICT[r.verdict]}
            </Badge>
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
              <ChoiceToggle value={choice} onChange={onChoice} labelledBy={`${id}-choice`} disabled={r.stale || r.done} clear />
            </>
          )}
          {state && <span className="text-xs font-medium text-ink-2">{state}</span>}
        </div>
      )}
      {reason &&
        (r.fix !== null && acts.onDecline ? (
          <div className="pl-6">
            <DeclineField
              id={`${id}-reason`}
              finding={false}
              busy={!!acts.declining}
              onCancel={() => onChoice(r.choice)}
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

// Up and Down move to the same control of the next or the previous row (section 3, Keys).
function moveRows(e: KeyboardEvent<HTMLUListElement>) {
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

// The body of screen 2. state: the chain line (judge.ts chainText). busy: why no run can start now, or null. need: the comments that
// screen 1 ticks.
export function VerdictsBody(props: {
  rows: JudgeRow[];
  picks: ReadonlyMap<number, Choice | null>;
  open: ReadonlySet<number>;
  state: string | null;
  onChoice: (thread: number, c: Choice | null) => void;
  onOpen: (thread: number) => void;
  acts: RowActs;
  declining: ReadonlySet<number>;
}) {
  return (
    <>
      <p id="judge-state" role="status" tabIndex={-1} className="m-0 text-sm font-medium text-ink-2 empty:hidden">
        {props.state}
      </p>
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
