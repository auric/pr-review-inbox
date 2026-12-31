// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Judge comments sheet (docs/plans/judge-comments.md section 3), which grew from the Fix list (plan pr-view-v4 2.12, fix-ux.md
// Option A). Screen 1 lists the reviewer comments, your own threads, and the findings with a checkbox each. "Judge K comments" judges
// the ticked comments. Your own threads and findings need no verdict, so "Propose fixes for M" starts a fix run for them. Screen 2 is
// Verdicts.tsx. Each reason that blocks a run shows as text.
import { Check, CircleAlert, CircleCheck, ClipboardCopy, GitCommitHorizontal, Hourglass, X } from "lucide-react";
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { VERDICT } from "../../shared/outcome";
import { MAX_REPLY_THREADS } from "../../shared/review";
import { Severity } from "../review/Drafts";
import { SEVERITY } from "../review/model";
import type { JudgeRow, JudgeWith } from "./judge";
import {
  cardKey,
  type FixFindingRow,
  type FixOutcome,
  type FixReason,
  type FixRow,
  type FixTargets,
  leftOutText,
  NOTHING_TO_FIX,
  outcomeText,
} from "./model";

const icon = "size-[15px] shrink-0";
const rowBox = "grid cursor-pointer grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded px-1 py-2 hover:bg-hover";
const groupHead = "m-0 flex items-baseline gap-2 text-xs font-semibold text-muted-foreground";

type Tick = (key: string, on: boolean) => void;

// docs/plans/thread-outcome.md: the fix outcome of a row. A commit outcome names its short hash.
function Outcome({ o }: { o: FixOutcome }) {
  return (
    <span data-outcome className="inline-flex items-center gap-1 font-medium text-ink-2">
      {o.short && <GitCommitHorizontal aria-hidden className="size-[13px] shrink-0" />}
      {o.label}
      {o.short && (
        <>
          {" "}
          <code translate="no" className="font-mono">
            {o.short}
          </code>
        </>
      )}
    </span>
  );
}

// The rule of the default tick of a row.
const Why = ({ id, text }: { id: string; text: string }) => (
  <span id={id} className="col-span-2 col-start-2 text-xs text-muted-foreground">
    {text}
  </span>
);

const fixedIn = (short: string): FixOutcome => ({ label: "Fixed in", short, noFix: false });

// A reviewer comment that needs a verdict starts ticked: none yet, or an out-of-date one (section 3, Entry). Your own threads keep the
// tick rules of the Fix list. over: the comment is past the 25 comments of one run (section 4).
function threadWhy(r: FixRow, need: boolean, over: boolean, v: JudgeRow | undefined): string {
  if (r.badge) return r.why;
  if (over) return `Not ticked by default: one run judges at most ${MAX_REPLY_THREADS} comments.`;
  if (need) return v?.stale ? "Ticked by default: its verdict is out of date." : "Ticked by default: no verdict yet.";
  const judged = v?.verdict ? VERDICT[v.verdict] : v?.outcome;
  return judged ? `Not ticked by default: judged ${judged}. Its verdict waits on the Verdicts screen.` : "Not ticked by default.";
}

