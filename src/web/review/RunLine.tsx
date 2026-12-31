// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Run record (plan pr-view-v4 2.6, prototype/pr-view-v4 reviewRecord): the newest run of each kind in one block with an ink rule.
// The review has its own section above the Drafts: its result, the summary, and the closed line "How this review ran" with what it read
// and did not check (docs/plans/ui-polish-design.md section 1). Every other kind is one line in "Other runs". Only Log opens the run log.
// Failed, usage-limit, and cancelled runs are one line each. A re-review names its range (plan r2 UI-RR).
import { Braces, Check, ChevronRight, CircleAlert, CircleStop, LoaderCircle, ScrollText, TriangleAlert, Undo2 } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { MetaDto, ReviewItemDto, RunDto, RunKind } from "../../shared/dto";
import type { FindingPayload } from "../../shared/review";
import { fullTime, useSettled } from "../pr/Thread";
import { agoLong, mdSnippet } from "../pr/threads";
import { Hint } from "../shell/Hint";
import { useNow } from "../shell/Sidebar";
import { AiAvatar, Dotted, Dropped, Inline, Severity } from "./Drafts";
import { LimitText, type OpenSettings } from "./LimitText";
import {
  againOffered,
  answeredQuestions,
  checkFailedText,
  checkText,
  clockDur,
  draftTitle,
  hiddenParts,
  howLine,
  instructionsText,
  KIND_LABEL,
  limitText,
  lineText,
  notChecked,
  ownSetupText,
  phaseParts,
  plural,
  type RunLineState,
  relatedWarnings,
  repeatedGaps,
  risksLabel,
  runCopy,
  runningText,
  runsText,
  secondLookText,
  setupText,
  shortHash,
  skillsText,
  testPassText,
  unreadList,
  unreadText,
  whatElseText,
} from "./model";
import { linkish, revealList } from "./RiskEntries";
import { sizeText } from "./tasks";

const icon = "size-[15px] shrink-0";

export function Elapsed({ from }: { from: number }) {
  const now = useNow(true);
  return <span>{clockDur(Math.max(0, now - from) / 1000)}</span>;
}

// Parts of one line, joined by a dot that screen readers skip. The no-break space keeps each dot at the end of a line.
// The parts must stay inline boxes: an inline-flex part lets the line break before its dot.
export function Joined({ parts }: { parts: ReactNode[] }) {
  return parts.filter(Boolean).map((p, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts keep their order.
    <Fragment key={i}>
      {i > 0 && (
        <>
          <span aria-hidden className="text-muted-foreground">
            {" ·"}
          </span>{" "}
        </>
      )}
      {p}
    </Fragment>
  ));
}

const Hash = ({ h }: { h: string }) => (
  <code translate="no" className="font-mono text-[0.95em] text-foreground">
    {h}
  </code>
);

function Err({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-start gap-1.5 text-destructive">
      <CircleAlert aria-hidden className={cn(icon, "mt-0.5")} />
      <span>{children}</span>
    </span>
  );
}

// The outer span is a live region that stays, so a screen reader reads each later state. The key gives each state a new node.
// full: the state takes its own line. quiet: no live region.
export function RunStatus({ state, full, quiet, children }: { state: string; full?: boolean; quiet?: boolean; children: ReactNode }) {
  return (
    <span role={quiet ? undefined : "status"} className={full ? "rl-full" : "inline-flex"}>
      <span key={state} className="rl-fade inline-flex items-center gap-1.5">
        {children}
      </span>
    </span>
  );
}

