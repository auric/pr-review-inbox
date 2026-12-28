// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The plan approval (docs/plans/review-v2/spec.md sections 6.1, 6.4, 6.8, 6.12, and 6.16): the size with its one-line meaning and the
// rule lines, the tick of the PR grant (section 6.38), the branch (BranchSection.tsx), the repositories of a task with several (section 6.16.5), the approved commands, the
// commands that the runner may run (section 6.21.3), and the map check line. The header button "Approve the plan" submits this form. One
// dialog then holds the first-use warnings.
// PlanParts is the Plan tab: the contracts and risks, the plan check, and the app checks (section 6.22.9), then the parts with their state
// in plain words, the tasks with check marks, and the lines against the limit.
import { Check, Circle, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { MAX_TASK_ANSWER, type TaskDto, type TaskPlanInput } from "../../shared/dto";
import {
  BUILDS_AT_ONCE_CAP,
  BUILDS_AT_ONCE_DEFAULT,
  MAX_OPEN_CAP,
  PART_STATE_TEXT,
  type PLAN_REVIEWS,
  type PlanProblem,
  type StartMode,
  sizeRank,
  TASK_SIZES,
  type TaskCommand,
  type TaskSize,
} from "../../shared/task";
import type { PrRef } from "../lib/route";
import { STALE_LABEL, staleWhy } from "../pr/describe";
import { useSettings } from "../shell/data";
import { AllowEditor, type ShellAsk, ShellDialog, useShellNames } from "./AllowEditor";
import { allowDraftProblem, planAllow, planModeText } from "./allow";
import { BaseField, BranchSection } from "./BranchSection";
import { CommandsEditor } from "./CommandsEditor";
import { type CommandDraft, draftProblem, draftsToCommands, planNotes, problemField, splitArgv } from "./commands";
import { useBranchCheck } from "./data";
import { loadTaskDraft, saveTaskDraft } from "./drafts";
import {
  ACCESS_TEXT,
  type BranchPick,
  basePicks,
  branchApproval,
  checkLine,
  checkWaitText,
  codeParts,
  continuable,
  firstPick,
  firstStarts,
  foundBranch,
  inTask,
  listText,
  livePlan,
  mergedPr,
  ON_TOP,
  openPrs,
  otherChecksLine,
  partLabel,
  partRows,
  pickedPrefix,
  plannedTasks,
  prefixProblem,
  prName,
  problemPart,
  proposals,
  repairAnswer,
  repoName,
  reviewChoice,
  roleText,
  SEVERITY_WORD,
  SIZE_LINE,
  type StartPick,
  showRepos,
  stageBadge,
  startBranch,
  startCycle,
  startLabel,
  trackedKeys,
  withoutMain,
} from "./model";
import { keepPlanForm, loadPlanForm, type PlanForm } from "./plan-form";

export const PLAN_FORM = "task-plan";
type PlanReview = (typeof PLAN_REVIEWS)[number];
// spec.md section 6.36.1: the texts of the plan review choice.
const REVIEW_LINES: [PlanReview, string][] = [
  ["self", "I approve the plan myself. Colleagues review only the code PRs."],
  ["spec-pr", "Colleagues review the plan first, in a spec PR."],
];
const SIZE_RULES = "task-size-rules";

// Why the approval did not go out. field: the ID of the field that is wrong. null: the text names no field of the form. The Task view
// shows the text at "Approve the plan" too.
export type FormProblem = { text: string; field: string | null };
const COMMAND = "plan-cmd";
const ALLOW = "plan-allow";
const GRANT = "plan-grant";

// spec.md section 6.3: the build needs a test command to see red and green tests (loop.ts NO_TEST).
export function planProblem(t: TaskDto, drafts: readonly CommandDraft[], picked: ReadonlySet<string>): FormProblem | null {
  const plan = t.plan;
  if (!plan) return { text: "The plan is not ready yet.", field: null };
  const picks = drafts.filter((d) => picked.has(d.id));
  for (const d of picks) {
    const why = draftProblem(d, picks);
    if (why)
      return {
        text: `Fix the command ${d.name.trim() || "without a name"} first. ${why}`,
        field: `${COMMAND}-${d.id}-${problemField(d, why)}`,
      };
  }
  // task-builder-v2.md section 6.1: the server refuses a picked command whose program it does not find here.
  const lost = picks.find((d) => {
    const c = plan.commands.find((x) => x.id === d.id);
    const r = splitArgv(d.line);
    return c && (c.local === "missing" || c.local === "refused") && "argv" in r && r.argv[0] === c.argv[0];
  });
  if (lost)
    return {
      text: `${lost.name.trim()} cannot run on this computer. Untick it, or change the command.`,
      field: `${COMMAND}-${lost.id}-line`,
    };
  if (!picks.some((c) => c.kind === "test")) {
    const row = drafts.find((d) => d.kind === "test");
    return {
      text: "Pick at least one test command. The build runs it to see failing and passing tests.",
      field: row ? `${COMMAND}-${row.id}-run` : `${COMMAND}-add`,
    };
  }
  return null;
}

// A picked command goes as its ID when the user did not change it, else as the whole edited command.
const sameCommand = (a: TaskCommand, b: TaskCommand) =>
  a.name === b.name && a.kind === b.kind && a.timeoutSec === b.timeoutSec && JSON.stringify(a.argv) === JSON.stringify(b.argv);

// The branch picks per task. A base change writes the plan again, and this screen comes back with the picks.
const branchPicks = new Map<number, BranchPick>();

// onProblem: null after a change of the form, so no old problem stays. The focus goes to the field.
type Problems = { problem: FormProblem | null; onProblem: (p: FormProblem | null) => void };
export const showProblem = (p: FormProblem, onProblem: Problems["onProblem"]) => {
  onProblem(p);
  if (p.field) document.getElementById(p.field)?.focus();
};

// The problem again at its field, because the button can be out of view there. The line at the button is the alert.
function ProblemAt({ problem, start }: { problem: FormProblem | null; start: string }) {
  return problem?.field?.startsWith(start) ? (
    <p data-plan-problem className="m-0 text-sm text-destructive">
      {problem.text}
    </p>
  ) : null;
}

// The form of the approval, kept while the user looks at another task or PR (plan-form.ts). set merges its change into the newest form,
// so two changes in one event both stay.
function usePlanForm(t: TaskDto, onProblem: Problems["onProblem"]): [PlanForm, (change: (f: PlanForm) => Partial<PlanForm>) => void] {
  const [form, setForm] = useState(() => loadPlanForm(t));
  const newest = useRef(form);
  return [
    form,
    (change) => {
      onProblem(null);
      newest.current = { ...newest.current, ...change(newest.current) };
      keepPlanForm(t, newest.current);
      setForm(newest.current);
    },
  ];
}

export function PlanApproval(
  props: Problems & {
    t: TaskDto;
    runner: string;
    busy: boolean;
    onSize: (size: TaskSize) => void;
    onApprove: (input: Omit<TaskPlanInput, "version">) => void;
    // taskRepo: absent for the main repository.
    onBase: (branch: string, taskRepo?: number) => Promise<unknown>;
    onRepo: (taskRepo: number, add: boolean) => void;
    // spec.md section 6.20.5, a task with sub-tasks: the tracker name, the move dialog of a merged PR, and the reason that keeps
    // "Approve the plan" disabled (null: it can approve).
    tracker?: string;
    onMove?: (issue: { key: string; status: string | null }) => void;
    onHold?: (reason: string | null) => void;
    // "Change the limit" next to the rule lines, when the line rule sets the minimum.
    limit?: ReactNode;
  },
) {
  const { t, runner, problem, onProblem } = props;
  const names = useShellNames();
  const plan = t.plan;
  // spec.md section 6.22.9: the lines under the missing map line.
  const checked = checkLine(t, runner);
  const others = otherChecksLine(t);
  const several = showRepos(t);
  const sub = t.subtasks !== null;
  const [form, set] = usePlanForm(t, onProblem);
  const { starts, track, maxOpen, builds, picked, drafts, allowPicked, allowDrafts, review, autoOpen } = form;
  const pickless = (t.subtasks ?? []).find((x) => x.category !== "done" && openPrs(x).length > 1 && track[x.key] === undefined);
  const hold = sub ? (pickless ? `Pick the PR that the app tracks for ${pickless.key}.` : startCycle(starts, livePlan(t))) : null;
  const onHold = props.onHold;
  useEffect(() => onHold?.(hold), [hold, onHold]);
  const [ask, setAsk] = useState<ShellAsk | null>(null);
  const settings = useSettings();
  const prefixes = settings.data?.taskBranchPrefixes;
  // null: no pick yet, so the first chip.
  const [own, setOwn] = useState<BranchPick | null>(() => branchPicks.get(t.id) ?? null);
  const pick = own ?? (prefixes ? firstPick(t.settings.branchPrefix, prefixes) : null);
  const setPick = (p: BranchPick) => {
    onProblem(null);
    branchPicks.set(t.id, p);
    setOwn(p);
  };
  const prefix = pick && pickedPrefix(pick);
  const check = useBranchCheck(t.id, prefix !== null && prefixProblem(prefix) === null ? prefix : null);
  if (!plan) return null;
  const size = t.size ?? plan.proposed;
  const ticked = (s: ReadonlySet<string>, id: string, on: boolean) => {
    const n = new Set(s);
    if (on) n.add(id);
    else n.delete(id);
    return n;
  };
  const picks = drafts.filter((c) => picked.has(c.id));
  const saved = new Set(plan.commands.filter((c) => c.saved).map((c) => c.id));
  const local = new Map(plan.commands.map((c) => [c.id, { argv0: c.argv[0] as string, local: c.local }]));
  const unused = new Set(plan.commands.filter((c) => c.unused).map((c) => c.id));
  // find-commands.md section 2.7: each saved row that is not ticked stays in the defaults only.
  const notes = planNotes(drafts, picked, saved, unused, runner);
  const allowSaved = new Set(plan.allow.filter((a) => a.saved).map((a) => a.id));
  return (
    <form
      id={PLAN_FORM}
      aria-label="Plan approval"
      className="grid max-w-[72ch] gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        // No pick: Settings did not load, and the server takes the first prefix of Settings > Tasks.
        const branch = pick ? branchApproval(pick, check) : null;
        if (branch && "problem" in branch)
          return showProblem({ text: branch.problem, field: pick?.chip === null ? "task-prefix" : "task-prefix-chip" }, onProblem);
        const bad = allowDrafts.find((d) => allowPicked.has(d.id) && !allowSaved.has(d.id) && allowDraftProblem(d, allowDrafts));
        const p =
          (hold ? { text: hold, field: null } : null) ??
          planProblem(t, drafts, picked) ??
          (bad
            ? {
                text: `Fix the pattern ${bad.pattern.trim() || "without text"} first. ${allowDraftProblem(bad, allowDrafts)}`,
                field: `${ALLOW}-${bad.id}-pattern`,
              }
            : null) ??
          (sub ? (maxOpenProblem(maxOpen) ?? buildsProblem(builds)) : null);
        if (p) return showProblem(p, onProblem);
        onProblem(null);
        const commands = (draftsToCommands(picks) ?? []).map((c) => {
          const offered = plan.commands.find((o) => o.id === c.id);
          return offered && sameCommand(offered, c) ? c.id : c;
        });
        const shell = planAllow(plan, allowDrafts, allowPicked);
        const approve = (shellWarning: boolean) =>
          props.onApprove({
            size: sub ? "small" : size,
            ...(reviewChoice(t, size) && { review }),
            commands,
            ...(plan.warning && { warning: true }),
            allow: shell.allow,
            ...(shellWarning && { shellWarning: true }),
            autoOpen: plan.grant !== null && autoOpen,
            ...branch,
            ...(several && { bases: basePicks(t) }),
            ...(sub && {
              subtasks: {
                parts: starts.map((x) => ({ ...x, after: x.start === "base" ? null : x.after })),
                track: Object.entries(track).map(([key, pr]) => ({ key, pr })),
                maxOpen: Number(maxOpen),
                buildsAtOnce: Number(builds),
              },
            }),
          });
        // One confirm for both first-use warnings (spec.md sections 6.3 and 6.21.3): the app commands and the first patterns.
        if (plan.warning)
          setAsk({ kind: "build", commands: picks.map((c) => c.line), patterns: shell.warning, run: () => approve(shell.warning) });
        else if (shell.warning) setAsk({ kind: "warning", run: () => approve(true) });
        else approve(false);
      }}
    >
      {plan.grant && (
        <GrantBox
          runner={runner}
          reviewers={plan.grant.reviewers}
          spec={reviewChoice(t, size) && review === "spec-pr"}
          on={autoOpen}
          disabled={props.busy}
          onChange={(on) => set(() => ({ autoOpen: on }))}
        />
      )}
      {sub && (
        <SubtaskPlan
          t={t}
          runner={runner}
          tracker={props.tracker ?? ""}
          prefix={prefix && prefixProblem(prefix) === null ? prefix : null}
          starts={starts}
          track={track}
          maxOpen={maxOpen}
          builds={builds}
          hold={hold}
          onStarts={(starts) => set(() => ({ starts }))}
          onTrack={(key, pr) => set((f) => ({ track: { ...f.track, [key]: pr } }))}
          onMaxOpen={(maxOpen) => set(() => ({ maxOpen }))}
          onBuilds={(builds) => set(() => ({ builds }))}
          onMove={props.onMove}
        />
      )}
      <FieldSet className={cn("gap-1.5", sub && "hidden")}>
        <FieldLegend className="text-sm font-semibold">Size</FieldLegend>
        <p className="m-0 text-sm text-ink-2">
          {runner} proposes: {plan.proposed}.
        </p>
        {plan.rules.length > 0 && (
          <div id={SIZE_RULES} className="grid gap-1.5">
            {plan.minimum === "large" && <p className="m-0 text-sm font-medium">Only large fits.</p>}
            {plan.rules.map((r) => (
              <p key={r} className="m-0 text-sm text-ink-2">
                {r}
              </p>
            ))}
          </div>
        )}
        {props.limit}
        {TASK_SIZES.map((s) => {
          const low = sizeRank(s) < sizeRank(plan.minimum);
          return (
            <label
              key={s}
              className={cn(
                "-mx-1.5 grid min-h-6 grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-[5px] px-1.5 py-1",
                low ? "cursor-default opacity-60" : "cursor-pointer hover:bg-hover",
              )}
            >
              <input
                id={`task-size-${s}`}
                type="radio"
                name="task-size"
                checked={size === s}
                disabled={low || props.busy}
                aria-describedby={low ? SIZE_RULES : undefined}
                className="m-0 mt-[3px] size-4 accent-foreground"
                onChange={() => props.onSize(s)}
              />
              <span className="text-sm">{SIZE_LINE[s]}</span>
            </label>
          );
        })}
        {reviewChoice(t, size) && (
          <FieldSet className="ml-6 gap-1">
            <FieldLegend className="text-sm font-medium">Plan review</FieldLegend>
            {REVIEW_LINES.map(([value, text]) => (
              <label
                key={value}
                className="-mx-1.5 grid min-h-6 cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-[5px] px-1.5 py-1 hover:bg-hover"
              >
                <input
                  type="radio"
                  name="task-review"
                  value={value}
                  checked={review === value}
                  disabled={props.busy}
                  className="m-0 mt-[3px] size-4 accent-foreground"
                  onChange={() => set(() => ({ review: value }))}
                />
                <span className="text-sm">{text}</span>
              </label>
            ))}
          </FieldSet>
        )}
      </FieldSet>
      <BranchSection
        t={t}
        size={size}
        prefixes={prefixes}
        error={settings.error}
        pick={pick}
        check={check}
        onPick={setPick}
        onBase={(branch) => props.onBase(branch)}
        base={!several}
        // spec-pr-path.md section 4.1: the server names the branches of a spec PR plan from the prefix (subtasks.ts specParts).
        chipsOnly={sub || size === "large" || (size === "medium" && review === "spec-pr")}
      />
      {/* BranchSection shows the problem of a typed prefix and of a taken name itself. */}
      {pick?.chip === null && !pick.other && <ProblemAt problem={problem} start="task-prefix" />}
      {several && <RepoSection t={t} runner={runner} busy={props.busy} onBase={props.onBase} onRepo={props.onRepo} />}
      {plan.missing > 0 && (
        <p className="m-0 text-sm text-ink-2">
          {plan.missing === 1 ? "1 map line names code that does not exist." : `${plan.missing} map lines name code that does not exist.`}{" "}
          The Spec tab marks them.
        </p>
      )}
      {checked && (
        <p data-plan-check className="m-0 text-sm text-ink-2">
          {checked}
        </p>
      )}
      {others && <p className="m-0 text-sm text-ink-2">{others}</p>}
      <FieldSet className="gap-1.5">
        <FieldLegend className="text-sm font-semibold">Commands that the app runs after each step</FieldLegend>
        <FieldDescription className="text-sm">
          The ticked commands run for this task only. A new command also joins the list for new tasks of {t.project}/{t.repo}. An unticked
          command stays in that list.
        </FieldDescription>
        {plan.commands.length === 0 && (
          <p className="m-0 text-sm text-ink-2">The plan names no command. Add a test command, or ask for a plan with one.</p>
        )}
        <ProblemAt problem={problem} start={COMMAND} />
        <CommandsEditor
          idPrefix={COMMAND}
          drafts={drafts}
          onChange={(next) => set(() => ({ drafts: next }))}
          picked={picked}
          onPick={(id, on) => set((f) => ({ picked: ticked(f.picked, id, on) }))}
          saved={saved}
          local={local}
          notes={notes}
          newPrefix="new-u"
          runner={runner}
        />
      </FieldSet>
      <FieldSet data-plan-allow className="gap-1.5">
        <FieldLegend className="text-sm font-semibold">Commands {runner} may run</FieldLegend>
        <p className="m-0 text-sm text-ink-2">
          {plan.allow.some((a) => !a.saved)
            ? `${runner} proposes these commands for the steps to run themselves. Each ticked pattern joins the list of the repository.`
            : `${runner} proposes no command for the steps to run themselves. A pattern that you add joins the list of the repository.`}
        </p>
        {t.shell.mode !== "allowlist" && (
          <p className="m-0 flex items-start gap-1.5 text-sm font-medium text-warn">
            <TriangleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />
            {planModeText(t.shell.mode, names)}
          </p>
        )}
        <ProblemAt problem={problem} start={ALLOW} />
        <AllowEditor
          idPrefix={ALLOW}
          drafts={allowDrafts}
          onChange={(next) => set(() => ({ allowDrafts: next }))}
          picked={allowPicked}
          onPick={(id, on) => set((f) => ({ allowPicked: ticked(f.allowPicked, id, on) }))}
          saved={allowSaved}
          newPrefix="new-u"
        />
      </FieldSet>
      <ShellDialog ask={ask} onClose={() => setAsk(null)} />
    </form>
  );
}