function Row(props: { r: FixRow; v: JudgeRow | undefined; need: boolean; over: boolean; ticked: boolean; onTick: Tick }) {
  const { r, v, ticked, onTick } = props;
  const about = `fx-pick-${r.thread}-about`;
  const outcome = r.outcome ?? (r.fixed ? fixedIn(r.fixed) : null);
  // The fix outcome comes first, as in the Fix list. Then the verdict.
  const state = outcome ? outcomeText(outcome) : v?.verdict ? VERDICT[v.verdict] : r.badge ? null : "No verdict yet";
  return (
    <li className="border-b">
      <label className={rowBox}>
        <input
          type="checkbox"
          className="m-0 mt-[3px] accent-foreground"
          checked={ticked}
          aria-label={`${r.who}, ${r.place}`}
          aria-describedby={`${about} ${about}-why`}
          onChange={(e) => onTick(cardKey({ kind: "thread", id: r.thread }), e.target.checked)}
        />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1 text-sm">
          <b className="font-semibold">{r.who}</b>
          <code translate="no" className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
            {r.place}
          </code>
          {r.badge && (
            <Badge aria-hidden variant="quiet">
              {r.badge === "own" ? "Your comment" : "Posted finding"}
            </Badge>
          )}
        </span>
        {/* The description of the checkbox repeats this column for screen readers. */}
        <span aria-hidden className="justify-self-end text-xs text-muted-foreground">
          {outcome ? (
            <Outcome o={outcome} />
          ) : v?.verdict ? (
            <Badge variant="outline" data-verdict={v.verdict}>
              {VERDICT[v.verdict]}
            </Badge>
          ) : (
            state
          )}
        </span>
        <span id={about} className="col-span-2 col-start-2 truncate text-sm text-ink-2">
          <span className="sr-only">
            {state ? `${state}. ` : ""}
            {r.badge === "own" ? "Your comment. " : r.badge === "posted" ? "Posted finding. " : ""}
          </span>
          {r.text}
        </span>
        <Why id={`${about}-why`} text={threadWhy(r, props.need, props.over, v)} />
      </label>
    </li>
  );
}

// One open finding: severity, place, and state, then the title.
function FindingRow({ r, ticked, onTick }: { r: FixFindingRow; ticked: boolean; onTick: Tick }) {
  const about = `fx-pick-f${r.finding}-about`;
  const outcome = r.outcome ?? (r.fixed ? fixedIn(r.fixed) : null);
  const state = outcome ? `${outcomeText(outcome)}.` : r.accepted ? "Accepted." : "Not accepted yet.";
  return (
    <li className="border-b">
      <label className={rowBox}>
        <input
          type="checkbox"
          className="m-0 mt-[3px] accent-foreground"
          checked={ticked}
          aria-label={`${SEVERITY[r.severity]} finding, ${r.place}`}
          aria-describedby={`${about} ${about}-why`}
          onChange={(e) => onTick(cardKey({ kind: "finding", id: r.finding }), e.target.checked)}
        />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1 text-sm">
          <span className="text-xs">
            <Severity s={r.severity} />
          </span>
          <code translate="no" className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
            {r.place}
          </code>
        </span>
        {/* The description of the checkbox repeats this column for screen readers. */}
        <span aria-hidden className="justify-self-end text-xs text-muted-foreground">
          {outcome ? (
            <Outcome o={outcome} />
          ) : r.accepted ? (
            <span className="inline-flex items-center gap-1 font-semibold text-ink-2">
              <Check aria-hidden className="size-[13px] shrink-0" />
              Accepted
            </span>
          ) : (
            "Not accepted yet"
          )}
        </span>
        <span id={about} className="col-span-2 col-start-2 truncate text-sm text-ink-2">
          <span className="sr-only">{state} </span>
          {r.text}
        </span>
        <Why id={`${about}-why`} text={r.why} />
      </label>
    </li>
  );
}

function Group({ title, n, first, children }: { title: string; n: number; first: boolean; children: ReactNode }) {
  return (
    <>
      <h3 className={`${groupHead} ${first ? "" : "mt-3"}`}>
        {title} <span className="font-medium">{n}</span>
      </h3>
      <ul aria-label={title} className="m-0 list-none border-t p-0">
        {children}
      </ul>
    </>
  );
}

