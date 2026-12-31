// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Log tab (docs/plans/review-v2/spec.md sections 6.7 and 6.12): the steps, newest first, with their commands, exit codes or time
// limits, the output tails folded (a running command shows its output so far), the saved patch, the commands that the runner ran and the commands that it asked to allow (section 6.21.6), and a
// link to the run log of each step with a run (RunLog.tsx). A send of the Tell box is one
// group "Your instructions" with its text, its result, and its steps inside (section 6.18.1). A run that left files in ./out lists
// them with Download (task-builder-v2.md section 7.6). The runs of one session of a part form one
// group (ps5-plan.md section 4.8).
import { CircleAlert, CircleCheck, CircleDashed, CircleMinus, LoaderCircle, ScrollText } from "lucide-react";
import { useRef } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TaskDto, TaskStepDto } from "../../shared/dto";
import { plural } from "../../shared/outcome";
import type { RunStatus } from "../../shared/run-log";
import { type CiLook, keptOutput, limitText, OUTPUT_TAIL, type ProposalDecision, type StepDetail } from "../../shared/task";
import { ClampText } from "../components/ClampText";
import { CopyButton, OutputFold } from "../lib/CopyButton";
import { testPassText } from "../review/model";
import { sizeText } from "../review/tasks";
import { DECIDED_TEXT, shellText } from "./allow";
import { ArgvLine } from "./CommandProposal";
import {
  CAUSED_TEXT,
  CI_CAUSE_TEXT,
  commentPr,
  isCi,
  isComments,
  type LogRow,
  logRows,
  lookOf,
  patchText,
  repoAskLine,
  type SendGroup,
  type SessionGroup,
  STEP_TEXT,
  type StepLook,
  sendResult,
  sessionNote,
  sessionRows,
  sessionRuns,
  sessionTitle,
  stepLook,
  unstarted,
} from "./model";

const KIND: Record<TaskStepDto["kind"], string> = {
  interview: "Questions",
  spec: "Plan",
  tests: "Tests",
  implement: "Code",
  check: "Checks",
  fix: "Fix",
  review: "Own review",
  commit: "Commit",
  push: "Push",
  pr: "Pull request",
  retarget: "New target",
  rebase: "Rebase",
  replan: "Plan again",
  question: "Question",
  spec_change: "Plan change",
  size: "Line limit",
  instruct: "Your instructions",
  update: "Update from the base",
  resolve: "Conflicts",
};
// find-commands.md section 2.7: item commands is a "Find the commands" search.
export const SPEC_ITEM = { check: "Plan check", repair: "Plan again after the check", commands: "Find the commands" } as const;

const ICON: Record<StepLook, { icon: typeof CircleCheck; className?: string }> = {
  ok: { icon: CircleCheck },
  failed: { icon: CircleAlert, className: "text-destructive" },
  expected: { icon: CircleCheck },
  before: { icon: CircleAlert, className: "text-warn" },
  running: { icon: LoaderCircle, className: "motion-safe:animate-spin" },
  waiting: { icon: CircleDashed },
  cancelled: { icon: CircleMinus },
  skipped: { icon: CircleMinus },
};

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);

export const stepId = (id: number) => `task-step-${id}`;

// onDiff: opens the Diff tab, absent while the part has no commit.
export function LogTab({
  t,
  runner,
  onRunLog,
  onDiff,
}: {
  t: TaskDto;
  runner: string;
  // pr: a run of a PR of the task, not of the task.
  onRunLog: (run: number, pr?: boolean) => void;
  onDiff?: () => void;
}) {
  if (!t.steps.length && !t.sorts.length) return <p className="m-0 text-sm text-muted-foreground">No step has run yet.</p>;
  return (
    <>
      {t.advice.length > 0 && (
        <SideRuns
          label="Second opinions, newest first"
          rows={t.advice.map((r) => ({ ...r, title: "Second opinion", result: ADVICE_RESULT[r.status] }))}
          onRunLog={onRunLog}
        />
      )}
      {t.sorts.length > 0 && (
        <SideRuns
          label="Sorts of the PR comments, newest first"
          rows={t.sorts.map((r) => ({
            ...r,
            title: `Sort of ${plural(r.threads, "comment")}${t.sorts.some((x) => x.prId !== r.prId || x.repo !== r.repo) ? ` of ${commentPr(r)}` : ""}`,
            result: SORT_RESULT[r.status],
          }))}
          onRunLog={(run) => onRunLog(run, true)}
        />
      )}
      <ol aria-label="Steps, newest first" className="m-0 grid list-none gap-2 p-0">
        {sessionRows(logRows(t.steps)).map((r) =>
          "rows" in r ? (
            <SessionRow key={`session-${firstId(r)}`} t={t} g={r} task={t.id} runner={runner} onRunLog={onRunLog} onDiff={onDiff} />
          ) : (
            <LogItem key={rowId(r)} r={r} task={t.id} runner={runner} onRunLog={onRunLog} onDiff={onDiff} />
          ),
        )}
      </ol>
    </>
  );
}