// docs/plans/review-v2/spec.md section 1.1: the refuted and duplicate findings of the newest review run, each with its reason and
// Restore. A restore moves the focus to the draft in the Drafts list (useTriage advance).
export function Refuted({
  hidden,
  busy,
  onRestore,
}: {
  hidden: ReviewItemDto[];
  busy: ReadonlySet<number>;
  onRestore: (it: ReviewItemDto) => void;
}) {
  const [on, setOn] = useState(false);
  const parts = hiddenParts(hidden);
  if (!parts.length) return null;
  return (
    <div className="grid gap-1.5" data-refuted>
      <div>
        <Disc on={on} controls="rv-refuted" onClick={() => setOn(!on)}>
          <span>
            <Dotted parts={parts} />
          </span>
        </Disc>
      </div>
      <Reveal id="rv-refuted" on={on}>
        <ul aria-label="Points that the check took out" className={revealList}>
          {hidden.map((it) => {
            const f = it.payload as FindingPayload;
            const a = it.anchor ?? f.anchor;
            const title = mdSnippet(draftTitle(it), 160);
            return (
              <li key={it.id} data-hidden-item={it.id} className="grid gap-1 border-b border-rule pb-2 last:border-b-0 last:pb-0">
                <p className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="text-xs">
                    <Severity s={f.severity} />
                  </span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <Inline text={title} />
                  </span>
                  <span translate="no" className="font-mono text-xs text-muted-foreground">
                    {(a?.path ?? f.path).split("/").pop()}:{a ? lineText(a) : f.line}
                  </span>
                </p>
                <p className="m-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {runCopy(it) ? "Hidden: " : f.verify?.verdict === "duplicate" ? "The check found the same point in another draft. " : ""}
                  <Inline text={checkText(it) ?? "The check gave no reason."} />
                </p>
                {/* items.ts refuses Restore for a finding without an anchor: a re-review found its code gone. */}
                {it.anchor && (
                  <div>
                    <Button size="sm" variant="outline" disabled={busy.has(it.id)} onClick={() => onRestore(it)}>
                      <Undo2 aria-hidden data-icon="inline-start" />
                      Restore<span className="sr-only"> {title.replaceAll("`", "")}</span>
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Reveal>
    </div>
  );
}

// stale: staleText of the run. ledger: the live re-check proposals, which no Drafts row shows. refuted: the refuted and duplicate
// findings of the newest review run. null: none.
// risks: the RiskEntries of a run with finderRisks. context: the task text that the run read.
export type KindRun = {
  run: RunDto;
  state: RunLineState;
  stale: string | null;
  ledger: ReactNode;
  refuted: ReactNode;
  risks: ReactNode;
  context: string;
};

type RowProps = {
  meta: MetaDto;
  now: number;
  // The run whose Cancel is out, or null. Several runs of one PR can work at the same time.
  cancelling: number | null;
  onLog: (run: number, raw?: boolean) => void;
  onCancel: (run: number) => void;
  // "Start again" of a cancelled run (againOffered). starting: the run kinds with a start on its way.
  starting: Partial<Record<RunKind, boolean>>;
  taskPr: boolean;
  onAgain: (run: RunDto) => void;
  // A session run (docs/plans/session-consult.md part C): opens its answer in the preview.
  onAnswer: (run: number) => void;
  // An ask run: opens the Ask panel at its answer. answered: the ask runs with a stored answer.
  onAsk: (run: number) => void;
  answered: ReadonlySet<number>;
  // An explain run (docs/plans/review-v2/spec.md section 3.1): opens the Explain page.
  onExplain: () => void;
  // Opens a changed file in the Files diff.
  onFile: (path: string) => void;
  // A limit hint in a message opens its Settings section.
  onSettings: OpenSettings;
};

// part: "review" is the review row, "rest" the rows of the other kinds, newest first. Without a review row, "review" holds every row and
// "rest" is empty.
export function RunRecord({ rows, part, ...props }: RowProps & { rows: KindRun[]; part: "review" | "rest" }) {
  const steady = useSettled(rows[0]?.run.pr);
  const newest = rows[0]?.run.id;
  const reviews = rows.filter((r) => r.run.kind === "review");
  const others = rows.filter((r) => r.run.kind !== "review");
  // A repeat reads the rows of both parts in screen order.
  const all = [...reviews, ...others];
  const repeats = repeatedGaps(all.map(({ run, state }) => (state.kind === "done" ? run.summary : null)));
  const rest = part === "rest";
  const shown = reviews.length ? (rest ? others : reviews) : rest ? [] : others;
  if (!shown.length) return null;
  const head = rest ? "h-runs" : "h-review";
  const title = rest ? "Other runs" : reviews.length ? "Review" : rows.length > 1 ? "Last runs" : "Last run";
  return (
    <section id={rest ? "s-runs" : "s-review"} aria-labelledby={head} className="max-w-[86ch] scroll-mt-3 pt-6">
      <h2 id={head} className="m-0 mb-2 text-[15px] font-bold tracking-[-0.005em]">
        {title}
      </h2>
      <ul
        id={rest ? "runs" : "runline"}
        aria-label="Newest run of each kind, and every running ask or talk"
        data-mounting={!steady || undefined}
        className="m-0 grid list-none gap-4 border-l-[3px] border-foreground py-1 pl-3.5 text-sm text-ink-2"
      >
        {shown.map((row) => (
          <RunRow key={row.run.id} row={row} first={row.run.id === newest} repeat={repeats[all.indexOf(row)] === true} {...props} />
        ))}
      </ul>
    </section>
  );
}

function Disc({
  on,
  controls,
  warn,
  onClick,
  children,
}: {
  on: boolean;
  controls: string;
  warn?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={on}
      aria-controls={controls}
      onClick={onClick}
      className={cn(
        "rl-hit inline-flex cursor-pointer items-center gap-1 rounded text-left text-sm underline-offset-3 hover:underline",
        warn ? "font-semibold text-warn" : "font-medium text-foreground",
      )}
    >
      <ChevronRight aria-hidden className={cn(icon, "rl-chev")} />
      {children}
    </button>
  );
}

function Reveal({ id, on, children }: { id: string; on: boolean; children: ReactNode }) {
  return (
    <div id={id} hidden={!on} className="grid gap-1.5 rounded-md bg-sunken px-3 py-2 text-sm text-foreground">
      {children}
    </div>
  );
}

// One closed part inside "How this review ran": its button and its block.
function Part({ part, label, children }: { part: { on: boolean; id: string; flip: () => void }; label: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <div>
        <Disc on={part.on} controls={part.id} onClick={part.flip}>
          {label}
        </Disc>
      </div>
      <Reveal id={part.id} on={part.on}>
        {children}
      </Reveal>
    </div>
  );
}

const revealItem = "grid grid-cols-[16px_minmax(0,1fr)] gap-2 [overflow-wrap:anywhere]";

// first: the newest run. Only it can run, so only its state is a live region. Key 3 opens its log.
// repeat: a row above lists each gap of this run, so its "Not checked" is not amber.
function RunRow({
  row,
  first,
  repeat,
  meta,
  now,
  cancelling,
  onLog,
  onCancel,
  starting,
  taskPr,
  onAgain,
  onAnswer,
  onAsk,
  answered: answers,
  onExplain,
  onFile,
  onSettings,
}: RowProps & { row: KindRun; first: boolean; repeat: boolean }) {
  const { run, state: s } = row;
  const review = run.kind === "review";
  const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const part = (name: string) => {
    const key = `${run.id}:${name}`;
    const on = open.get(key) ?? false;
    return { on, id: `rv-${run.id}-${name}`, flip: () => setOpen((m) => new Map(m).set(key, !on)) };
  };
  const sum = s.kind === "done" ? run.summary : null;
  const nc = sum ? notChecked(sum.coverage) : null;
  const dropped = sum?.dropped.length ?? 0;
  const warn = !!nc && nc.n > 0 && !repeat;
  const gaps = part("nc");
  const how = part("how");
  const setup = part("setup");
  const read = part("read");
  const risk = part("risk");
  const qa = part("qa");
  const answered = review ? answeredQuestions(sum) : null;
  // The phase is part of the key, so the live region reads "Checking 9 findings…" when the check starts.
  const state = `${run.id}:${s.kind}:${s.kind === "running" ? (run.phase ?? "") : ""}`;
  const failedCheck = review && s.kind === "done" ? checkFailedText(run.summary) : null;
  const phases = review && s.kind === "done" ? phaseParts(run.summary) : [];
  const runs = runsText(run.summary);
  const look = secondLookText(run.summary);
  const more = whatElseText(run.summary);
  const tests = testPassText(run.summary);
  const unread = review ? unreadText(run.summary) : null;
  const unreadAt = unreadList(run.summary);
  const at = run.finishedAt ?? run.startedAt;
  // The log footer also shows the tokens. Here they stay in the hint.
  const tokens =
    s.kind === "done" && s.tokens !== null ? `. ${s.tokens.toLocaleString()} tokens in ${plural(run.usage?.turns ?? 0, "turn")}` : "";
  const time = (
    <Hint label={`${fullTime(at)}${tokens}`}>
      <time dateTime={new Date(at).toISOString()}>{agoLong(at, now)}</time>
    </Hint>
  );
  const hasGaps = !!nc && (nc.n > 0 || !!nc.design || dropped > 0);
  const ncButton = nc && hasGaps && (
    <Disc on={gaps.on} controls={gaps.id} warn={warn} onClick={gaps.flip}>
      {warn && <TriangleAlert aria-hidden className={icon} />}
      {nc.label}
    </Disc>
  );
  let lead: ReactNode;
  let rest: ReactNode = null;
  switch (s.kind) {
    case "running":
      lead = (
        <RunStatus state={state} quiet={!first}>
          <LoaderCircle aria-hidden className={cn(icon, "animate-spin")} />
          {runningText(run)}
        </RunStatus>
      );
      // The counters stay outside the live region, so a screen reader does not read each tick.
      rest = (
        <span>
          <Joined
            parts={[s.agents > 0 && plural(s.agents, "agent"), plural(s.calls, "tool call"), <Elapsed key="t" from={s.startedAt} />]}
          />
        </span>
      );
      break;
    case "done":
      lead = (
        <RunStatus state={state} quiet={!first}>
          <span className={review ? "font-semibold text-foreground" : undefined}>{s.result || "Done"}</span>
        </RunStatus>
      );
      rest =
        run.kind === "session" ? (
          <button id="session-answer-btn" type="button" className={linkish} onClick={() => onAnswer(run.id)}>
            Show the answer
          </button>
        ) : run.kind === "ask" ? (
          <>
            {answers.has(run.id) && (
              <button type="button" className={linkish} onClick={() => onAsk(run.id)}>
                Show the answer
              </button>
            )}
            {ncButton}
          </>
        ) : run.kind === "explain" ? (
          <>
            <button type="button" className={linkish} aria-keyshortcuts="w" onClick={onExplain}>
              Open the walkthrough
            </button>
            {ncButton}
          </>
        ) : (
          !review && ncButton
        );
      break;
    case "failed":
      lead = (
        <RunStatus state={state} quiet={!first} full>
          <Err>
            Failed. <LimitText text={s.text} profile={run.profile} onOpen={onSettings} />
          </Err>
        </RunStatus>
      );
      rest = s.raw && (
        <button type="button" className={linkish} onClick={() => onLog(run.id, true)}>
          <Braces aria-hidden className={icon} />
          Show raw output
        </button>
      );
      break;
    case "limit":
      lead = (
        <RunStatus state={state} quiet={!first} full>
          <Err>{limitText(meta.runner.name, s.text)}</Err>
        </RunStatus>
      );
      break;
    default:
      lead = (
        <RunStatus state={state} quiet={!first}>
          <CircleStop aria-hidden className={icon} />
          {s.calls === null ? "Cancelled" : `Cancelled after ${plural(s.calls, "tool call")}`}
        </RunStatus>
      );
  }
  const instructions = instructionsText(run);
  const skills = skillsText(run);
  const related = relatedWarnings(run);
  const tasks = run.tasks ?? [];
  const ids = tasks.map((t) => t.key).join(", ");
  const range = run.since?.incremental ? shortHash(run.since.head) : null;
  const risks = sum?.risks ?? [];
  // A run before prompt 2.9 has no finderRisks and keeps the old list.
  const riskLabel = risksLabel(sum);
  const files = sum?.coverage.read ?? [];
  const warnings = review && sum ? howLine(run, repeat) : [];
  const gapList = nc && (
    <>
      {nc.lines.length > 0 && (
        <ul aria-label="Not checked" className={revealList}>
          {nc.lines.map((x, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two gaps can have the same words.
            <li key={i} className={revealItem}>
              <TriangleAlert aria-hidden className={cn(icon, "mt-0.5 text-warn")} />
              <span>
                <Inline text={x} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {dropped > 0 && (
        <div>
          <Dropped run={run} meta={meta} />
        </div>
      )}
      <p className="m-0 text-xs text-muted-foreground">
        {repeat ? "A run above has the same gaps. " : ""}
        {nc.design && <LimitText text={`${nc.design} `} profile={run.profile} onOpen={onSettings} />}The Log shows each step.
      </p>
    </>
  );
  return (
    <li data-run-kind={run.kind} data-run-id={run.id} data-run-state={s.kind} className="grid gap-2.5">
      <div className="flex items-baseline gap-x-3">
        {/* Three groups: the state, its details, and what the run read. A long error takes its own line. */}
        <p className="m-0 flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1 [&>.rl-full]:basis-full">
          {!review && (
            <b className="font-semibold text-foreground">
              {KIND_LABEL[run.kind]}
              {s.kind === "done" && " done"}
            </b>
          )}
          {lead}
          {rest}
          <span className="min-w-0">
            <Joined
              parts={[
                run.kind === "session" ? (
                  <span key="session" className="[overflow-wrap:anywhere]">
                    {run.consult?.title ?? "Session without a title"}
                  </span>
                ) : (
                  `${run.profileName} profile`
                ),
                // What the run read: the commit or the range of a re-review.
                <span key="head">
                  <span className="sr-only">{range ? "Changes " : "Commit "}</span>
                  {range && (
                    <>
                      <Hash h={range} />
                      <span aria-hidden className="mx-1">
                        →
                      </span>
                      <span className="sr-only"> to </span>
                    </>
                  )}
                  <Hash h={shortHash(run.sourceHead)} />
                </span>,
                run.since && !run.since.incremental && (
                  <span key="full">
                    The run reviewed the full change, not only the commits since <Hash h={shortHash(run.since.head)} />
                  </span>
                ),
                row.stale,
                // Plan r3 Feature C: the run records its tasks at its start. A run from before Release 3 has no record.
                tasks.length > 0 && (
                  <span key="tasks" title={`Task text that this run read: ${ids}`}>
                    <span className="sr-only">{tasks.length > 1 ? "Tasks" : "Task"}: </span>
                    <code translate="no" className="font-mono text-foreground">
                      {ids}
                    </code>
                  </span>
                ),
                // docs/plans/review-v2/spec.md section 1.1: the time of each phase. Details also names their tokens.
                ...phases.map((p) => (
                  <span key={p} data-phase-time>
                    {p}
                  </span>
                )),
                s.kind !== "running" && time,
              ]}
            />
          </span>
        </p>
        <span className="flex shrink-0 items-center gap-3">
          {s.kind === "running" && (
            <button type="button" className={linkish} disabled={cancelling === run.id} onClick={() => onCancel(run.id)}>
              {cancelling === run.id ? "Cancelling…" : "Cancel"}
            </button>
          )}
          {againOffered(run, taskPr) && (
            <button type="button" className={linkish} disabled={starting[run.kind]} onClick={() => onAgain(run)}>
              {starting[run.kind] ? "Starting…" : "Start again"}
              <span className="sr-only"> the cancelled {KIND_LABEL[run.kind].toLowerCase()} run</span>
            </button>
          )}
          <button type="button" className={linkish} aria-expanded={setup.on} aria-controls={setup.id} onClick={setup.flip}>
            Details<span className="sr-only"> of the {KIND_LABEL[run.kind].toLowerCase()} run</span>
          </button>
          {/* R3: no tooltip, so the focus after a start does not leave one open. The help sheet names the key. */}
          <button
            id={first ? "runline-log" : undefined}
            type="button"
            className={linkish}
            aria-keyshortcuts={first ? "3" : undefined}
            onClick={() => onLog(run.id)}
          >
            <ScrollText aria-hidden className={icon} />
            Log<span className="sr-only"> of the {KIND_LABEL[run.kind].toLowerCase()} run</span>
          </button>
        </span>
      </div>
      {instructions?.notLoaded && (
        <p className="m-0 flex items-start gap-1.5 text-destructive" data-run-not-loaded>
          <CircleAlert aria-hidden className={cn(icon, "mt-0.5")} />
          {instructions.notLoaded}
        </p>
      )}
      {related.map((w) => (
        <p key={w} className="m-0 flex items-start gap-1.5 text-destructive" data-run-related>
          <CircleAlert aria-hidden className={cn(icon, "mt-0.5")} />
          {w}
        </p>
      ))}
      {failedCheck && (
        <p className="m-0 flex flex-wrap items-start gap-x-3 gap-y-1 font-semibold text-warn" data-check-failed>
          <span className="inline-flex items-start gap-1.5">
            <TriangleAlert aria-hidden className={cn(icon, "mt-0.5")} />
            {failedCheck}
          </span>
          <button type="button" className={linkish} onClick={() => onLog(run.id)}>
            <ScrollText aria-hidden className={icon} />
            Show log<span className="sr-only"> of the review run</span>
          </button>
        </p>
      )}
      {review && s.kind === "running" && (
        <p className="m-0 text-muted-foreground">Drafts show when the review ends. You can read and reply meanwhile.</p>
      )}
      {review && sum && (
        <>
          <p className="m-0 flex max-w-[68ch] items-start gap-2 text-[15.5px] leading-[1.45] tracking-[-0.005em] text-foreground">
            <AiAvatar meta={meta} />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <Inline text={sum.summary} />
            </span>
          </p>
          {row.ledger}
          {(row.refuted || hasGaps || answered || files.length > 0 || risks.length > 0 || riskLabel || warnings.length > 0) && (
            <div className="grid gap-1.5" data-run-how>
              <div>
                <Disc on={how.on} controls={how.id} onClick={how.flip}>
                  <span className="min-w-0">
                    <Dotted
                      parts={[
                        "How this review ran",
                        ...warnings.map((w) => (
                          <span key={w.text} className={w.warn ? "font-semibold text-warn" : undefined}>
                            {w === warnings.find((x) => x.warn) && (
                              <TriangleAlert aria-hidden className={cn(icon, "mr-1 inline align-[-2px]")} />
                            )}
                            {w.text}
                          </span>
                        )),
                      ]}
                    />
                  </span>
                </Disc>
              </div>
              <Reveal id={how.id} on={how.on}>
                {hasGaps && gapList}
                {row.refuted}
                {riskLabel ? (
                  <Part part={risk} label={riskLabel}>
                    {row.risks}
                  </Part>
                ) : (
                  risks.length > 0 && (
                    <Part part={risk} label={`Risk areas: ${risks.length}`}>
                      <ul className="m-0 list-disc pl-[18px]">
                        {risks.map((r) => (
                          <li key={r}>
                            <Inline text={r} />
                          </li>
                        ))}
                      </ul>
                    </Part>
                  )
                )}
                {answered && (
                  <div data-answered>
                    <Part part={qa} label={answered.label}>
                      <ul aria-label="Questions that the check answered" className={revealList}>
                        {answered.items.map((q, i) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: two questions can have the same words.
                          <li key={i} data-answered-item className="grid gap-1 border-b border-rule pb-2 last:border-b-0 last:pb-0">
                            <p className="m-0 text-sm [overflow-wrap:anywhere]">
                              <Inline text={q.text} />
                            </p>
                            <p className="m-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                              <span className="font-semibold">Answer:</span> <Inline text={q.answer} />
                            </p>
                          </li>
                        ))}
                      </ul>
                    </Part>
                  </div>
                )}
                {files.length > 0 && (
                  <Part part={read} label={`Read ${plural(files.length, "file")}`}>
                    <ul className={revealList}>
                      {files.map((f) => (
                        <li key={f} className={revealItem}>
                          <Check aria-hidden className={cn(icon, "mt-0.5 text-muted-foreground")} />
                          <span>
                            <Inline text={f} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Part>
                )}
              </Reveal>
            </div>
          )}
        </>
      )}
      {!review && nc && (
        <Reveal id={gaps.id} on={gaps.on}>
          {gapList}
        </Reveal>
      )}
      <Reveal id={setup.id} on={setup.on}>
        <ul className={revealList}>
          <li data-run-setup>
            <span className="text-muted-foreground">Model and effort:</span> {setupText(run, meta.runner.defaults)}
          </li>
          {run.setup && (
            <li data-run-own-setup>
              <span className="text-muted-foreground">Picked for this run only:</span> {ownSetupText(run.setup)}
            </li>
          )}
          {phases.length > 0 && (
            <li data-run-phases>
              <span className="text-muted-foreground">Steps:</span> {phaseParts(run.summary, true).join("; ")}
            </li>
          )}
          {runs && (
            <li data-run-twice>
              <span className="text-muted-foreground">Thorough review:</span> {runs}
            </li>
          )}
          {look && (
            <li data-run-second-look>
              <span className="text-muted-foreground">Second look:</span> {look}
            </li>
          )}
          {more && (
            <li data-run-what-else>
              <span className="text-muted-foreground">What else?</span> {more}
            </li>
          )}
          {tests && (
            <li data-run-test-pass>
              <span className="text-muted-foreground">Test pass:</span> {tests}
            </li>
          )}
          {unread && (
            <li data-run-unread>
              <span className="text-muted-foreground">Coverage:</span> {unread}
              {unreadAt.paths.length > 0 && (
                <ul aria-label="Changed files that no agent read" className="m-0 mt-1 grid list-none gap-0.5 p-0 [overflow-wrap:anywhere]">
                  {unreadAt.paths.map((p) => (
                    <li key={p}>
                      <button
                        type="button"
                        className={cn(linkish, "text-left font-mono text-xs")}
                        aria-label={`${p}. Open it in the Files diff.`}
                        onClick={() => onFile(p)}
                      >
                        {p}
                      </button>
                    </li>
                  ))}
                  {unreadAt.more > 0 && <li className="text-muted-foreground">{plural(unreadAt.more, "more file")} not listed.</li>}
                </ul>
              )}
            </li>
          )}
          {run.consult && (
            <li data-run-session className="[overflow-wrap:anywhere]">
              <span className="text-muted-foreground">Session:</span> {run.consult.title ?? "no title"}, {sizeText(run.consult.bytes)} of
              history, up to about {run.consult.tokens.toLocaleString()} tokens. It got {plural(run.consult.items, "review point")} (
              {sizeText(run.consult.textBytes)}).{run.consult.mode === "fix" && " Mode: judge and propose fixes."}
            </li>
          )}
          {instructions?.short && (
            <li title={`Project instructions of this run:\n${instructions.long}`} data-run-instructions>
              <span className="text-muted-foreground">Project instructions:</span> {instructions.short}
            </li>
          )}
          {s.kind === "done" && s.subagents && (
            <li data-run-subagents className="[overflow-wrap:anywhere]">
              <span className="text-muted-foreground">Subagents:</span> {s.subagents}
            </li>
          )}
          {skills && (
            <li data-run-skills>
              <span className="text-muted-foreground">Skills:</span> {skills}
            </li>
          )}
          <li>{row.context}</li>
          {run.note.trim() && (
            <li className="whitespace-pre-line [overflow-wrap:anywhere]">
              <span className="text-muted-foreground">Your note:</span> {run.note}
            </li>
          )}
        </ul>
      </Reveal>
    </li>
  );
}