// spec.md section 6.38: the tick of the PR grant. It stands first, near "Approve the plan", because the user gives a consent here.
function GrantBox(props: {
  runner: string;
  reviewers: NonNullable<NonNullable<TaskDto["plan"]>["grant"]>["reviewers"];
  spec: boolean;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const none = props.reviewers.filter((r) => !r.logins.length).map((r) => `${r.project}/${r.repo}`);
  return (
    <div data-plan-grant className="grid gap-1.5 rounded-md border bg-card px-4 py-3">
      <label className="flex min-h-6 cursor-pointer items-center gap-2 text-sm font-semibold">
        <input
          id={GRANT}
          type="checkbox"
          checked={props.on}
          disabled={props.disabled}
          aria-describedby={`${GRANT}-help`}
          className="m-0 size-4 accent-foreground"
          onChange={(e) => props.onChange(e.currentTarget.checked)}
        />
        Open the PRs when they are ready
      </label>
      <div id={`${GRANT}-help`} className="grid gap-1 pl-6 text-sm text-ink-2 [overflow-wrap:anywhere]">
        <p className="m-0">
          The app pushes each part and opens its first PRs without another click, after the checks and its own review pass.{" "}
          {props.spec && "The spec PR opens first, without checks and without an own review. "}
          The title and the text come from {props.runner}.{" "}
          <span className="font-medium text-foreground">A PR can go out with a text that you did not read.</span>
        </p>
        <p className="m-0">
          {props.reviewers.filter((r) => r.logins.length > 0).map((r) => `Reviewers in ${r.project}/${r.repo}: ${r.logins.join(", ")}. `)}
          {none.length > 0 && `No reviewers in ${listText(none)}.`}
        </p>
        <p className="m-0">
          Sometimes a PR still waits for your click. The task then says why. The button "Stop opening PRs by itself" on the task page turns
          the tick off.
        </p>
      </div>
    </div>
  );
}

// spec.md section 6.20.14: the approval of the changed plan of "Add to plan". It shows the new sub-tasks only. A new part can start
// on a part of the approved plan. The header button "Approve the changed plan" submits this form.
export function AddApproval(
  props: Problems & {
    t: TaskDto;
    runner: string;
    tracker: string;
    onApprove: (input: Omit<TaskPlanInput, "version">) => void;
    onHold?: (reason: string | null) => void;
  },
) {
  const { t, onProblem } = props;
  const [{ starts, track, maxOpen, builds }, set] = usePlanForm(t, onProblem);
  const keys = new Set((t.subtasks ?? []).filter((s) => s.added !== null && s.removed === null && !s.parts.length).map((s) => s.key));
  const pickless = (t.subtasks ?? []).find((x) => keys.has(x.key) && openPrs(x).length > 1 && track[x.key] === undefined);
  const hold = pickless ? `Pick the PR that the app tracks for ${pickless.key}.` : startCycle(starts, livePlan(t));
  const onHold = props.onHold;
  useEffect(() => onHold?.(hold), [hold, onHold]);
  const outside = codeParts(t)
    .filter((p) => p.state !== "abandoned" && p.keys[0])
    .map((p) => ({ value: p.keys[0] as string, label: `${partLabel(t, p)} (approved plan)` }));
  const prefix = t.settings.branchPrefix ?? null;
  return (
    <form
      id={PLAN_FORM}
      aria-label="Changed plan approval"
      className="grid max-w-[72ch] gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        const p = (hold ? { text: hold, field: null } : null) ?? maxOpenProblem(maxOpen) ?? buildsProblem(builds);
        if (p) return showProblem(p, onProblem);
        onProblem(null);
        props.onApprove({
          size: "small",
          commands: [],
          subtasks: {
            parts: starts.map((x) => ({ ...x, after: x.start === "base" ? null : x.after })),
            track: Object.entries(track).map(([key, pr]) => ({ key, pr })),
            maxOpen: Number(maxOpen),
            buildsAtOnce: Number(builds),
          },
        });
      }}
    >
      <p className="m-0 text-sm text-ink-2">The parts of the approved plan stay as they are. The approval itself pushes nothing.</p>
      {t.settings.autoOpen && (
        <p className="m-0 text-sm text-ink-2">The app opens the PRs of the new parts by itself when they are ready.</p>
      )}
      <SubtaskPlan
        t={t}
        runner={props.runner}
        tracker={props.tracker}
        prefix={prefix && prefixProblem(prefix) === null ? prefix : null}
        starts={starts}
        track={track}
        maxOpen={maxOpen}
        builds={builds}
        hold={hold}
        only={keys}
        outside={outside}
        onStarts={(starts) => set(() => ({ starts }))}
        onTrack={(key, pr) => set((f) => ({ track: { ...f.track, [key]: pr } }))}
        onMaxOpen={(maxOpen) => set(() => ({ maxOpen }))}
        onBuilds={(builds) => set(() => ({ builds }))}
      />
    </form>
  );
}