const RUN_LOOK: Record<RunStatus, StepLook> = {
  running: "running",
  completed: "ok",
  incomplete: "ok",
  failed: "failed",
  cancelled: "cancelled",
};
const ADVICE_RESULT: Record<RunStatus, string> = {
  running: "Judging the push-backs.",
  completed: "Gave its advice.",
  incomplete: "Gave its advice. It could not read everything.",
  failed: "Failed.",
  cancelled: "Stopped.",
};

const SORT_RESULT: Record<RunStatus, string> = {
  running: "Sorting the comments.",
  completed: "Sorted.",
  incomplete: "Sorted. The run could not read everything.",
  failed: "Failed.",
  cancelled: "Stopped.",
};

// The runs that are no steps of the task: the second opinions (pushback.md section 6.23.12) and the sorts of the PR comments
// (task-comments.md section 3.3). The run log shows the usage.
type SideRun = { run: number; status: RunStatus; startedAt: number; error: string | null; title: string; result: string };
function SideRuns({ label, rows, onRunLog }: { label: string; rows: SideRun[]; onRunLog: (run: number) => void }) {
  return (
    <ol aria-label={label} className="m-0 mb-2 grid list-none gap-2 p-0">
      {rows.map((r) => {
        const look = RUN_LOOK[r.status];
        const Icon = ICON[look].icon;
        return (
          <li
            key={r.run}
            data-task-item
            tabIndex={-1}
            className="grid gap-1.5 rounded-md border bg-card px-3 py-2 outline-offset-2 focus-visible:outline-2"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <Icon aria-hidden className={cn("size-4 shrink-0", ICON[look].className)} />
              <span className="font-semibold">{r.title}</span>
              <time dateTime={new Date(r.startedAt).toISOString()} className="text-xs text-muted-foreground">
                {new Date(r.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
              </time>
              <Button variant="ghost" size="xs" className="ml-auto" onClick={() => onRunLog(r.run)}>
                <ScrollText aria-hidden data-icon="inline-start" />
                Run log
              </Button>
            </div>
            <p className={cn("m-0 text-sm", r.status === "failed" ? "text-destructive" : "text-ink-2")}>
              {r.result}
              {r.status === "failed" && r.error ? ` ${r.error}` : ""}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

type RowProps = { task: number; runner: string; onRunLog: (run: number) => void; onDiff?: () => void };
const rowId = (r: LogRow) => ("send" in r ? r.send.id : r.step.id);
// The run that started the session stays the same while newer rows join, so the group keeps its key.
const firstId = (g: SessionGroup) => {
  const r = g.rows.at(-1);
  return r ? rowId(r) : g.part;
};

function LogItem({ r, task, runner, onRunLog, onDiff }: RowProps & { r: LogRow }) {
  if ("send" in r) return <SendRow g={r} task={task} runner={runner} onRunLog={onRunLog} onDiff={onDiff} />;
  return (
    <li
      id={stepId(r.step.id)}
      data-task-item
      tabIndex={-1}
      className="grid gap-1.5 rounded-md border bg-card px-3 py-2 outline-offset-2 focus-visible:outline-2"
    >
      <StepBody s={r.step} task={task} runner={runner} onRunLog={onRunLog} />
    </li>
  );
}

// ps5-plan.md section 4.8: the runs of one session of a part, newest first. The rows inside keep data-task-item, so the j and k keys
// reach each run and "See why" focuses its step.
function SessionRow({ t, g, ...props }: RowProps & { t: TaskDto; g: SessionGroup }) {
  const n = sessionRuns(g);
  return (
    <li data-session={g.part} className="grid gap-1.5">
      <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-semibold">{sessionTitle(t, g, props.runner)}</span>
        <span className="text-xs text-muted-foreground">{n === 1 ? "1 run" : `${n} runs`}</span>
      </p>
      <ol aria-label="Runs of this session, newest first" className="m-0 grid list-none gap-2 border-l-2 py-0.5 pl-3">
        {g.rows.map((r) => (
          <LogItem key={rowId(r)} r={r} {...props} />
        ))}
      </ol>
    </li>
  );
}

// spec.md section 6.18.1, Step history: the time, the text as plain text (3 lines, then "Show all"), the result, and the steps.
function SendRow({ g, task, runner, onRunLog, onDiff }: RowProps & { g: SendGroup }) {
  const s = g.send;
  const result = sendResult(g, runner);
  const comments = isComments(s);
  const ci = isCi(s) ? (s.detail.instruct?.ci?.result ?? null) : null;
  const end = s.detail.instruct?.result;
  const failed = end === "failed";
  const open = [s, ...g.steps].some((x) => x.state === "running" || x.state === "waiting");
  const look: StepLook =
    end === "stopped" ? "cancelled" : failed ? "failed" : end ? "ok" : unstarted(s) ? "waiting" : open ? "running" : stepLook(s);
  const Icon = ICON[look].icon;
  const at = new Date(s.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return (
    <li
      id={stepId(s.id)}
      data-task-item
      data-send={s.id}
      tabIndex={-1}
      className="grid gap-2 rounded-md border bg-card px-3 py-2 outline-offset-2 focus-visible:outline-2"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Icon aria-hidden className={cn("size-4 shrink-0", ICON[look].className)} />
        <span className="font-semibold">{comments ? "PR comments" : isCi(s) ? "Red build" : KIND.instruct}</span>
        <time dateTime={new Date(s.startedAt).toISOString()} className="text-xs text-muted-foreground">
          {at}
        </time>
        {s.run !== null && (
          <Button variant="ghost" size="xs" className="ml-auto" onClick={() => onRunLog(s.run as number)}>
            <ScrollText aria-hidden data-icon="inline-start" />
            Run log
          </Button>
        )}
      </div>
      <ClampText text={s.detail.instruct?.text ?? ""} />
      <p className={cn("m-0 text-sm", failed ? "text-destructive" : "text-ink-2")}>{result}</p>
      {/* ps6-ps7-plan.md section 5: the cause and the quote of a red-build run. A quote that the log does not hold has its note below. */}
      {ci && (
        <p data-ci-found={ci.found} className="m-0 text-xs text-ink-2 [overflow-wrap:anywhere]">
          Cause: {CI_CAUSE_TEXT[ci.cause]}. {runner} quotes:{" "}
          <code translate="no" className="font-mono text-foreground">
            {ci.quote}
          </code>
          {ci.found && " The app found this line in the log."}
        </p>
      )}
      {s.detail.notes
        .filter((n) => n !== result)
        .map((n) => (
          <p key={n} className="m-0 text-xs whitespace-pre-wrap text-ink-2">
            {n}
          </p>
        ))}
      {s.detail.out && <OutFiles out={s.detail.out} task={task} step={s.id} runner={runner} />}
      {g.steps.length > 0 && (
        <ol
          aria-label={
            comments
              ? "Steps of this comment run, newest first"
              : isCi(s)
                ? "Steps of this red-build run, newest first"
                : "Steps of these instructions, newest first"
          }
          className="m-0 grid list-none gap-1.5 border-l-2 py-0.5 pl-3"
        >
          {g.steps.map((x) => (
            <li key={x.id} id={stepId(x.id)} tabIndex={-1} className="grid gap-1.5 outline-offset-2 focus-visible:outline-2">
              <StepBody
                s={x}
                task={task}
                runner={runner}
                onRunLog={onRunLog}
                onDiff={x.kind === "commit" && x.item !== "restart" ? onDiff : undefined}
              />
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function StepBody({ s, task, runner, onRunLog, onDiff }: RowProps & { s: TaskStepDto }) {
  const look = stepLook(s);
  const st = ICON[look];
  const Icon = st.icon;
  const d = s.detail;
  const ms = s.endedAt === null ? null : s.endedAt - s.startedAt;
  const session = sessionNote(s);
  // part-session.md section 2.7: the critic is a quick review before the own review.
  const critic = s.kind === "review" && s.item === "critic";
  // spec.md section 6.22.9: the plan check run and its repair. find-commands.md section 2.7: the command search.
  const specItem = s.kind === "spec" && (s.item === "check" || s.item === "repair" || s.item === "commands") ? s.item : null;
  // fix-setup-checks.md section 7: the repair run is "Find a fix".
  const repair = s.kind === "fix" && s.item === "repair";
  const cause = lookOf(s);
  // get-commits.md section 5: the update that takes the commits of the task branch from the server.
  const theirs = s.kind === "update" && d.updateFrom === "branch";
  const branch = [...new Set(d.update?.repos.map((r) => r.base))].join(", ");
  const patch = d.patch ? patchText(d.patch, false) : null;
  const pass = s.testPass;
  // A change below the size limit gives no line here. The run log names the count.
  const tests = pass === "running" ? "Reading the changed tests…" : pass?.found === undefined ? null : testPassText({ testPass: pass });
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Icon aria-hidden className={cn("size-4 shrink-0", st.className)} />
        <span className="font-semibold">
          {critic
            ? "Quick review"
            : specItem
              ? SPEC_ITEM[specItem]
              : repair
                ? "Find a fix"
                : cause
                  ? "Cause of a red build"
                  : theirs
                    ? "Get their commits"
                    : KIND[s.kind]}
        </span>
        {s.item && !critic && !specItem && !repair && !cause && (
          <code translate="no" className="font-mono text-xs text-ink-2">
            {s.item}
          </code>
        )}
        <span className={cn("text-ink-2", look === "failed" && "text-destructive")}>{STEP_TEXT[look]}</span>
        {s.attempt > 1 && <span className="text-xs text-muted-foreground">try {s.attempt}</span>}
        {ms !== null && <span className="text-xs text-muted-foreground">{seconds(ms)}</span>}
        {(s.run !== null || onDiff) && (
          <span className="ml-auto flex gap-1">
            {onDiff && (
              <Button variant="ghost" size="xs" onClick={onDiff}>
                Show the diff
              </Button>
            )}
            {s.run !== null && (
              <Button variant="ghost" size="xs" onClick={() => onRunLog(s.run as number)}>
                <ScrollText aria-hidden data-icon="inline-start" />
                Run log
              </Button>
            )}
          </span>
        )}
      </div>
      {session && <p className="m-0 text-xs text-ink-2">{session}</p>}
      {theirs && (d.update?.result === "green" || d.update?.result === "red") && (
        <p className="m-0 text-xs text-ink-2 [overflow-wrap:anywhere]">
          {d.update?.undone ? `The new commits of ${branch} are out of the task again.` : `Got the new commits of ${branch}.`}
        </p>
      )}
      {repair && <RepairLines d={d} runner={runner} />}
      {cause && <LookLines look={cause} runner={runner} />}
      {d.baseline && (
        <p className="m-0 text-xs text-ink-2">
          The approved checks on the part base, before the first step of {runner}. The fix steps compare with this run while the app version
          and the setup commands stay the same.
        </p>
      )}
      {d.diffStat && (
        <p className="m-0 text-xs text-ink-2">
          {d.diffStat.files} {d.diffStat.files === 1 ? "file" : "files"}, +{d.diffStat.added} −{d.diffStat.removed}
        </p>
      )}
      {d.commands.map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: commands run in their stored order and never move.
        <CommandRow key={i} c={c} look={look} />
      ))}
      {d.shell && <ShellRows shell={d.shell} runner={runner} look={look} />}
      {d.out && <OutFiles out={d.out} task={task} step={s.id} runner={runner} />}
      {d.allowAsk && (
        <div className="grid gap-0.5 text-xs text-ink-2">
          <p className="m-0">{runner} asked to allow:</p>
          <ul aria-label={`Commands that ${runner} asked to allow`} className="m-0 grid list-none gap-0.5 p-0">
            {d.allowAsk.requests.map((r) => {
              const c = d.allowAsk?.decisions.find((x) => x.pattern === r.pattern)?.choice;
              return (
                <li key={r.pattern} data-allow-decision={c ?? "open"} className="[overflow-wrap:anywhere]">
                  <code translate="no" className="font-mono text-foreground">
                    {r.pattern}
                  </code>
                  :{" "}
                  <span className={cn(c === "refuse" && "font-medium text-destructive")}>
                    {c ? DECIDED_TEXT[c] : "waiting for your choice"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {d.repoAsk && (
        <div data-repo-ask={d.repoAsk.state} className="grid gap-0.5 text-xs text-ink-2 [overflow-wrap:anywhere]">
          <p className="m-0 text-foreground">{repoAskLine(d.repoAsk, runner)}</p>
          {d.repoAsk.why && (
            <p className="m-0">
              {runner}'s reason: {d.repoAsk.why}
            </p>
          )}
        </div>
      )}
      {d.findings.length > 0 && (
        <p className="m-0 text-xs text-ink-2">
          {d.findings.length} {d.findings.length === 1 ? "point" : "points"} in the review
        </p>
      )}
      {tests && <p className="m-0 text-xs text-ink-2">{tests}</p>}
      {d.deniedPaths.length > 0 && (
        <p className="m-0 text-xs text-ink-2">
          Files the app does not commit:{" "}
          <span translate="no" className="font-mono [overflow-wrap:anywhere]">
            {d.deniedPaths.join(", ")}
          </span>
        </p>
      )}
      {d.specChange && (
        <p className="m-0 text-xs text-ink-2">
          Changed plan files:{" "}
          <span translate="no" className="font-mono">
            {d.specChange.paths.join(", ")}
          </span>
        </p>
      )}
      {patch && (
        <p className="m-0 text-xs text-ink-2">
          {patch.lead}
          {patch.file && (
            <code translate="no" className="font-mono [overflow-wrap:anywhere]">
              {patch.file}
            </code>
          )}
          {patch.tail}
        </p>
      )}
      {d.notes.map((n) => (
        <p key={n} className="m-0 text-xs whitespace-pre-wrap text-ink-2">
          {n}
        </p>
      ))}
    </>
  );
}

// jenkins-logs.md section 2: the finding of a look at a red build, or why it failed.
function LookLines({ look, runner }: { look: CiLook; runner: string }) {
  const r = look.result;
  return (
    <div className="grid gap-0.5 text-xs text-ink-2 [overflow-wrap:anywhere]">
      <p className="m-0 text-foreground">
        {r ? `${CAUSED_TEXT(r.caused, look.build.name, runner)}: ${r.why}` : (look.error ?? look.build.name)}
      </p>
      {r?.lines.map((l) => (
        <code key={l} translate="no" className="font-mono text-foreground">
          {l}
        </code>
      ))}
      {look.target && <p className="m-0">{look.target}</p>}
    </div>
  );
}

// fix-setup-checks.md section 7: the cause and the quote of a repair run, and the summary of the run. The notes of the row show the
// backstop.
const CAUSE_TEXT = { env: "outside the code", code: "the change of this part" } as const;
function RepairLines({ d, runner }: { d: TaskStepDto["detail"]; runner: string }) {
  const cause = d.repair?.cause;
  return (
    <>
      {cause && (
        <p className="m-0 text-xs text-ink-2 [overflow-wrap:anywhere]">
          Cause: {CAUSE_TEXT[cause]}. {runner} quotes:{" "}
          <code translate="no" className="font-mono text-foreground">
            {d.repair?.quote}
          </code>
        </p>
      )}
      {d.summary && (
        <p className="m-0 text-xs whitespace-pre-wrap text-ink-2">
          {runner} says: {d.summary}
        </p>
      )}
      {d.proposals.length > 0 && (
        <div className="grid gap-1 text-xs text-ink-2">
          <p className="m-0">{runner} proposed:</p>
          <ul aria-label={`Command changes that ${runner} proposed`} className="m-0 grid list-none gap-1 p-0">
            {d.proposals.map((p, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the changes keep their order.
              <li key={i} data-proposal-decision={p.decision} className="grid gap-0.5">
                <span>
                  <span className="text-foreground">{p.name}</span> ({p.old ? p.kind : `new ${p.kind} command`}), time limit{" "}
                  {limitText(p.timeoutSec)}:{" "}
                  <span className={cn(p.decision === "approved" && "font-medium text-foreground")}>{DECISION_TEXT[p.decision]}</span>
                </span>
                <ArgvLine items={p.argv.map((text) => ({ text, change: false }))} side="new" />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
const DECISION_TEXT: Record<ProposalDecision, string> = {
  open: "waiting for your choice",
  approved: "approved",
  discarded: "discarded",
};

// One command of a check step, its output folded. A row of a step that ended while the command ran, such as at an app restart, shows
// "stopped".
function CommandRow({ c, look }: { c: StepDetail["commands"][number]; look: StepLook }) {
  const pre = useRef<HTMLPreElement>(null);
  const live = c.running && look === "running";
  return (
    <details data-command={live ? "running" : undefined} className="rounded-[5px] border bg-pane px-2 py-1 text-xs">
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-medium">{c.name}</span>
        <code translate="no" className="font-mono [overflow-wrap:anywhere] text-ink-2">
          {c.argv.join(" ")}
        </code>
        <span className={cn(!live && c.exit !== 0 && look !== "expected" && "font-semibold text-destructive")}>
          {live
            ? "running"
            : (c.notRun ??
              (c.timedOut && c.timeoutSec !== null
                ? `time limit ${limitText(c.timeoutSec)}`
                : c.exit === null
                  ? "stopped"
                  : `exit ${c.exit}`))}
        </span>
        <span className="text-muted-foreground">{seconds(c.ms)}</span>
        <CopyButton
          text={keptOutput(c)}
          select={pre}
          label={`Copy the output of ${c.name}`}
          title={`Copy the output. The app keeps only the last ${OUTPUT_TAIL / 1024} KB of it, and the first error lines before them.`}
        />
      </summary>
      <pre ref={pre} translate="no" className="m-0 mt-1 max-h-72 overflow-auto font-mono text-xs whitespace-pre-wrap">
        {keptOutput(c).trimEnd() || (live ? "(no output yet)" : "(no output)")}
      </pre>
    </details>
  );
}

// task-builder-v2.md section 7.6: the files that the run left in ./out, each with its Download link, and one line for the skipped ones.
function OutFiles({ out, task, step, runner }: { out: NonNullable<StepDetail["out"]>; task: number; step: number; runner: string }) {
  const n = out.skipped.length + out.more;
  return (
    <div data-step-out className="grid gap-0.5 text-xs">
      {out.files.length > 0 && (
        <>
          <p className="m-0 text-ink-2">Files from {runner}:</p>
          <ul aria-label={`Files from ${runner}`} className="m-0 grid list-none gap-0.5 p-0">
            {out.files.map((f, i) => (
              <li key={f.path} className="flex flex-wrap items-baseline gap-x-2">
                <code translate="no" className="min-w-0 font-mono [overflow-wrap:anywhere]">
                  {f.path}
                </code>
                <span className="text-muted-foreground">{sizeText(f.size)}</span>
                <a href={outRoute(task, step, i)} download className={buttonVariants({ variant: "link", size: "xs" })}>
                  Download<span className="sr-only"> {f.path}</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      {n > 0 && (
        <p className="m-0 text-ink-2 [overflow-wrap:anywhere]">
          Not kept: {out.skipped.map((x) => `${x.path} (${x.reason})`).join(", ")}
          {out.more > 0 && ` and ${out.more} more`}
        </p>
      )}
    </div>
  );
}

const outRoute = (task: number, step: number, n: number) => `/api/tasks/${task}/steps/${step}/out/${n}`;

// spec.md section 6.21.6: the mode of a runner step with the Bash tool, and the commands that the runner ran, folded, each with the end
// of its output. The list grows while the run goes on.
function ShellRows({ shell, runner, look }: { shell: NonNullable<StepDetail["shell"]>; runner: string; look: StepLook }) {
  const n = shell.commands.length;
  return (
    <div data-step-shell className="grid gap-1">
      <p className={cn("m-0 text-xs", shell.mode === "allowlist" ? "text-ink-2" : "font-medium text-warn")}>
        {shellText(shell.mode, shell.rules.length, shell.checks.length)}
        {shell.refused > 0 && `. Refused: ${shell.refused}`}
      </p>
      {n > 0 && (
        <details className="rounded-[5px] border bg-pane px-2 py-1 text-xs">
          <summary className="cursor-pointer font-medium">
            Commands {runner} ran ({n})
          </summary>
          <ol className="m-0 mt-1 grid list-none gap-1 p-0">
            {shell.commands.map((c, i) => {
              // A step that ended without its final detail, such as at an app restart, keeps a running command. It shows "stopped".
              const state = c.state === "running" && look !== "running" ? "stopped" : c.state;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the commands keep their run order and never move.
                <li key={i} data-shell-command={state} className="flex flex-wrap items-baseline gap-x-2">
                  <code translate="no" className="min-w-0 font-mono [overflow-wrap:anywhere]">
                    {c.command}
                  </code>
                  <span className={cn(state === "ok" || state === "running" ? "text-ink-2" : "font-semibold text-destructive")}>
                    {state}
                  </span>
                  {state !== "running" && <span className="text-muted-foreground">{seconds(c.ms)}</span>}
                  {c.output !== undefined && <OutputFold text={c.output} name={c.command} className="basis-full" />}
                </li>
              );
            })}
          </ol>
        </details>
      )}
    </div>
  );
}