// Screen 1: the rows in three groups. need: the reviewer comments that need a verdict. over: those of them past the cap of one run.
// verdicts: the Verdicts row of each judged thread.
export function PickBody(props: {
  targets: FixTargets;
  ticks: ReadonlySet<string>;
  need: ReadonlySet<number>;
  over: ReadonlySet<number>;
  verdicts: ReadonlyMap<number, JudgeRow>;
  onTick: Tick;
}) {
  const { targets, ticks } = props;
  const reviewers = targets.rows.filter((r) => !r.badge);
  const own = targets.rows.filter((r) => r.badge);
  const left = leftOutText(targets);
  if (!targets.rows.length && !targets.findings.length)
    return (
      <Alert role="note">
        <CircleCheck aria-hidden />
        <AlertTitle>{NOTHING_TO_FIX.title}</AlertTitle>
        <AlertDescription>
          {NOTHING_TO_FIX.text}
          {left && ` ${left}`}
        </AlertDescription>
      </Alert>
    );
  const row = (r: FixRow) => (
    <Row
      key={r.thread}
      r={r}
      v={props.verdicts.get(r.thread)}
      need={props.need.has(r.thread)}
      over={props.over.has(r.thread)}
      ticked={ticks.has(cardKey({ kind: "thread", id: r.thread }))}
      onTick={props.onTick}
    />
  );
  return (
    <div className="grid gap-1">
      {reviewers.length > 0 && (
        <Group title="Reviewer comments" n={reviewers.length} first>
          {reviewers.map(row)}
        </Group>
      )}
      {own.length > 0 && (
        <Group title="Your own threads" n={own.length} first={!reviewers.length}>
          {own.map(row)}
        </Group>
      )}
      {targets.findings.length > 0 && (
        <Group title="Findings" n={targets.findings.length} first={!targets.rows.length}>
          {targets.findings.map((r) => (
            <FindingRow key={r.finding} r={r} ticked={ticks.has(cardKey({ kind: "finding", id: r.finding }))} onTick={props.onTick} />
          ))}
        </Group>
      )}
      {left && <p className="m-0 mt-1.5 text-xs text-muted-foreground">{left}</p>}
    </div>
  );
}

// "Judge with" (section 3). One option shows as a line; two show as radios. A session option without a session is disabled.
export function JudgeWithField(props: { options: JudgeWith[]; value: JudgeWith["kind"]; onChange: (k: JudgeWith["kind"]) => void }) {
  const [only] = props.options;
  if (props.options.length === 1 && only) return <p className="m-0 text-sm text-ink-2">Judge with: {only.label}</p>;
  return (
    <FieldSet className="gap-0">
      <FieldLegend variant="label">Judge with</FieldLegend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {props.options.map((o) => (
          <label
            key={o.kind}
            className="inline-flex cursor-pointer items-center gap-2 py-1 text-sm has-disabled:cursor-default has-disabled:opacity-60"
          >
            <input
              type="radio"
              name="judge-with"
              className="m-0 accent-foreground"
              checked={props.value === o.kind}
              disabled={o.kind === "session" && o.session === null}
              onChange={() => props.onChange(o.kind)}
            />
            {o.label}
          </label>
        ))}
      </div>
    </FieldSet>
  );
}

// A start button with its reason. whyId: the ID of the reason line. primary: the filled button, which Ctrl+Enter runs.
type Start = {
  id: string;
  whyId: string;
  text: string;
  why: FixReason;
  run: () => void;
  starting: boolean;
  primary: boolean;
  ref?: RefObject<HTMLButtonElement | null>;
};