// spec.md section 6.20.5: "Open PRs at once" takes a whole number from 1 to MAX_OPEN_CAP.
function maxOpenProblem(text: string): FormProblem | null {
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= MAX_OPEN_CAP
    ? null
    : { text: `Type a number from 1 to ${MAX_OPEN_CAP} for open PRs at once.`, field: "plan-max-open" };
}

// spec.md section 6.20.6: "Parts that build at once" takes a whole number from 1 to BUILDS_AT_ONCE_CAP.
function buildsProblem(text: string): FormProblem | null {
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= BUILDS_AT_ONCE_CAP
    ? null
    : { text: `Type a number from 1 to ${BUILDS_AT_ONCE_CAP} for parts that build at once.`, field: "plan-builds" };
}

const rowBox = "grid gap-1 rounded-md border bg-card px-3 py-2.5";
const select = "h-8 rounded-md border border-input bg-pane px-2 text-sm";

// spec.md section 6.20.5: the section "Sub-tasks" of the plan screen, one row per sub-task in tracker order. A plan part has its
// "Starts" selects, the reason of the runner, and its branch. A tracked PR, a done sub-task, and a merged PR say what the app does.
function SubtaskPlan(props: {
  t: TaskDto;
  runner: string;
  tracker: string;
  prefix: string | null;
  starts: StartPick[];
  track: Record<string, number>;
  maxOpen: string;
  builds: string;
  hold: string | null;
  onStarts: (s: StartPick[]) => void;
  onTrack: (key: string, pr: number) => void;
  onMaxOpen: (v: string) => void;
  onBuilds: (v: string) => void;
  onMove?: (issue: { key: string; status: string | null }) => void;
  // spec.md section 6.20.14, the changed plan: only the new sub-tasks, and the parts of the approved plan that a new part can start on.
  only?: ReadonlySet<string>;
  outside?: { value: string; label: string }[];
}) {
  const { t, runner, tracker } = props;
  const plan = t.plan;
  const live = livePlan(t);
  const tracked = trackedKeys(t);
  const set = (n: number, change: Partial<StartPick>) => props.onStarts(props.starts.map((x) => (x.n === n ? { ...x, ...change } : x)));
  // The other rows that a part can start on: the other plan parts and the tracked PRs.
  const others = (n: number) => [
    ...live.filter((x) => x.n !== n).map((x) => ({ value: String(x.n), label: startLabel(x, live) })),
    ...(props.outside ?? tracked.map((k) => ({ value: k, label: `${k} (its open PR)` }))),
  ];
  const shown = new Set<number>();
  const rows = (t.subtasks ?? []).flatMap((s) => {
    if (props.only && !props.only.has(s.key)) return [];
    const own = live.filter((x) => x.keys[0] === s.key && !shown.has(x.n));
    for (const x of own) shown.add(x.n);
    const prs = openPrs(s);
    const merged = mergedPr(s);
    const head = (
      <p className="m-0 text-sm">
        <span translate="no" className="font-mono font-semibold">
          {s.key}
        </span>{" "}
        <span className="font-semibold [overflow-wrap:anywhere]">{s.summary}</span>
        <span className="text-ink-2">
          {" "}
          · {tracker}: {s.status ?? "not known"}
        </span>
      </p>
    );
    const note = (text: ReactNode) => [
      <li key={s.key} data-plan-row={s.key} className={rowBox}>
        {head}
        <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-ink-2">{text}</p>
      </li>,
    ];
    if (s.category === "done" && !prs.length) return note(`Done in ${tracker}. The app skips it.`);
    if (prs.length === 1)
      return note(
        <span>
          In review outside the app: PR #{prs[0]?.pr} from{" "}
          <span translate="no" className="font-mono text-xs">
            {prs[0]?.branch}
          </span>
          . The app tracks it.
        </span>,
      );
    if (prs.length > 1)
      return [
        <li key={s.key} data-plan-row={s.key} className={rowBox}>
          {head}
          <FieldSet className="gap-1">
            <FieldLegend className="text-sm text-ink-2">Pick the PR that the app tracks for {s.key}.</FieldLegend>
            {prs.map((f) => (
              <label
                key={f.pr}
                className="-mx-1.5 flex min-h-6 cursor-pointer items-center gap-2 rounded-[5px] px-1.5 py-1 text-sm hover:bg-hover"
              >
                <input
                  type="radio"
                  name={`track-${s.key}`}
                  checked={props.track[s.key] === f.pr}
                  className="m-0 size-4 accent-foreground"
                  onChange={() => props.onTrack(s.key, f.pr)}
                />
                <span className="[overflow-wrap:anywhere]">
                  PR #{f.pr} from{" "}
                  <span translate="no" className="font-mono text-xs">
                    {f.branch}
                  </span>
                  : {f.title}
                </span>
              </label>
            ))}
          </FieldSet>
        </li>,
      ];
    if (merged && s.category !== "done" && !own.length)
      return note(
        <>
          <span>
            Merged as PR #{merged.pr}. {tracker} says {s.status ?? "an unknown status"}.
          </span>
          {props.onMove && (
            <Button type="button" variant="outline" size="sm" onClick={() => props.onMove?.({ key: s.key, status: s.status })}>
              Move in {tracker}
            </Button>
          )}
        </>,
      );
    if (!own.length) return note(`${runner} planned no PR for ${s.key}.`);
    return own.map((x) => {
      const pick = props.starts.find((p) => p.n === x.n) ?? { n: x.n, start: x.start, after: x.after };
      const choices = others(x.n);
      const id = `plan-start-${x.n}`;
      const label = startLabel(x, live);
      const branch = foundBranch(s);
      const can = branch !== null && props.prefix !== null && continuable(props.prefix, s.key, branch.name);
      const planned = props.prefix ? startBranch(props.prefix, x, live, s.summary) : null;
      const twins = live.filter((y) => y.keys[0] === s.key).length;
      return (
        <li key={`${s.key}-${x.n}`} data-plan-row={label} className="grid gap-2 rounded-md border bg-card px-3 py-2.5">
          {head}
          <p className="m-0 text-sm text-ink-2">
            {x.keys.length > 1 ? `${x.keys.join(" and ")} in one PR. ` : twins > 1 ? `${label}: ${s.key} in ${twins} PRs. ` : ""}
            {x.title}
            {x.lines !== null && ` · about ${x.lines} lines`}
          </p>
          <div className="flex flex-wrap items-end gap-2 text-sm">
            <div className="grid gap-1">
              <label htmlFor={id} className="text-ink-2">
                Starts
              </label>
              <select
                id={id}
                name={id}
                className={select}
                value={pick.start}
                onChange={(e) => {
                  const start = e.target.value as StartMode;
                  set(x.n, { start, after: start === "base" ? null : (pick.after ?? choices[0]?.value ?? null) });
                }}
              >
                <option value="base">From {t.targetBranch}</option>
                <option value={ON_TOP} disabled={!choices.length}>
                  On top of another sub-task
                </option>
                <option value="merge" disabled={!choices.length}>
                  After another sub-task merges
                </option>
              </select>
            </div>
            {pick.start !== "base" && (
              <div className="grid gap-1">
                <label htmlFor={`${id}-after`} className="text-ink-2">
                  {pick.start === ON_TOP ? "On top of" : "After the merge of"}
                </label>
                <select
                  id={`${id}-after`}
                  name={`${id}-after`}
                  className={select}
                  value={pick.after ?? ""}
                  onChange={(e) => set(x.n, { after: e.target.value })}
                >
                  {choices.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {x.reason && (
            <p className="m-0 text-sm text-ink-2">
              {runner}: {x.reason}
            </p>
          )}
          {branch && !can ? (
            <p className="m-0 text-xs text-ink-2 [overflow-wrap:anywhere]">
              The app found{" "}
              <span translate="no" className="font-mono">
                {branch.name}
              </span>{" "}
              and starts a new branch. The app pushes only to names like{" "}
              <span translate="no" className="font-mono">
                {props.prefix ?? ""}
                {s.key}-…
              </span>
            </p>
          ) : branch ? (
            <FieldSet className="gap-0.5">
              <FieldLegend className="text-xs text-ink-2">Branch</FieldLegend>
              {(["continue", "new"] as const).map((v) => (
                <label key={v} className="flex min-h-6 cursor-pointer items-center gap-2 text-sm [overflow-wrap:anywhere]">
                  <input
                    type="radio"
                    name={`plan-existing-${x.n}`}
                    checked={(pick.existing ?? "continue") === v}
                    className="m-0 size-4 accent-foreground"
                    onChange={() => set(x.n, { existing: v })}
                  />
                  {v === "continue" ? (
                    <span>
                      Continue on{" "}
                      <span translate="no" className="font-mono text-[13px]">
                        {branch.name}
                      </span>
                    </span>
                  ) : (
                    "Start a new branch"
                  )}
                </label>
              ))}
            </FieldSet>
          ) : (
            planned && (
              <p className="m-0 text-xs text-ink-2 [overflow-wrap:anywhere]">
                Branch:{" "}
                <span translate="no" className="font-mono">
                  {planned}
                </span>
              </p>
            )
          )}
        </li>
      );
    });
  });
  return (
    <FieldSet className="gap-2">
      <FieldLegend className="text-sm font-semibold">Sub-tasks</FieldLegend>
      <p className="m-0 text-sm text-ink-2">Each sub-task gets its own branch and its own PR. The approval itself pushes nothing.</p>
      <ul aria-label="Sub-tasks of the plan" className="m-0 grid list-none gap-2 p-0">
        {rows}
      </ul>
      {plan?.notes.map((n) => (
        <p key={n} className="m-0 text-sm text-ink-2">
          {n}
        </p>
      ))}
      <div className="grid max-w-sm gap-1 text-sm">
        <label htmlFor="plan-max-open" className="font-medium">
          Open PRs at once
        </label>
        <Input
          id="plan-max-open"
          name="maxOpen"
          autoComplete="off"
          type="number"
          min={1}
          max={MAX_OPEN_CAP}
          inputMode="numeric"
          className="h-8 w-24"
          aria-describedby="plan-max-open-help"
          value={props.maxOpen}
          onChange={(e) => props.onMaxOpen(e.target.value)}
        />
        <FieldDescription id="plan-max-open-help">
          {runner} proposes {plan?.maxOpen?.value ?? 3}
          {plan?.maxOpen?.reason ? `: ${plan.maxOpen.reason}` : "."}
        </FieldDescription>
      </div>
      <div className="grid max-w-sm gap-1 text-sm">
        <label htmlFor="plan-builds" className="font-medium">
          Parts that build at once
        </label>
        <Input
          id="plan-builds"
          name="buildsAtOnce"
          autoComplete="off"
          type="number"
          min={1}
          max={BUILDS_AT_ONCE_CAP}
          inputMode="numeric"
          className="h-8 w-24"
          aria-describedby="plan-builds-help"
          value={props.builds}
          onChange={(e) => props.onBuilds(e.target.value)}
        />
        <FieldDescription id="plan-builds-help">
          The app builds at most this many parts at the same time. 1 builds one part after the other.
        </FieldDescription>
      </div>
      {props.hold && (
        <p id="plan-hold" className="m-0 text-sm text-destructive">
          {props.hold}
        </p>
      )}
    </FieldSet>
  );
}

// spec.md section 6.20.12: "Ask the runner again" starts the plan run again with the user's text as an answer line.
// done: the server took the text. The stored draft then goes (drafts.ts).
export function AskAgain(props: {
  task: number;
  runner: string;
  busy: boolean;
  onSend: (text: string, done: () => void) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(() => loadTaskDraft(props.task, "again"));
  return (
    <form
      aria-label={`Ask ${props.runner} again`}
      className="grid max-w-[72ch] gap-2 rounded-md border bg-card px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) props.onSend(text.trim(), () => saveTaskDraft(props.task, "again", ""));
      }}
    >
      <label htmlFor="plan-again" className="text-sm font-medium">
        What should {props.runner} change in the plan?
      </label>
      <Textarea
        id="plan-again"
        name="text"
        rows={3}
        maxLength={MAX_TASK_ANSWER}
        value={text}
        placeholder="For example: build ABC-13 after ABC-12 merges…"
        onChange={(e) => {
          setText(e.target.value);
          saveTaskDraft(props.task, "again", e.target.value);
        }}
      />
      <p className="m-0 text-xs text-muted-foreground">{props.runner} writes the plan again. Nothing goes to the server.</p>
      <div className="flex gap-2">
        <Button type="submit" variant="outline" size="sm" disabled={props.busy || !text.trim()}>
          Send
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// spec.md sections 6.16.3 and 6.16.5: the repositories of the task with their access, the reason of each one that the task cannot change,
// a base picker for each one that it changes, and the proposals of the spec run with Add and Skip. The proposal reason is the text of
// the runner.
function RepoSection(props: {
  t: TaskDto;
  runner: string;
  busy: boolean;
  onBase: (branch: string, taskRepo?: number) => Promise<unknown>;
  onRepo: (taskRepo: number, add: boolean) => void;
}) {
  const { t, runner } = props;
  return (
    <FieldSet className="gap-2">
      <FieldLegend className="text-sm font-semibold">Repositories</FieldLegend>
      <p className="m-0 text-sm text-ink-2">The task branch goes to each repository that {runner} can change. Each one gets its own PR.</p>
      <ul aria-label="Repositories of the task" className="m-0 grid list-none gap-2 p-0">
        {inTask(t).map((r) => {
          const name = repoName(r);
          const main = r.role === "main";
          return (
            <li key={r.id} className="grid gap-2 rounded-md border bg-card px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span translate="no" className="text-sm font-semibold [overflow-wrap:anywhere]">
                  {name}
                </span>
                <span translate="no" className="text-xs text-ink-2">
                  {roleText(r)}
                </span>
                <Badge variant={r.access === "edit" ? "soft" : "quiet"}>{ACCESS_TEXT[r.access]}</Badge>
              </div>
              {r.reason && <p className="m-0 text-xs text-ink-2">{r.reason}</p>}
              {r.access === "edit" && r.project && r.repo && (
                <BaseField
                  id={main ? "task-base" : `task-base-${r.id}`}
                  project={r.project}
                  repo={r.repo}
                  base={main ? t.targetBranch : (r.baseBranch ?? "")}
                  name={name}
                  onBase={(branch) => props.onBase(branch, main ? undefined : r.id)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {proposals(t).map((p) => {
        const name = repoName(p);
        return (
          <section
            key={p.id}
            aria-labelledby={`task-proposal-${p.id}`}
            className="grid gap-2 rounded-md border border-dashed bg-card px-3 py-2.5"
          >
            <p id={`task-proposal-${p.id}`} className="m-0 text-sm [overflow-wrap:anywhere]">
              {runner} proposes another repository:{" "}
              <span translate="no" className="font-semibold">
                {name}
              </span>
              .{p.proposalReason && ` ${p.proposalReason}`}
            </p>
            <p className="m-0 text-xs text-ink-2">Add writes the plan again with this repository. Skip keeps it out of the task.</p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Add ${name}`}
                disabled={props.busy}
                onClick={() => props.onRepo(p.id, true)}
              >
                Add
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Skip ${name}`}
                disabled={props.busy}
                onClick={() => props.onRepo(p.id, false)}
              >
                Skip
              </Button>
            </div>
          </section>
        );
      })}
    </FieldSet>
  );
}

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));

// The run time of a part: the sum of its finished steps with a run.
function partTime(t: TaskDto, part: number) {
  const ms = t.steps
    .filter((s) => s.part === part && ["tests", "implement", "fix", "review"].includes(s.kind) && s.endedAt !== null)
    .reduce((n, s) => n + ((s.endedAt as number) - s.startedAt), 0);
  return ms > 0 ? `${minutes(ms)} min` : null;
}

// One problem of the plan check or of the app checks (spec.md section 6.22.9). answer: the repair answer of a repaired check.
function ProblemItem({ t, p, answer }: { t: TaskDto; p: PlanProblem; answer?: string }) {
  const where = [problemPart(t, p.part), p.path ? `${p.path}${p.line === null ? "" : `:${p.line}`}` : null].filter(Boolean);
  return (
    <li data-plan-problem={p.id} className="grid gap-0.5 text-sm">
      <span>
        <span className="font-medium">{SEVERITY_WORD[p.severity]}:</span> {p.text}
      </span>
      {p.fix && <span className="text-ink-2">Fix: {p.fix}</span>}
      {answer && <span className="text-ink-2">{answer}</span>}
      {where.length > 0 && (
        <span translate="no" className="font-mono text-xs text-muted-foreground">
          {where.join(" · ")}
        </span>
      )}
    </li>
  );
}

const CHANGE_WORD = { add: "Add", change: "Change", remove: "Remove" } as const;

// spec.md section 6.22.9, Plan tab: three blocks above the parts.
function PlanQuality({ t, runner }: { t: TaskDto; runner: string }) {
  const plan = t.plan;
  if (!plan) return null;
  const c = plan.check;
  const line = checkLine(t, runner, false) ?? checkWaitText(t, runner);
  const repaired = c?.state === "repaired";
  const items = repaired ? c.sent : (c?.problems ?? []);
  const heading = "m-0 text-sm font-semibold";
  // Paths and names from the plan can have no break point. Without a wrap they widen the whole task pane.
  const list = "m-0 grid list-none gap-2 p-0 [overflow-wrap:anywhere]";
  return (
    <div className="grid gap-4">
      <section aria-labelledby="plan-contracts" className="grid gap-1.5">
        <h3 id="plan-contracts" className={heading}>
          Contracts and risks
        </h3>
        {plan.contracts.length + plan.risks.length === 0 ? (
          <p className="m-0 text-sm text-ink-2">The plan names no contract and no risk.</p>
        ) : (
          <ul className={list}>
            {plan.contracts.map((x) => (
              <li key={`c-${x.name}-${x.change}-${x.path}`} className="grid gap-0.5 text-sm">
                <span>
                  <code translate="no" className="font-mono text-xs">
                    {x.name}
                  </code>{" "}
                  · {CHANGE_WORD[x.change]} ·{" "}
                  <span translate="no" className="font-mono text-xs">
                    {x.path || "new"}
                  </span>
                </span>
                <span className="text-ink-2">
                  Users: {x.users} Compat: {x.compat}
                </span>
              </li>
            ))}
            {plan.risks.map((x) => (
              <li key={`r-${x.text}`} className="grid gap-0.5 text-sm">
                <span>Risk: {x.text}</span>
                <span className="text-ink-2">Caught by: {x.check}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {c && (
        <section aria-labelledby="plan-check" className="grid gap-1.5">
          <h3 id="plan-check" className={heading}>
            Plan check
          </h3>
          {line && <p className="m-0 text-sm text-ink-2">{line}</p>}
          {items.length > 0 && (
            <ul className={list}>
              {items.map((p) => (
                <ProblemItem key={p.id} t={t} p={p} answer={repaired ? repairAnswer(t, p.id, runner) : undefined} />
              ))}
            </ul>
          )}
        </section>
      )}
      <section aria-labelledby="plan-app-checks" className="grid gap-1.5">
        <h3 id="plan-app-checks" className={heading}>
          App checks
        </h3>
        {plan.checks.length === 0 ? (
          <p className="m-0 text-sm text-ink-2">The app found no problem in the plan.</p>
        ) : (
          <ul className={list}>
            {plan.checks.map((p) => (
              <ProblemItem key={p.id} t={t} p={p} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// onPr: opens the PR view, where the chip "Description may be out of date" starts Write description.
export function PlanParts({ t, runner, onPr }: { t: TaskDto; runner: string; onPr?: (ref: PrRef) => void }) {
  const quality = t.plan ? <PlanQuality t={t} runner={runner} /> : null;
  const parts = codeParts(t);
  const tasks = plannedTasks(t);
  const budget = t.settings.lineBudget ?? t.plan?.budget ?? null;
  // ps5-plan.md section 4.9 (AC-B380): each part ticks its own tasks.
  const taskList = (list: ReturnType<typeof plannedTasks>) => (
    <ul className="m-0 grid list-none gap-1 p-0">
      {list.map((k) => (
        <li key={k.id} className="flex items-start gap-2 text-sm">
          {k.done ? (
            <Check aria-hidden className="mt-0.5 size-4 shrink-0" />
          ) : (
            <Circle aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          )}
          <span>
            <span className="sr-only">{k.done ? "Done: " : "Open: "}</span>
            <code translate="no" className="mr-1.5 font-mono text-xs text-ink-2">
              {k.id}
            </code>
            {k.title}
          </span>
        </li>
      ))}
    </ul>
  );
  if (!parts.length)
    return (
      <div className="grid gap-4">
        {quality}
        <div className="grid gap-2">
          <p className="m-0 text-sm text-ink-2">The build has not started. The plan has these tasks:</p>
          {tasks.length ? taskList(tasks) : <p className="m-0 text-sm text-muted-foreground">No task yet.</p>}
        </div>
      </div>
    );
  return (
    <div className="grid gap-4">
      {quality}
      <ul className="m-0 grid list-none gap-3 p-0">
        {parts.map((p) => {
          const time = partTime(t, p.id);
          const stage = stageBadge(t, p);
          const own = plannedTasks(t, p);
          return (
            <li key={p.id} data-task-item tabIndex={-1} className="grid gap-1.5 rounded-md border bg-card px-3 py-2.5 outline-offset-2">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                <span className="font-semibold">
                  {t.subtasks ? `${partLabel(t, p)}: ${p.title}` : parts.length > 1 ? `Part ${p.ord}: ${p.title}` : p.title}
                </span>
                <Badge variant="quiet">{p.away && p.remotePr !== null ? `Merged into ${p.away.into}` : PART_STATE_TEXT[p.state]}</Badge>
                {stage && <Badge variant="quiet">{stage}</Badge>}
                {p.remotePr !== null && <span className="text-ink-2">PR #{p.remotePr}</span>}
                {withoutMain(t, p) &&
                  partRows(t, p).map(
                    (r) =>
                      r.remotePr !== null && (
                        <span key={r.taskRepo} className="text-ink-2">
                          PR #{r.remotePr} of {prName(r)}
                        </span>
                      ),
                  )}
                {p.remotePr !== null && p.descriptionStale ? (
                  <Badge
                    variant="warn"
                    title={staleWhy(p.descriptionStale)}
                    aria-label={`${STALE_LABEL}. ${staleWhy(p.descriptionStale)}`}
                    render={
                      <button
                        type="button"
                        className="cursor-pointer"
                        onClick={() => onPr?.({ project: t.project, repo: t.repo, id: p.remotePr as number })}
                      />
                    }
                  >
                    {STALE_LABEL}
                  </Badge>
                ) : null}
              </div>
              <p className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-ink-2">
                <span translate="no" className="font-mono">
                  {p.branch}
                </span>
                {p.lines !== null && <span>{budget ? `${p.lines} of ${budget} lines` : `${p.lines} lines`}</span>}
                {time && <span>Time: {time}</span>}
                {p.usage && <span>{p.usage.turns} turns</span>}
              </p>
              {own.length > 0 && taskList(own)}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