// Screen 1 footer: Judge with, the fix option, the reasons, and the start buttons.
export function PickFooter(props: {
  options: JudgeWith[];
  with: JudgeWith["kind"];
  onWith: (k: JudgeWith["kind"]) => void;
  fix: boolean;
  onFix: (on: boolean) => void;
  starts: Start[];
  // The count of rows on the Verdicts screen, and the switch to it.
  verdicts: number;
  onVerdicts: () => void;
  onClose: () => void;
  onConsult: () => void;
}) {
  return (
    <div className="grid gap-2">
      <JudgeWithField options={props.options} value={props.with} onChange={props.onWith} />
      <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" className="m-0 accent-foreground" checked={props.fix} onChange={(e) => props.onFix(e.target.checked)} />
        Then propose fixes for the valid comments
      </label>
      {props.starts.map((s) => (
        <p key={s.id} id={s.whyId} className="m-0 flex items-start gap-1.5 text-sm text-muted-foreground">
          {s.why.kind !== "ok" &&
            (s.why.kind === "busy" ? (
              <Hourglass aria-hidden className={`${icon} mt-0.5`} />
            ) : (
              <CircleAlert aria-hidden className={`${icon} mt-0.5`} />
            ))}
          {s.why.text}
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {props.starts.map((s) => (
          <Button
            key={s.id}
            ref={s.ref}
            id={s.id}
            variant={s.primary ? "default" : "outline"}
            disabled={s.why.kind !== "ok" || s.starting}
            focusableWhenDisabled
            aria-describedby={s.whyId}
            className="aria-disabled:cursor-default aria-disabled:opacity-50"
            onClick={s.run}
          >
            {s.text}
          </Button>
        ))}
        <Button variant="outline" onClick={props.onClose}>
          Cancel
        </Button>
        <span className="flex-1" />
        {props.verdicts > 0 && (
          <Button id="judge-verdicts" variant="ghost" size="sm" className="text-ink-2" onClick={props.onVerdicts}>
            Verdicts ({props.verdicts})
          </Button>
        )}
        <Button id="fix-consult" variant="ghost" size="sm" className="text-ink-2" onClick={props.onConsult}>
          <ClipboardCopy aria-hidden data-icon="inline-start" />
          Copy for your session
        </Button>
      </div>
    </div>
  );
}

// The sheet: a non-modal panel at the right edge, as the run log (docs/plans/judge-panel.md WP1). The page stays live beside it. view:
// screen 1 (pick) or screen 2 (verdicts). onPrimary: Ctrl+Enter. initialFocus: the primary button of the view; the panel itself takes
// the focus when the view has none. The shell key handler closes it on Esc (keys.ts layer "judge").
export function JudgeSheet(props: {
  // 0: closed. Each open adds one, so a new open moves the focus in again.
  opened: number;
  // A shortcut key opened the sheet: it shows with no animation.
  instant: boolean;
  prKey: string;
  view: "pick" | "verdicts";
  body: ReactNode;
  footer: ReactNode;
  // What the last start left out. onAct: the user did something else in the panel, so the note goes.
  note: string | null;
  onAct: () => void;
  initialFocus: RefObject<HTMLButtonElement | null>;
  onPrimary: () => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLElement>(null);
  const { opened, initialFocus } = props;
  useLayoutEffect(() => {
    if (opened) (initialFocus.current ?? box.current)?.focus({ preventScroll: true });
  }, [opened, initialFocus]);
  if (!opened) return null;
  return (
    <aside
      ref={box}
      id="judge-panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby="judge-panel-title"
      aria-describedby="judge-panel-desc"
      tabIndex={-1}
      data-instant={props.instant || undefined}
      className="rl-sheet flex flex-col gap-4 border-l border-rule-strong bg-pane p-4 text-sm outline-none animate-in fade-in-0 slide-in-from-right-4 duration-150 ease-(--ease-out) data-instant:animate-none motion-reduce:animate-none"
      onClickCapture={(e) => {
        if ((e.target as Element).closest("button, input, label, a, summary")) props.onAct();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.defaultPrevented) {
          e.preventDefault();
          props.onAct();
          props.onPrimary();
        }
        // Esc goes on to the shell, which closes the layers in their order. Other keys stay in the panel.
        if (e.key !== "Escape") e.stopPropagation();
      }}
    >
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-2">
        <h2 id="judge-panel-title" className="m-0 font-heading text-base leading-none font-medium">
          Judge comments
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          className="-mt-2 -mr-2 text-ink-2"
          aria-label="Close Judge comments"
          title="Close. Key: Esc"
          onClick={props.onClose}
        >
          <X aria-hidden />
        </Button>
        <p id="judge-panel-desc" className="col-span-full m-0 text-sm text-muted-foreground">
          <span translate="no">{props.prKey}</span>.{" "}
          {props.view === "pick"
            ? "Pick the comments to judge. A read-only run checks each one against the code and can push back."
            : "Pick what to do with each verdict. Your clone stays untouched until you Apply. Nothing posts before your confirm."}
        </p>
      </header>
      {/* relative: the sr-only spans inside position against the body, so they cannot make the panel itself scroll. */}
      <div data-dialog-body className="relative -m-1 grid min-h-0 flex-1 content-start gap-3 overflow-y-auto overscroll-contain p-1">
        {props.body}
      </div>
      {props.note && (
        <p id="judge-left-out" className="m-0 text-sm">
          {props.note}
        </p>
      )}
      {props.footer}
    </aside>
  );
}
