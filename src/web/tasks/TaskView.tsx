// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Task view (docs/plans/review-v2/spec.md sections 6.12 and 7): a header with the key, the title, and the size, then the card
// (task-stops.md section 2) with one status sentence in a polite live region, the form of the stop, one primary button, and a More menu.
// Below it stand the step strip, the closed fold "Task setup", the Tell box (section 6.18.1), the content of the current step, and the tabs
// Questions, Spec, Plan, Log, and Diff. model.ts decides the sentence and the actions. After a state change, the focus moves to the new
// primary button, or to the status when the card has a form.
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Ellipsis, ExternalLink, LoaderCircle, TriangleAlert } from "lucide-react";
import { type FormEvent, forwardRef, type ReactNode, useEffect, useImperativeHandle, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useFocusBack } from "@/lib/focus";
import { cn } from "@/lib/utils";
import type { MetaDto, PartCommentsDto, TaskDto, TaskPartDto, TaskPrDto } from "../../shared/dto";
import { taskUrl } from "../../shared/links";
import { clickReason, type TaskDoc, taskProfileId } from "../../shared/task";
import type { Layer } from "../keys";
import { formatRoute, listRoute, type PrRef } from "../lib/route";
import { BuildLine, webLink } from "../pr/Header";
import { useRun } from "../review/data";
import { LimitText, type OpenSettings } from "../review/LimitText";
import { RunLog } from "../review/RunLog";
import { trackerOf } from "../review/tasks";
import { ApiError, useSettings } from "../shell/data";
import { Hint } from "../shell/Hint";
import { ALLOW_FORM, AllowAskForm } from "./AllowAsk";
import { Assumptions } from "./Assumptions";
import { TaskFiles } from "./Attachments";
import { shellText } from "./allow";
import { BaseField } from "./BranchSection";
import { Checklist } from "./Checklist";
import { CiLogDialog } from "./CiLogDialog";
import { COMMAND_FORM, CommandProposalForm } from "./CommandProposal";
import { CommentGroups, rowId } from "./CommentGroups";
import { loadTaskPicks, saveTaskPicks } from "./comment-picks";
import { DiffTab } from "./DiffTab";
import {
  checkTracker,
  postReplies,
  reopenTask,
  sortComments,
  type TaskAction,
  takePlanChange,
  undoPlanChange,
  useAdvice,
  useKeptAnswer,
  useTask,
  useTaskAction,
  useTaskRun,
} from "./data";
import { docSlot, loadEdit, saveAnswer } from "./drafts";
import { Folders } from "./Folders";
import { JiraMoveDialog } from "./JiraMoveDialog";
import { LogTab, stepId } from "./LogTab";
import {
  type Action,
  type ActionKind,
  blockedPart,
  type CheckRow,
  type CommentPicks,
  checkList,
  checklistInCard,
  closeConfirm,
  closed as closedPart,
  codeParts,
  commentPr,
  commentsLine,
  commitNote,
  docList,
  findingToast,
  fixThreads,
  formInCard,
  gitNote,
  goneBase,
  grantLine,
  keepsFocus,
  latePrs,
  leaveConfirm,
  leftPoints,
  NO_MERGE,
  NO_REVIEW,
  noChange,
  noReviewText,
  noteEditable,
  offersCommits,
  offersPost,
  offersPush,
  offersUpdate,
  openQuestions,
  openSubPrs,
  overLimit,
  parentHint,
  partLabel,
  partName,
  partRef,
  partRows,
  partsHeader,
  partsPlan,
  patchText,
  plannedTasks,
  planPush,
  pointerRow,
  prBuild,
  prName,
  prRowLook,
  prTarget,
  questionPart,
  questionSource,
  REPO_ASK_FORM,
  type RedBuild,
  readyNotes,
  redBuilds,
  replyPlace,
  replyPosts,
  replyText,
  resolves,
  rowStatus,
  type SubRow,
  sameWords,
  sendOf,
  shownView,
  skipsPr,
  startNowConfirm,
  stoppedSend,
  stripSteps,
  subtaskRows,
  type TaskAt,
  takesRepo,
  type taskView,
  tellBox,
  ticks,
  timedOutCommand,
  toSort,
  unsentLines,
  WITHOUT_SPEC_CONFIRM,
  withoutMain,
  withoutSpecConfirm,
  works,
} from "./model";
import { KeptPrText, OpenPrDialog, OpenPrsDialog, type PrRowInput, UncommittedNote } from "./OpenPrDialog";
import { GrantFolder, GrantPoints, LeftPoints, OwnPoints } from "./OwnPoints";
import { AddApproval, AskAgain, type FormProblem, PLAN_FORM, PlanApproval, PlanParts, showProblem } from "./PlanTab";
import { dropPlanForm, planFormKey } from "./plan-form";
import { AnsweredList, QuestionsForm } from "./Questions";
import { RedList, RedProof } from "./RedBuilds";
import { RepoAskForm, type RepoPick } from "./RepoAsk";
import { useRowFocus } from "./RowTalk";
import { SkipChecks, skipId } from "./SkipChecks";
import { SortLine, TalkLine } from "./SortLine";
import { SpecChange } from "./SpecChange";
import { SpecDocs } from "./SpecDocs";
import { StepStrip } from "./StepStrip";
import { type Confirm, ConfirmDialog, SubtaskList } from "./SubtaskList";
import { TaskNote } from "./TaskNote";
import { TellClaude } from "./TellClaude";
import { TheirCommits } from "./TheirCommits";
import { FindLine, TimeLimitDialog } from "./TimeLimitDialog";

// The shell keys of the Task view (keys.ts): j and k move over the steps and parts, Enter runs the primary action, Esc closes the run log.
const LIMIT_FORM = "task-limit-form";

export type TaskApi = { step: (d: 1 | -1) => void; primary: () => void; layer: (target: EventTarget | null) => Layer; close: () => void };

type Tab = "questions" | "attachments" | "spec" | "plan" | "log" | "diff";
const noHold = () => {};
const OPEN_DIALOG = '[data-slot="dialog-content"]:not([data-closed])';
// The base picker of "Pick a base branch" (spec.md section 6.16.7).
const PICK_BASE = "task-pick-base";
// The form of Questions.tsx. The primary "Send answers" submits it.
const QUESTIONS_FORM = "task-questions";

const TAB_LABEL: Record<Tab, string> = {
  questions: "Questions",
  attachments: "Attachments",
  spec: "Spec",
  plan: "Plan",
  log: "Log",
  diff: "Diff",
};

// The time of a running step and the label of a usage reason change every 15 s.
function useTick(on: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

// onSection: a limit hint in a message opens its Settings section. at: the PR whose button opened the task, else null.
type ViewProps = { id: number; meta: MetaDto; at: TaskAt | null; onPr: (ref: PrRef) => void; onSection: OpenSettings };

export const TaskView = forwardRef<TaskApi, ViewProps>(function TaskView(props, ref) {
  const q = useTask(props.id);
  if (q.isPending)
    return (
      <div role="status" aria-busy="true" aria-label="Loading the task" className="grid gap-3 px-6 pt-5">
        <Skeleton className="h-5 w-3/5" />
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="mt-4 h-24 w-full max-w-[760px]" />
      </div>
    );
  if (q.error || !q.data)
    return (
      <div className="mx-auto my-10 grid max-w-[52ch] gap-3 px-6">
        <p role="alert" className="m-0 text-destructive">
          Cannot show this task. {q.error?.message}
        </p>
      </div>
    );
  return (
    <Loaded
      key={q.data.id}
      ref={ref}
      t={q.data}
      fresh={q.isFetchedAfterMount}
      meta={props.meta}
      at={props.at}
      onPr={props.onPr}
      onSection={props.onSection}
    />
  );
});

// The clicks on "Judge comments" that got their sort. A second effect run or a new mount of the view starts no second one.
const started = new WeakSet<TaskAt>();

const Loaded = forwardRef<TaskApi, Omit<ViewProps, "id"> & { t: TaskDto; fresh: boolean }>(function Loaded(
  { t, fresh, meta, at, onPr, onSection },
  ref,
) {
  const runner = meta.runner.short;
  // spec.md section 6.2: the profile that the next step uses, by the same rule as the server.
  const profileId = taskProfileId(meta.profiles, t.profile);
  const profileName = meta.profiles.find((p) => p.id === profileId)?.name;
  const act = useTaskAction(t);
  // A send of its own, so Stop can go out beside a long add.
  const repoAct = useKeptAnswer(t, "repo-ask");
  const stepAct = useKeptAnswer(t, "step-answer");
  // spec.md section 6.38: a send of its own, so the stop can go out beside another action.
  const grantAct = useTaskAction(t);
  const [errorText, setErrorText] = useState<string | null>(null);
  // spec.md section 6.16.8: the task_pr ID whose merge commit the forge did not name. The pointer button then sends newest.
  const [newest, setNewest] = useState<number | null>(null);
  const now = useTick(ticks(t));
  // spec.md section 6.20.13: a task with sub-tasks shows the status and the primary button of the focused part. A click on a row
  // moves the focus. A part that is gone gives the default focus back.
  const tracker = trackerOf(meta);
  const trackerName = tracker?.name ?? "tracker";
  const subs = partsPlan(t);
  // A stack plan has no sub-tasks, so it reads and moves nothing in the tracker (self-approved-plans.md section 5.1).
  const fromTracker = t.subtasks !== null;
  const [focusId, setFocusId] = useState<number | null>(at?.part ?? null);
  // The choices in the sorted groups.
  const [groupPicks, setGroupPicks] = useState<CommentPicks>(() => loadTaskPicks(t.id));
  useEffect(() => saveTaskPicks(t.id, groupPicks), [t.id, groupPicks]);
  const opts = { runner, forge: meta.forge.name, tracker: trackerName, now, newest, picks: groupPicks };
  const { focused, part, view } = shownView(t, focusId, opts);
  const noteFor = [
    ...(offersPush(view) ? ["push" as const] : []),
    ...(offersCommits(view) ? ["theirs" as const] : []),
    ...(offersUpdate(view) ? ["update" as const] : []),
  ];
  // The PR comments of each PR of the part.
  const comments = part?.comments ?? [];
  const waiting = commentsLine(t, part, view, at && (!focused || focused.id === at.part) ? at.pr : null);
  const late = timedOutCommand(t);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [moving, setMoving] = useState<{ key: string; status: string | null } | null>(null);
  const [asking, setAsking] = useState(false);
  const [hold, setHold] = useState<string | null>(null);
  // Why "Approve the plan" did not send.
  const [planProblem, setPlanProblem] = useState<FormProblem | null>(null);
  // spec.md section 6.20.10: the part whose move failed after a good push. Its next move click is "Try again" (the target change only).
  const [retry, setRetry] = useState<number | null>(null);
  const qc = useQueryClient();
  const settings = useSettings().data;
  const taskLink = settings?.taskLink ?? null;
  // spec.md section 6.20.12: the status read when the view opens. The server reads at most once per minute.
  const source = tracker?.id;
  useEffect(() => {
    if (fromTracker && source) checkTracker(qc, t.id, source).catch(() => {});
  }, [fromTracker, source, t.id, qc]);
  // The PR rows of a part that changes several repositories. One row keeps the one-PR dialog and route.
  const rows = partRows(t, part);
  const several = rows.length > 1;
  const lateRows = latePrs(rows);
  // The reviewers that the user picked per repository, and the newest step ID when each row went to the server (model.ts prRowLook).
  const [picks, setPicks] = useState<Record<number, string[]>>({});
  const [sent, setSent] = useState<Record<number, number>>({});
  // A tracked PR gets no Tell box: the app never changes its branch.
  const box = subs ? (part && !part.adopted ? tellBox({ ...t, parts: [part], bases: part.bases }, part) : "none") : tellBox(t);
  const tabs: Tab[] = [
    ...(t.questions.length ? ["questions" as const] : []),
    // spec.md section 6.17: the files of the task, when its issue lists any.
    ...(t.attachments.length || t.files.length || t.subtasks?.some((s) => s.attachments.length) ? ["attachments" as const] : []),
    ...(docList(t).length ? ["spec" as const] : []),
    "plan",
    "log",
    ...(part?.head ? ["diff" as const] : []),
  ];
  // The tab follows the screen: the plan files on the plan screen, the answered questions on the questions screen of a later round, else
  // the log. A tab that the user picks stays until the screen changes.
  const [picked, setPicked] = useState<{ screen: string; tab: Tab } | null>(null);
  const setTab = (tab: Tab) => setPicked({ screen: view.screen, tab });
  const answered = t.questions.some((x) => x.answer !== null);
  const tab =
    picked?.screen === view.screen
      ? picked.tab
      : view.screen === "plan"
        ? "spec"
        : view.screen === "questions" && answered
          ? "questions"
          : "log";
  const shown = tabs.includes(tab) ? tab : "log";
  const [editing, setEditing] = useState<TaskDoc | null>(
    () => docList(t).find((d) => loadEdit(t.id, docSlot(d), t.docs?.[d] ?? "")) ?? null,
  );
  // The part that the user opened the PR dialog for. The part on the screen can change without a click.
  const [prFor, setPrFor] = useState<number | null>(null);
  const prOpen = prFor !== null && prFor === part?.id;
  const setPrOpen = (open: boolean) => setPrFor(open && part ? part.id : null);
  const [prError, setPrError] = useState<string | null>(null);
  const [limitOpen, setLimitOpen] = useState(false);
  // The commands dialog: late is "Change the time limit", all is "Commands of this task", and line is the same one from FindLine.
  const [timeOpen, setTimeOpen] = useState<"late" | "all" | "line" | null>(null);
  // The open "Let <runner> find the cause" dialog: its part, the builds to pick from, and the control that opened it.
  const [ciAsk, setCiAsk] = useState<{ part: number; builds: RedBuild[]; unlisted: number; from: Element | null } | null>(null);
  // The refusal of a click in the row of another failed build (RedBuilds.tsx).
  const [redError, setRedError] = useState<{ id: string; text: string } | null>(null);
  const [limit, setLimit] = useState("");
  const [runLog, setRunLog] = useState<{ run: number; pr: boolean; raw: boolean; n: number } | null>(null);
  // pr: a run of a PR, such as a sort. The task route refuses it, and its live events name the run, not the task.
  const taskLog = useTaskRun(t.id, runLog && !runLog.pr ? runLog.run : null);
  const prLog = useRun(runLog?.pr ? runLog.run : null);
  const log = runLog?.pr ? prLog : taskLog;
  const logBack = useFocusBack(runLog !== null);
  const openLog = (r: number, pr = false) => {
    const at = document.activeElement;
    if (at instanceof HTMLElement && !at.closest("#run-log")) logBack.current = at;
    setRunLog({ run: r, pr, raw: false, n: (runLog?.n ?? 0) + 1 });
  };
  const root = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  // The primary action that is a link ("Go to the build").
  const primaryLink = useRef<HTMLAnchorElement>(null);
  const focusAfter = useRef<string | null>(null);
  const menuFocus = useRef<HTMLElement | null>(null);

  // settled: runs before after and before the error shows.
  const send = (a: TaskAction, after?: (dto: TaskDto) => void, settled?: () => void) => {
    setErrorText(null);
    const kept = a.kind === "allow" || a.kind === "commands";
    if (!kept) stepAct.clear();
    (kept ? stepAct.send : act.mutate)(a, {
      onSuccess: (dto) => {
        settled?.();
        // task-commands.md R8: the commands that "Also save it for new tasks" kept in the task only.
        const note = (dto as TaskDto & { defaultsNote?: string }).defaultsNote;
        if (note) toast.add({ title: "Saved for this task.", description: note });
        if (a.kind === "plan") dropPlanForm(t.id);
        if (a.kind === "answers") for (const q of openQuestions(t, questionSource(t))) saveAnswer(t.id, q.id, null);
        if (a.kind === "commands" && a.defaults) qc.invalidateQueries({ queryKey: ["task-settings", t.project, t.repo] });
        after?.(dto);
      },
      onError: (e) => {
        settled?.();
        // The error stays with the answer, also after the user leaves the view.
        if (kept) return;
        if (!(e instanceof ApiError && e.field === "branch")) return setErrorText(e.message);
        const field = document.getElementById("task-prefix") ? "task-prefix" : "task-prefix-chip";
        showProblem({ text: e.message, field }, setPlanProblem);
      },
    });
  };
  // The button goes away with the grant, so the focus moves to the status.
  const endGrant = () => {
    setErrorText(null);
    grantAct.mutate(
      { kind: "end-grant" },
      {
        onSuccess: () => {
          document.getElementById("task-status")?.focus({ preventScroll: true });
          toast.add({ title: "The app opens no more PRs by itself.", description: "Each later part of this task waits for your click." });
        },
        onError: (e) => setErrorText(e.message),
      },
    );
  };
  // The form shows the error. A disabled button loses the focus, so the focus goes back to the main button after a refused send.
  const answerRepo = (add: RepoPick | null) => {
    if (!t.repoAsk) return;
    setErrorText(null);
    repoAct.send(
      { kind: "repo-ask", step: t.repoAsk.step, add },
      {
        onError: () =>
          requestAnimationFrame(() => {
            if (!document.activeElement || document.activeElement === document.body) primaryRef.current?.focus({ preventScroll: true });
          }),
      },
    );
  };
  const focus = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: false }));
  const readPlan = () => {
    setTab("spec");
    requestAnimationFrame(() => {
      const el = document.getElementById("task-tab-spec");
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "start" });
    });
  };
  // spec.md section 6.35: the toast of Finish and Abandon offers Undo. A task whose PRs merged gets no toast, because it cannot open again.
  // Undo reads the task from the cache at click time, because the toast outlives the view.
  const closed = (dto: TaskDto) => {
    if (dto.closedFrom === null) return;
    const shown = toast.add({
      title: `${dto.key} ${dto.closedAs ?? "closed"}`,
      actionProps: {
        children: "Undo",
        onClick: () => {
          toast.close(shown);
          const cur = qc.getQueryData<TaskDto>(["task", dto.id]) ?? dto;
          reopenTask(qc, cur).catch((e: Error) => toast.add({ title: "Undo failed", description: e.message }));
        },
      },
    });
  };
  // spec.md section 6.16.8: "Push and open N PRs" and "Try again" of some rows. The pushes and creates run after the 202, and the rows
  // show their progress from the task.
  const sendRows = (list: PrRowInput[], to = part) => {
    if (!to || !list.length) return;
    const at = Math.max(0, ...t.steps.map((s) => s.id));
    const inDialog = prOpen;
    setPrError(null);
    setErrorText(null);
    setSent((s) => ({ ...s, ...Object.fromEntries(list.map((r) => [r.taskRepo, at])) }));
    act.mutate(
      { kind: "prs", part: to.id, rows: list },
      {
        onError: (e) => {
          setSent((s) => Object.fromEntries(Object.entries(s).filter(([k]) => !list.some((r) => String(r.taskRepo) === k))));
          (inDialog ? setPrError : setErrorText)(e.message);
        },
      },
    );
  };

  // spec.md sections 6.20.6 and 6.20.10: the part actions. A change on the code host waits for one confirm.
  const partAction = (kind: ActionKind, p: NonNullable<typeof part>) => {
    const name = partName(t, p);
    const base = t.targetBranch;
    const moveFail = (e: Error) => {
      setErrorText(e.message);
      if (e instanceof ApiError && e.status === 502) setRetry(p.id);
    };
    switch (kind) {
      case "start-now":
        return setConfirm({ ...startNowConfirm(t, p), run: () => send({ kind: "start", part: p.id }) });
      case "drop": {
        if (p.kind === "spec") {
          // spec-pr-path.md SP-6: each try, also after a failed move, goes through this confirm.
          const { move, ...c } = withoutSpecConfirm(t, p, meta.forge.name);
          return setConfirm({ ...c, run: () => send({ kind: "drop", part: p.id, ...(move && { move }) }) });
        }
        return setConfirm({
          title: `Drop ${name}?`,
          text: "The app builds no PR for it. An open PR stays open.",
          confirm: "Drop",
          run: () => send({ kind: "drop", part: p.id }),
        });
      }
      case "push":
        return send({ kind: "push", part: p.id });
      case "move": {
        const go = () => {
          setErrorText(null);
          act.mutate({ kind: "move", part: p.id }, { onSuccess: () => setRetry(null), onError: moveFail });
        };
        // The PR of an away part is merged, so the move changes no PR.
        if (p.remotePr === null || p.away || retry === p.id) return go();
        return setConfirm({
          title: `Move the PR of ${name} to ${base}?`,
          text: `The app changes the target of PR #${p.remotePr} from ${p.baseBranch} to ${base}. It pushes nothing.`,
          confirm: `Move to ${base}`,
          run: go,
        });
      }
      case "push-move":
        return setConfirm({
          title: `Push ${p.branch} and move its PR from ${p.baseBranch} to ${base}?`,
          text: `The push adds the new commits on top. The app never overwrites commits on the server.${noReviewText(partRows(t, p))}`,
          confirm: "Push and move",
          run: () => {
            setErrorText(null);
            act.mutate({ kind: "move", part: p.id, push: true }, { onSuccess: () => setRetry(null), onError: moveFail });
          },
        });
      case "tell":
        return requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("[data-tell] textarea")?.focus());
      case "tracker-move": {
        const key = p.keys[0] ?? t.key;
        return setMoving({ key, status: t.subtasks?.find((s) => s.key === key)?.status ?? null });
      }
    }
  };
  // A row action acts on the part of its row: the focus moves there first, so the status shows what follows.
  const rowAction = (r: SubRow, a: Action) => {
    if (a.kind === "add-plan")
      return setConfirm({
        title: `Add ${r.key} to the plan?`,
        text: `${runner} plans a PR for ${r.key}. The other sub-tasks stay as they are. You approve the changed plan before the app builds it.`,
        confirm: "Add to plan",
        run: () => send({ kind: "plan-again", text: `Add ${r.key} to the plan.`, add: true }),
      });
    if (!r.part) return;
    setFocusId(r.part.id);
    if (["open-pr", "retry-prs", "pointer", "go-pr", "update", "get-commits", "skip"].includes(a.kind)) return run(a.kind, r.part, a.pr);
    return partAction(a.kind, r.part);
  };

  // posting: a sort start, a click on a row, or a post is on its way, so no second click can send.
  const [posting, setPosting] = useState(false);
  const manyPrs = comments.length > 1;
  // The PRs that wait for a sort. The server holds the running sorts (PartCommentsDto.sort).
  const waits = toSort(part, view);
  const sortNow = async (list: PartCommentsDto[] = waits) => {
    setErrorText(null);
    setPosting(true);
    const errors: string[] = [];
    for (const c of list)
      try {
        await sortComments(c.pr, c.fresh);
      } catch (e) {
        errors.push(manyPrs ? `The sort of ${commentPr(c)} did not start: ${(e as Error).message}` : (e as Error).message);
      }
    if (errors.length) setErrorText(errors.join(" "));
    // The button stays off until the task shows the runs.
    await qc.invalidateQueries({ queryKey: ["task", t.id] });
    setPosting(false);
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ["task", t.id] });
  const [rowError, setRowError] = useState<{ row: string; text: string } | null>(null);
  // A click on a comment row. The focus goes back to the row, or to the status when the row left the list. inRow: the refusal shows in
  // the row while the list has it. No animation frame: a tab in the background gets none.
  const actOnRow = async (row: string, work: () => Promise<unknown>, inRow = false) => {
    setErrorText(null);
    setRowError(null);
    setPosting(true);
    let text: string | null = null;
    try {
      await work();
    } catch (e) {
      text = (e as Error).message;
      throw e;
    } finally {
      await refresh();
      flushSync(() => {
        if (text !== null && inRow) setRowError({ row, text });
        else setErrorText(text);
        setPosting(false);
      });
      const a = document.activeElement;
      if (!a || a === document.body)
        (document.getElementById(row) ?? document.getElementById("task-status"))?.focus({ preventScroll: true });
    }
  };
  // docs/plans/review-v2/verdict-talk.md section 4: the open talks by row. The server ends the talks and the plan changes with the part, the
  // PR, and the task.
  const [talks, setTalks] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState({ text: "", n: 0 });
  const openPart = !!part && !closedPart(part) && t.state !== "done" && t.state !== "failed";
  const takesTalks = (c: PartCommentsDto) => {
    const own = rows.find((r) => r.project === c.project && r.repo === c.repo)?.state;
    return openPart && own !== "merged" && own !== "declined";
  };
  // task-stops.md section 2: the form stands in the card only when the main button sends it.
  const cardForm = formInCard(view);
  const cardList = checklistInCard(view);
  const showsGroups = (view.screen === "pr" || offersPost(view)) && !view.running;
  const rowFocus = useRowFocus();
  const errorRow =
    showsGroups && comments.some((c) => c.groups.some((g) => g.threads.some((x) => rowId(c.pr, x.thread) === rowError?.row)));
  // An answer to an earlier request of the task says nothing about this one.
  const answer = stepAct.sent;
  const askStep = (t.allowAsk ?? t.commandAsk)?.step;
  const answerError =
    (answer?.kind === "allow" || answer?.kind === "commands") && answer.step === askStep ? (stepAct.error?.message ?? null) : null;
  const statusError = errorText ?? answerError ?? (errorRow ? null : (rowError?.text ?? null));
  // A talk whose row does not show, for example while a step of the task runs.
  const loose = comments.flatMap((c) =>
    c.talks.filter((x) => !showsGroups || !c.groups.some((g) => g.threads.some((y) => y.thread === x.thread))),
  );
  const stopLine = () => {
    sortStop.current = true;
    document.getElementById("task-status")?.focus({ preventScroll: true });
  };
  // docs/plans/review-v2/task-comments.md section 3.5: the confirm lists each reply as it posts. data.ts postReplies posts these and no
  // other text, and it refuses when one of them changed.
  const askPost = (p: TaskPartDto, push: boolean) => {
    const list = replyPosts(p.comments ?? [], groupPicks);
    if (!list.length || !settings) return;
    setErrorText(null);
    const n = `${list.length} ${list.length === 1 ? "reply" : "replies"}`;
    const mark = settings.markAi;
    setConfirm({
      title: push ? `Push to ${p.branch} and post ${n}?` : `Post ${n}?`,
      text: push
        ? `The app pushes the new commits to ${p.branch} first. When the push fails, no reply posts.${planPush(p.comments ?? [])}${noReviewText(partRows(t, p))}`
        : "Each reply posts in its thread.",
      confirm: push ? "Push and post" : "Post",
      list: list.map((r) => ({
        at: replyPlace(r, true),
        text: replyText(r, mark),
        note: resolves(r) ? "Resolves the thread after the post." : null,
      })),
      run: async () => {
        setErrorText(null);
        setPosting(true);
        try {
          setErrorText(await postReplies({ task: t, part: p, list, named: manyPrs, mark, push }));
        } catch (e) {
          setErrorText((e as Error).message);
        } finally {
          await refresh();
          setPosting(false);
        }
      },
    });
  };

  // row: the row of the build that has the button. Its refusal shows there.
  const run = (kind: ActionKind, target = part, pr?: number, red?: RedBuild, row?: string) => {
    if (target && (kind === "tell" || (subs && ["start-now", "drop", "push", "move", "push-move", "tracker-move"].includes(kind))))
      return partAction(kind, target);
    // The actions that send at once, such as Continue, its options, Hold, and Push (model.ts sendOf).
    // A red check reason has its own "Run the checks again", which sends no part (task-commands.md section 3.5).
    const direct = sendOf(kind, kind === "rerun" && t.blocked && !clickReason(t.blocked) ? null : (target?.id ?? null));
    if (direct?.kind === "close") {
      const live = works(t, view);
      const c = closeConfirm(t, direct.as, { runner, forge: meta.forge.name, live });
      const go = () => send(direct, closed, () => setConfirm(null));
      const folders = t.parts.filter((p) => !p.adopted && p.state !== "planned" && p.state !== "abandoned").map((p) => p.id);
      if (!c) return go();
      return setConfirm({
        ...c,
        run: go,
        note: <UncommittedNote task={t.id} parts={folders} next={["close"]} />,
        ...(live && { wait: "The app waits for the end of the work. This can take up to 30 seconds." }),
      });
    }
    if (direct) return send(direct);
    switch (kind) {
      case "ask-again":
        setAsking(true);
        return focus("plan-again");
      case "tracker-read":
        return source && send({ kind: "tracker-read", source });
      case "start-now":
      case "drop":
      case "move":
      case "push-move":
      case "tell":
      case "tracker-move":
        return;
      case "recommended":
        return send({ kind: "answers", input: { answers: [], recommended: true } });
      case "go-part":
        // The button gets the action of that part, so a second Enter must not press it.
        if (target) setFocusId(target.id);
        setErrorText(null);
        return document.getElementById("task-status")?.focus();
      case "approve":
        return (document.getElementById(PLAN_FORM) as HTMLFormElement | null)?.requestSubmit();
      case "send-answers":
        return (document.getElementById(QUESTIONS_FORM) as HTMLFormElement | null)?.requestSubmit();
      case "allow":
        return (document.getElementById(ALLOW_FORM) as HTMLFormElement | null)?.requestSubmit();
      case "commands":
        return (document.getElementById(COMMAND_FORM) as HTMLFormElement | null)?.requestSubmit();
      case "add-repo":
        return (document.getElementById(REPO_ASK_FORM) as HTMLFormElement | null)?.requestSubmit();
      case "refuse-repo":
        return answerRepo(null);
      case "edit-plan": {
        const d = docList(t)[0] ?? null;
        setTab("spec");
        setEditing(d);
        return d && focus(`doc-edit-${d}`);
      }
      case "change-size":
        // The item runs inside the open menu, so the menu close moves the focus (finalFocus).
        menuFocus.current = document.getElementById(`task-size-${t.size ?? t.plan?.proposed ?? "small"}`);
        return;
      // ps5-plan.md section 4.2: the part comes from the action. Skip and Start again wait for one confirm, and Cancel sends nothing.
      case "skip": {
        if (!target) return;
        const { id } = target;
        const name = partName(t, target);
        // spec-pr-path.md section 4.4: the Skip of the spec part is "Build without a spec PR".
        return setConfirm({
          ...(target.kind === "spec"
            ? WITHOUT_SPEC_CONFIRM
            : {
                title: `Skip ${name}?`,
                text: `The app saves the work of ${name} as a patch and removes its worktree. It opens no PR for it. Nothing goes to ${meta.forge.name}.`,
                confirm: "Skip this part",
              }),
          run: () => send({ kind: "skip", part: id }),
        });
      }
      case "restart": {
        if (!target) return;
        const { id } = target;
        const ref = partRef(t, target);
        // spec-pr-path.md section 3.3: the restart of the spec part writes the plan files again. No run of the runner starts.
        const again =
          target.kind === "spec" ? `The app writes the plan files of ${ref} again.` : `${runner} starts ${ref} again from the plan.`;
        return setConfirm({
          title: `Start ${ref} again?`,
          text: `${again} The app keeps the old work as a patch and as a backup branch in the app cache. Nothing goes to ${meta.forge.name}.`,
          confirm: "Start again",
          run: () => send({ kind: "restart", part: id }),
        });
      }
      case "see-why": {
        // The item runs inside the open menu, so the menu close moves the focus (finalFocus). The Log tab must render before the lookup.
        flushSync(() => setTab("log"));
        // spec.md section 6.25.6: a part with a waiting reason shows its own step.
        const step = (subs && part?.blocked ? part.blocked : t.blocked)?.step;
        menuFocus.current = step ? document.getElementById(stepId(step)) : null;
        return;
      }
      case "change-limit":
        setLimitOpen(true);
        return focus("task-limit");
      case "time-limit":
        return setTimeOpen("late");
      case "task-commands":
        return setTimeOpen("all");
      case "accept-change":
      case "reject-change":
        return t.blocked?.step && send({ kind: "change", step: t.blocked.step, accept: kind === "accept-change" });
      case "check-again":
        return send({ kind: "base-check" }, (dto) => {
          if (shownView(dto, target?.id ?? null, opts).view.primary?.kind !== "check-again") return;
          toast.add({
            title: "Checked again. The problem is still there.",
            description: "The message at the top of the task says what to do.",
          });
          // The button was off during the check, so it lost the focus.
          requestAnimationFrame(() => {
            if (document.activeElement === document.body) primaryRef.current?.focus({ preventScroll: true });
          });
        });
      case "open-pr": {
        setPrError(null);
        setErrorText(null);
        setSent({});
        // spec.md section 6.18.5: the base check runs before the dialog. A base that moved now shows its row with "Open the PR as is".
        const moved = (x: TaskDto) => x.bases.some((b) => b.newCommits > 0);
        // get-commits.md section 5: the server would refuse the push of this dialog.
        const theirs = (x: TaskDto) => x.progress.waits.some((w) => w.part === target?.id && w.kind === "theirs");
        // A click in the list also moves the focus to its part, and this closure still has the part from before.
        const open = () => setPrFor(target?.id ?? null);
        const late = latePrs(partRows(t, target)).length > 0;
        return act.mutate(
          { kind: "base-check" },
          {
            onSuccess: (d) => (!theirs(d) && (late || moved(t) || !moved(d)) ? open() : undefined),
            onError: open,
          },
        );
      }
      case "show-diff":
        setTab("diff");
        return focus("task-tab-diff");
      case "fix-points":
        return part && send({ kind: "fix", part: part.id });
      case "go-pr": {
        const at = target?.comments?.find((c) => c.pr === pr);
        if (at) return onPr({ project: at.project, repo: at.repo, id: at.prId });
        // A merged part has no comments here, and its button names the PR of another repository.
        const other = pr === undefined ? undefined : partRows(t, target).find((x) => x.pr === pr);
        if (other?.remotePr) return onPr({ project: other.project, repo: other.repo, id: other.remotePr });
        if (subs && target?.remotePr) return onPr({ project: t.project, repo: t.repo, id: target.remotePr });
        // In a parts plan, a part without a PR does not open the PR of another part.
        const p = subs ? undefined : [...t.parts].reverse().find((x) => x.remotePr !== null);
        if (p?.remotePr) return onPr({ project: t.project, repo: t.repo, id: p.remotePr });
        // The main PR failed, or the main repository has no change: the first open PR of another repository.
        const others = target ? partRows(t, target) : t.prs;
        const r = openSubPrs(others)[0] ?? others.find((x) => x.remotePr !== null) ?? others.find((x) => x.earlier);
        const id = r?.remotePr ?? r?.earlier?.at(-1)?.remotePr;
        return r && id && onPr({ project: r.project, repo: r.repo, id });
      }
      case "sort-comments":
        return void sortNow();
      case "send-comments":
        return target?.comments && send({ kind: "comments", part: target.id, prs: fixThreads(target.comments, groupPicks) });
      case "push-post":
      case "post-replies":
        return target && askPost(target, kind === "push-post");
      case "find-cause": {
        setErrorText(null);
        setRedError(null);
        if (!target) return;
        const { list, count } = redBuilds(t, target);
        return setCiAsk({
          part: target.id,
          builds: red ? [red] : list.filter((b) => b.askable),
          unlisted: count - list.length,
          from: document.activeElement,
        });
      }
      case "fix-build":
        setErrorText(null);
        setRedError(null);
        return (
          target &&
          red?.ci &&
          act.mutate(
            { kind: "ci-fix", part: target.id, step: red.ci.step },
            { onError: (e) => (row === undefined ? setErrorText(e.message) : setRedError({ id: row, text: e.message })) },
          )
        );
      case "update":
        return target && send({ kind: "update", part: target.id });
      case "get-commits":
        return target && send({ kind: "their-commits", part: target.id });
      case "undo-update":
        return target && send({ kind: "undo", part: target.id });
      case "pick-base":
        return focus(PICK_BASE);
      case "retry-prs":
        return sendRows(
          partRows(t, target)
            .filter((r) => r.state === "failed" && r.remotePr === null)
            .map((r) => ({ taskRepo: r.taskRepo, reviewers: picks[r.taskRepo] ?? r.reviewers })),
          target,
        );
      case "pointer": {
        const row = pointerRow(partRows(t, target));
        if (row?.id == null) return;
        const { id } = row;
        const move = (leave?: string) => {
          setErrorText(null);
          act.mutate(
            { kind: "pointer", taskPr: id, ...(newest === id && { newest: true as const }), ...(leave !== undefined && { leave }) },
            {
              onSuccess: () => setNewest(null),
              onError: (e) => {
                setErrorText(e.message);
                if (e.message.includes(NO_MERGE)) setNewest(id);
                const left = e instanceof ApiError ? e.leave : undefined;
                if (left) setConfirm({ ...leaveConfirm(prName(row), left), run: () => move(left.head) });
              },
            },
          );
        };
        return move();
      }
    }
  };

  useImperativeHandle(ref, () => ({
    step: (d) => {
      const items = [...(root.current?.querySelectorAll<HTMLElement>("[data-task-item]") ?? [])];
      if (!items.length) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = items[at < 0 ? (d > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, at + d))];
      next?.focus();
      next?.scrollIntoView({ block: "nearest" });
    },
    primary: () => (primaryRef.current ?? primaryLink.current)?.click(),
    layer: () => (runLog ? "log" : null),
    close: () => setRunLog(null),
  }));

  // spec.md section 7.1, AC-UX10: after a state change, focus moves to the new primary button. Focus elsewhere in the app stays.
  // A click on a sub-task row changes the shown part, not the state, so the keyboard focus stays on the row.
  const mark = `${t.state}:${t.blocked?.kind ?? ""}:${part?.blocked?.kind ?? ""}:${view.primary?.kind ?? ""}:${focused?.id ?? ""}`;
  const userPick = useRef(focusId);
  const sortStop = useRef(false);
  // The card had a form before the last state change.
  const hadForm = useRef(false);
  useEffect(() => {
    const sent = hadForm.current;
    hadForm.current = cardForm;
    const moved = userPick.current !== focusId;
    userPick.current = focusId;
    if (focusAfter.current === null || moved) {
      focusAfter.current = mark;
      return;
    }
    if (focusAfter.current === mark) return;
    focusAfter.current = mark;
    const a = document.activeElement;
    // task-comments.md section 6: after Stop of a sort, the focus stays on the status.
    const stopped = sortStop.current && a?.id === "task-status";
    sortStop.current = false;
    if (stopped) return;
    const inside = !a || a === document.body || !!root.current?.contains(a);
    if (inside && !keepsFocus(a) && !document.querySelector(OPEN_DIALOG) && !prOpen) {
      const status = document.getElementById("task-status");
      const next = cardForm ? status : (primaryRef.current ?? primaryLink.current ?? status);
      next?.focus({ preventScroll: true });
      // The button of a long form stands far below the status, so the page can show neither the new status nor the new button.
      if (sent) status?.scrollIntoView({ block: "nearest" });
    }
  }, [mark, prOpen, focusId, cardForm]);

  // build-record.md section 15.8: a click on the PR lands on "Sort the comments", else on the status. "Judge comments" starts the sort, so
  // it lands on the status. The view can show the cached task first, and the effect above then moves the focus for the state that the read
  // brings. So the click lands again after that read, unless the user moved the focus.
  const landed = useRef<{ at: TaskAt; fresh: boolean } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the click moves the focus. Later changes use the effect above.
  useEffect(() => {
    const last = landed.current?.at === at ? landed.current : null;
    if (!at || last?.fresh === fresh) return;
    landed.current = { at, fresh };
    const status = document.getElementById("task-status");
    const a = document.activeElement;
    // "Open in the task" and Fix of one comment. A comment without a row lands as the other clicks do.
    const row = at.thread === undefined ? null : document.getElementById(rowId(at.pr, at.thread));
    if (row && (!last || a === document.body || a === status || a === primaryRef.current)) {
      row.scrollIntoView({ block: "center" });
      row.setAttribute("data-jump", "");
      row.addEventListener("blur", () => row.removeAttribute("data-jump"), { once: true });
      row.focus({ preventScroll: true });
    } else if (!last || a === document.body || a === status || a === primaryRef.current) {
      status?.scrollIntoView({ block: "nearest" });
      (view.primary?.kind === "sort-comments" && at.by !== "sort" ? primaryRef.current : status)?.focus({ preventScroll: true });
    }
    // The cached task can be old, so only the first read decides. No sort starts when the view does not offer it any more.
    if (at.by === "sort" && fresh && !started.has(at)) {
      started.add(at);
      if (waits.some((c) => c.pr === at.pr)) void sortNow();
    }
    if (at.by === "finding" && fresh) toast.add(findingToast(box, runner));
  }, [at, fresh]);

  // spec.md section 6.16.8: the dialog of several rows stays open while the server works, and closes when every row has its PR.
  // While the first PRs open, it holds each repository with a change. After that, it holds the late repositories and the rows that it sent.
  const prList = rows.filter(
    (r) => !skipsPr(r) && (part?.state === "self_reviewed" || lateRows.includes(r) || sent[r.taskRepo] !== undefined),
  );
  const allOpen = several && prList.every((r) => r.remotePr !== null);
  useEffect(() => {
    if (allOpen) setPrFor(null);
  }, [allOpen]);
  const openPrAction = [view.primary, ...view.more].some((a) => a?.kind === "open-pr");
  // spec.md AC-PRG292: a dialog whose part or action is gone closes, so it does not come back without a click. The action is also gone
  // while the server works on the click of this dialog. The dialog then stays for the error of that click.
  const prStays = prOpen && (several || openPrAction || act.isPending || (t.working && prError !== null));
  const prGone = prFor !== null && !prStays;
  useEffect(() => {
    if (prGone) setPrFor(null);
  }, [prGone]);
  useEffect(() => {
    if (!late) setTimeOpen((o) => (o === "late" ? null : o));
  }, [late]);

  // After Stop, the request is gone and its add still ends on the server. The new main button takes the focus, so it is on.
  const busy = act.isPending || stepAct.pending || (repoAct.pending && t.repoAsk !== null) || posting;
  const primary = view.primary;
  const checks = checkList(t, part, view);
  // skip-check.md C16: the row stays with the other button, or it goes away and the status takes the focus. The disabled button lost the
  // focus, so it moves after the answer, and a focus that the user moved stays.
  const skipFocus = useRef<string | null>(null);
  const actOnCheck = (row: CheckRow, skip: boolean) => {
    if (!checks) return;
    const { part: id, step } = checks;
    const settled = () => {
      skipFocus.current = skipId(id, row.command);
    };
    const a: TaskAction = { kind: "skip-check", part: id, command: row.command, skip, ...(skip && step !== null && { step }) };
    send(a, undefined, settled);
  };
  useEffect(() => {
    if (busy || skipFocus.current === null) return;
    const el = document.getElementById(skipFocus.current);
    skipFocus.current = null;
    const at = document.activeElement;
    const status = document.getElementById("task-status");
    if (!at || at === document.body || at === status) (el ?? status)?.focus({ preventScroll: true });
  });
  const gone = goneBase(t);
  // An action with a part acts on that part, else on the part that the view shows.
  const partFor = (a: Action) => (a.part === undefined ? part : (t.parts.find((x) => x.id === a.part) ?? null));
  // go-build is a link to the page of the failed build (BuildStatus.url). It opens only in the browser.
  const buildHref = webLink(view.red?.shown?.url ?? null);
  const external = { target: "_blank", rel: "noopener noreferrer" } as const;
  const button = (a: Action) =>
    a.kind === "go-build" && buildHref ? (
      // A link, not a button: it opens the build page in a new tab.
      <a ref={primaryLink} data-primary href={buildHref} {...external} className={buttonVariants()}>
        {a.label}
        <ExternalLink aria-hidden data-icon="inline-end" />
        <span className="sr-only">, opens a new tab</span>
      </a>
    ) : a.kind === "approve" ? (
      <Button
        ref={primaryRef}
        data-primary
        type="submit"
        form={PLAN_FORM}
        disabled={busy || hold !== null}
        aria-describedby={hold !== null ? "plan-hold" : planProblem ? "plan-problem" : undefined}
      >
        {a.label}
      </Button>
    ) : a.kind === "send-answers" ? (
      <Button ref={primaryRef} data-primary type="submit" form={QUESTIONS_FORM} disabled={busy}>
        {a.label}
      </Button>
    ) : a.kind === "allow" ? (
      <Button ref={primaryRef} data-primary type="submit" form={ALLOW_FORM} disabled={busy}>
        {a.label}
      </Button>
    ) : a.kind === "add-repo" ? (
      <Button ref={primaryRef} data-primary type="submit" form={REPO_ASK_FORM} disabled={busy}>
        {a.label}
      </Button>
    ) : a.kind === "commands" ? (
      <Button
        ref={primaryRef}
        data-primary
        type="submit"
        form={COMMAND_FORM}
        disabled={busy || hold !== null}
        aria-describedby={hold !== null ? "command-hold" : undefined}
      >
        {a.label}
      </Button>
    ) : (
      <Button
        ref={primaryRef}
        data-primary
        // "Push to <branch>" can be wider than a narrow page.
        className="h-auto min-h-8 max-w-full py-1 whitespace-normal [overflow-wrap:anywhere]"
        disabled={busy}
        onClick={(e) => {
          // "Go to <part>" can turn this same button into the submit button of a form before the click ends. The click must not send it.
          e.preventDefault();
          run(a.kind, partFor(a), a.pr, a.red);
        }}
      >
        {a.kind === "move" && part && retry === part.id ? "Try again" : a.label}
      </Button>
    );
  const subRows = subs && codeParts(t).length ? subtaskRows(t, opts) : [];
  const header = partsHeader(t, trackerName);
  // The state words of the Tasks row. The list, the sidebar count, and the notifications use the same function.
  const state = rowStatus(t);
  const grant = grantLine(t, part);
  const keyUrl = webLink(taskUrl(taskLink, t.key));
  const content = (card: boolean) => (
    <Content
      t={t}
      card={card}
      shown={cardForm}
      runner={runner}
      screen={view.screen}
      running={view.running}
      busy={busy}
      limitOpen={limitOpen}
      limit={limit}
      onLimit={setLimit}
      onSend={send}
      onBase={(branch, taskRepo) => act.mutateAsync({ kind: "base", branch, ...(taskRepo !== undefined && { taskRepo }) })}
      onRun={run}
      onPr={onPr}
      part={part}
      tracker={trackerName}
      onMove={setMoving}
      onHold={card && !cardForm ? noHold : setHold}
      problem={planProblem}
      onProblem={setPlanProblem}
      onRunLog={openLog}
      repoAct={repoAct}
      stopping={act.isPending}
      onRepo={answerRepo}
    />
  );

  return (
    <div ref={root} data-task={t.id} className="grid max-w-[920px] gap-5 px-6 pt-5 pb-10">
      <header className="grid gap-2.5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {keyUrl ? (
            <a
              href={keyUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open ${t.key} in a new tab`}
              className="rounded-[4px] text-pen hover:underline"
            >
              <code translate="no" className="font-mono text-sm">
                {t.key}
              </code>
              <span className="sr-only">, opens a new tab</span>
            </a>
          ) : (
            <code translate="no" className="font-mono text-sm text-ink-2">
              {t.key}
            </code>
          )}
          <h2 className="m-0 min-w-0 text-[19px] font-bold tracking-[-0.01em] [overflow-wrap:anywhere]">{t.title}</h2>
          {header ? (
            <span className="text-sm text-ink-2">{header}</span>
          ) : (
            t.size && <span className="text-sm text-ink-2">Size: {t.size}</span>
          )}
          <span translate="no" className="text-xs text-muted-foreground">
            {t.project}/{t.repo} into {t.targetBranch}
          </span>
        </div>
        {/* A mode without the allowlist stays outside the closed fold. */}
        {t.shell.mode !== "allowlist" && (
          <p data-task-shell className="m-0 flex items-center gap-1 text-xs font-semibold text-warn">
            <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
            {shellText(t.shell.mode, 0)}
          </p>
        )}
        {/* One element in each state, so the live region and the focus stay. */}
        <div
          {...(view.needsYou && { "data-task-stop": "" })}
          className={cn("grid gap-2.5", view.needsYou && "rounded-md border bg-card px-4 py-3")}
        >
          <div className="grid gap-0.5">
            {subRows.length > 0 && focused && (
              <p className="m-0 text-xs text-ink-2">
                Shown:{" "}
                <span translate="no" className="font-mono">
                  {partLabel(t, focused)}
                </span>{" "}
                {subRows.find((r) => r.part?.id === focused.id)?.summary}
              </p>
            )}
            {/* In a card, the line says the same stop in other words. With several parts, it speaks about the whole task. */}
            {(subs || !view.needsYou) && !sameWords(state.text, view.status) && (
              <p data-task-state className="m-0 text-xs text-muted-foreground">
                {state.text}
              </p>
            )}
            <div className="flex items-center gap-1.5">
              {view.running && <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />}
              <p
                id="task-status"
                tabIndex={-1}
                aria-live="polite"
                aria-describedby={waiting ? "task-comments-line" : undefined}
                className="m-0 min-w-0 text-[15px] font-medium outline-none [overflow-wrap:anywhere]"
              >
                <LimitText text={view.status} onOpen={onSection} />
              </p>
            </div>
            {view.red?.shown?.ci && <RedProof ci={view.red.shown.ci} name={view.red.shown.name} />}
            {view.detail && <p className="m-0 text-sm text-ink-2 [overflow-wrap:anywhere]">{view.detail}</p>}
            {/* spec.md AC-PRG69 and AC-PRG84: a PR at another commit than the pushed one, and a branch that got its commits again. */}
            {(subs ? rows : t.prs).flatMap((r) =>
              [r.otherHead, r.movedBack].map(
                (line) =>
                  line && (
                    <p key={line} className="m-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
                      {line}
                    </p>
                  ),
              ),
            )}
            {unsentLines(t).map((line) => (
              <p key={line} className="m-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
                {line}
              </p>
            ))}
            <AppOpened rows={(subs ? rows : t.prs).filter((r) => r.appOpened)} onPr={onPr} />
            {view.screen === "ready" && part?.grantFolder && <GrantFolder path={part.grantFolder} />}
            {view.screen === "ready" && part?.grantHold && <GrantPoints key={part.id} part={part} onPoints={() => focus("own-points")} />}
            {waiting && (
              <p id="task-comments-line" className="m-0 text-sm text-ink-2">
                {waiting}
              </p>
            )}
            {comments.map((c) => (
              <SortLine
                key={`${c.pr}:${c.sort?.run}`}
                of={c}
                named={manyPrs}
                runner={runner}
                onLog={(r) => openLog(r, true)}
                onStop={stopLine}
              />
            ))}
            {timeOpen !== "all" && timeOpen !== "line" && (
              <FindLine
                task={t}
                runner={runner}
                onRunLog={openLog}
                onShow={() => setTimeOpen("line")}
                onStop={() => document.getElementById("task-status")?.focus({ preventScroll: true })}
              />
            )}
            {loose.map((x) => (
              <TalkLine key={`talk:${x.run}`} talk={x} runner={runner} onLog={(r) => openLog(r, true)} onStop={stopLine} />
            ))}
            <p role="status" className="sr-only">
              <span key={said.n}>{said.text}</span>
            </p>
            {view.screen === "pr" && (
              <BuildLine b={subs ? (part?.remotePr != null ? part.build : null) : prBuild(t)} className="text-sm text-ink-2" />
            )}
            {view.theirs && <TheirCommits of={view.theirs} />}
            {view.lines.length > 0 && (
              <ul aria-label="Repositories to update" className="m-0 grid list-none gap-0.5 p-0 text-sm text-ink-2">
                {view.lines.map((l) => (
                  <li key={l} translate="no">
                    {l}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {checks && <SkipChecks list={checks} disabled={busy} onAct={actOnCheck} />}
          <div className="contents" {...rowFocus}>
            {showsGroups &&
              comments.map(
                (c) =>
                  c.groups.length > 0 && (
                    <CommentGroups
                      key={c.pr}
                      of={c}
                      named={manyPrs}
                      runner={runner}
                      picks={groupPicks}
                      disabled={busy}
                      onPick={(key, x) => setGroupPicks(({ [key]: _, ...others }) => (x === undefined ? others : { ...others, [key]: x }))}
                      onAct={actOnRow}
                      onDraft={(threads) => void sortNow([{ ...c, fresh: threads }])}
                      error={rowError}
                      talk={{
                        meta,
                        live: takesTalks(c),
                        open: talks,
                        onOpen: (row, open) =>
                          setTalks((s) => {
                            const out = new Set(s);
                            if (open) out.add(row);
                            else out.delete(row);
                            return out;
                          }),
                        onLog: (r) => openLog(r, true),
                        onPr: () => onPr({ project: c.project, repo: c.repo, id: c.prId }),
                        announce: (text) => setSaid((s) => ({ text, n: s.n + 1 })),
                        onChangePlan: (it, rev) => takePlanChange(t, it, rev),
                        onUndo: (change) => undoPlanChange(t, change),
                      }}
                    />
                  ),
              )}
          </div>
          {gone && (
            <BaseField
              id={PICK_BASE}
              project={gone.project}
              repo={gone.repo}
              base={gone.branch}
              name={gone.name}
              gone
              onBase={(branch) => act.mutateAsync({ kind: "base", branch, taskRepo: gone.taskRepo })}
            />
          )}
          {/* It stays in the page while the user looks at another part, so the choices in the form stay too. */}
          <div hidden={!cardForm}>{content(true)}</div>
          {cardList && <Checklist t={t} runner={runner} />}
          {statusError && (
            <p role="alert" className="m-0 text-sm text-destructive">
              {statusError}
            </p>
          )}
          {(primary || view.more.length > 0) && (
            <div className="flex flex-wrap items-center gap-2">
              {primary && button(primary)}
              {view.second && (
                <Button variant="outline" disabled={busy} onClick={() => view.second && run(view.second.kind)}>
                  {view.second.label}
                </Button>
              )}
              {/* The plan text stands below the whole approval form. */}
              {primary?.kind === "approve" && tabs.includes("spec") && (
                <Button variant="outline" onClick={readPlan}>
                  Read the plan
                </Button>
              )}
              {view.more.length > 0 && (
                <DropdownMenu modal={false}>
                  <Hint label="More actions">
                    <DropdownMenuTrigger render={<Button variant="outline" aria-label="More actions" disabled={busy} />}>
                      More
                      <Ellipsis aria-hidden data-icon="inline-end" />
                    </DropdownMenuTrigger>
                  </Hint>
                  <DropdownMenuContent
                    align="start"
                    className="w-64"
                    finalFocus={() => {
                      const el = menuFocus.current;
                      menuFocus.current = null;
                      // AC-UX10: a state change while the menu closes moved the focus to the new primary. Keep it there.
                      const now = document.activeElement;
                      // The item opened a dialog. Its first focus can come before the end of the menu close, and it stays there.
                      if (now?.closest(OPEN_DIALOG)) return false;
                      if (!el) return !now || (now !== primaryRef.current && now.id !== "task-status");
                      // A mouse click shows no :focus-visible, so data-jump marks the target ([data-jump]:focus in index.css).
                      el.setAttribute("data-jump", "");
                      // The lib of TypeScript 5 has no focusVisible.
                      el.focus({ focusVisible: true } as FocusOptions);
                      el.addEventListener("blur", () => el.removeAttribute("data-jump"), { once: true });
                      el.scrollIntoView({ block: "center" });
                      return false;
                    }}
                  >
                    <DropdownMenuGroup>
                      {view.more.map((a) =>
                        a.kind === "go-build" ? (
                          buildHref && (
                            <DropdownMenuItem key={a.kind} render={<a href={buildHref} {...external} />}>
                              {a.label}
                              <ExternalLink aria-hidden className="ml-auto" />
                            </DropdownMenuItem>
                          )
                        ) : (
                          <DropdownMenuItem key={`${a.kind}-${a.pr ?? ""}`} onClick={() => run(a.kind, partFor(a), a.pr, a.red)}>
                            {a.label}
                          </DropdownMenuItem>
                        ),
                      )}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )}
          {part && noteFor.length > 0 && <UncommittedNote task={t.id} parts={[part.id]} next={noteFor} />}
          {view.red && view.red.others.length > 0 && (
            <RedList
              rows={view.red.others}
              title={view.red.shown ? "Other failed builds" : "Failed builds"}
              busy={busy}
              error={redError}
              onAct={(a, id) => run(a.kind, partFor(a), a.pr, a.red, id)}
            />
          )}
          {view.screen === "plan" && planProblem && (
            <p id="plan-problem" role="alert" className="m-0 text-sm text-destructive">
              {planProblem.text}
            </p>
          )}
        </div>
        {grant !== null && (
          <div data-task-grant className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-ink-2">
            {grant && <p className="m-0">{grant}</p>}
            <Button variant="outline" size="sm" disabled={grantAct.isPending} onClick={endGrant}>
              Stop opening PRs by itself
            </Button>
          </div>
        )}
        <StepStrip steps={stripSteps(t)} />
        <details data-task-setup className="group/setup">
          <summary className="inline-flex min-h-6 max-w-full flex-wrap items-center gap-x-1 rounded text-xs font-medium text-ink-2 hover:text-foreground">
            <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0" />
            Task setup
            {t.note && <span className="font-normal">· has a note</span>}
            {/* The form of TaskNote is open. The closed fold must not hide an unsaved text or its error. */}
            <span className="hidden text-warn group-[:not([open]):has(form)]/setup:inline">· the note is not saved</span>
          </summary>
          <div className="mt-1.5 grid justify-items-start gap-1 pl-[19px] text-xs text-ink-2 [overflow-wrap:anywhere]">
            {profileName && <p className="m-0">Profile: {profileName}</p>}
            {t.workflow && <p className="m-0">Workflow: {t.workflow}</p>}
            {t.shell.mode === "allowlist" && (
              <p data-task-shell className="m-0">
                {shellText("allowlist", t.shell.allow.length, t.shell.checks)}
              </p>
            )}
            {/* settings-redesign.md section 2.4: Settings at the row of this repository. A modified click opens the section URL. */}
            <a
              href={formatRoute({ kind: "settings", section: "commands", profile: null })}
              className="text-pen hover:underline"
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onSection("commands", null, `${t.project}/${t.repo}`);
              }}
            >
              Repository settings
            </a>
            <div className="w-full">
              <TaskNote
                task={t.id}
                note={t.note}
                runner={runner}
                editable={noteEditable(t)}
                onSave={(note) => act.mutateAsync({ kind: "note", note })}
              />
            </div>
          </div>
        </details>
        <Folders t={t} runner={runner} />
      </header>

      {subRows.length > 0 && (
        <SubtaskList
          // The second button of the card stands in the row of its part too.
          rows={subRows.map((r) => (r.part?.id === focused?.id && r.action?.kind === view.second?.kind ? { ...r, action: null } : r))}
          focused={focused?.id ?? null}
          primary={view.primary?.kind ?? null}
          tracker={fromTracker ? trackerName : null}
          busy={busy}
          parent={{ key: t.key, status: t.issueStatus, hint: parentHint(t, trackerName) }}
          onFocus={(id) => {
            setFocusId(id);
            setErrorText(null);
          }}
          onAction={rowAction}
          onMove={setMoving}
        />
      )}

      {asking && view.screen === "plan" && (
        <AskAgain
          task={t.id}
          runner={runner}
          busy={busy}
          onCancel={() => setAsking(false)}
          onSend={(text, done) =>
            send({ kind: "plan-again", text }, () => {
              done();
              setAsking(false);
            })
          }
        />
      )}

      <KeptPrText t={t} forge={meta.forge.name} busy={busy} />

      {box !== "none" && (
        <TellClaude
          // A text belongs to the part of its box, so a focus on another part starts an empty box.
          key={part?.id ?? 0}
          draft={{ task: t.id, part: part?.id ?? 0 }}
          runner={runner}
          box={box}
          pending={busy}
          restore={stoppedSend(t, part?.id ?? null)}
          onSend={(text) => {
            setErrorText(null);
            return act.mutateAsync({ kind: "instruct", text, ...(subs && part && { part: part.id }) });
          }}
          gitNote={(text) => gitNote(t, part, box, text, runner)}
          onUpdate={() => {
            setErrorText(null);
            return act.mutateAsync({ kind: "update", part: part?.id ?? 0 });
          }}
        />
      )}

      {!cardForm && content(false)}

      <LeftPoints key={`points-${part?.id ?? 0}`} points={leftPoints(t, part, view.screen)} runner={runner} tell={box !== "none"} />

      <Assumptions t={t} runner={runner} />

      {!cardList && <Checklist t={t} runner={runner} />}

      <section aria-label="Details" className="grid gap-2">
        <h3 className="m-0 text-xs font-semibold text-ink-2">Details</h3>
        <div role="tablist" aria-label="Task details" className="flex flex-wrap gap-1 border-b">
          {tabs.map((k) => (
            <button
              key={k}
              id={`task-tab-${k}`}
              type="button"
              role="tab"
              aria-selected={shown === k}
              aria-controls="task-panel"
              tabIndex={shown === k ? 0 : -1}
              className={cn(
                "-mb-px min-h-8 cursor-pointer border-b-2 border-transparent px-2.5 text-sm text-ink-2 hover:text-foreground",
                shown === k && "border-foreground font-semibold text-foreground",
              )}
              onClick={() => setTab(k)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                e.preventDefault();
                const next = tabs[(tabs.indexOf(k) + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length] as Tab;
                setTab(next);
                document.getElementById(`task-tab-${next}`)?.focus();
              }}
            >
              {TAB_LABEL[k]}
            </button>
          ))}
        </div>
        <div id="task-panel" role="tabpanel" aria-labelledby={`task-tab-${shown}`} tabIndex={-1} className="outline-none">
          {shown === "questions" && <AnsweredList questions={t.questions} />}
          {shown === "attachments" && <TaskFiles t={t} runner={runner} source={trackerOf(meta)?.name ?? "issue"} />}
          {shown === "spec" && (
            <SpecDocs
              t={t}
              editing={editing}
              editable={t.state === "spec_draft" && !!t.plan && !view.running}
              busy={busy}
              error={editing ? errorText : null}
              onEdit={setEditing}
              onSave={(doc, text, done) =>
                send({ kind: "docs", doc, text }, () => {
                  done();
                  setEditing(null);
                })
              }
            />
          )}
          {shown === "plan" && <PlanParts t={t} runner={runner} onPr={onPr} />}
          {shown === "log" && (
            <LogTab
              t={t}
              runner={runner}
              onRunLog={openLog}
              onDiff={
                tabs.includes("diff")
                  ? () => {
                      setTab("diff");
                      focus("task-tab-diff");
                    }
                  : undefined
              }
            />
          )}
          {shown === "diff" && <DiffTab task={t.id} part={part} repo={`${t.project}/${t.repo}`} />}
        </div>
      </section>

      {part && several && (prOpen || openPrAction) && (
        <OpenPrsDialog
          t={t}
          part={part}
          runner={runner}
          rows={prList}
          all={rows}
          open={prOpen}
          busy={busy}
          error={prError}
          picks={picks}
          sent={sent}
          onPick={(id, list) => setPicks((p) => ({ ...p, [id]: list }))}
          onOpenChange={setPrOpen}
          onSend={sendRows}
        />
      )}
      {part && !several && openPrAction && (
        <OpenPrDialog
          key={`${part.id}:${t.reviewers.join(",")}`}
          t={t}
          part={part}
          runner={runner}
          open={prOpen}
          busy={busy}
          error={prError}
          onOpenChange={setPrOpen}
          onConfirm={(reviewers, text) => {
            setPrError(null);
            act.mutate(
              { kind: "pr", part: part.id, reviewers, ...(text && { text }) },
              { onSuccess: () => setPrOpen(false), onError: (e) => setPrError(e.message) },
            );
          }}
        />
      )}
      <ConfirmDialog
        confirm={confirm}
        busy={busy}
        onClose={() => setConfirm(null)}
        // An ended task has no More button, which opened the dialog.
        finalFocus={() => (t.state === "done" ? (primaryRef.current ?? document.getElementById("task-status") ?? true) : true)}
      />
      {timeOpen && (timeOpen !== "late" || late) && (
        <TimeLimitDialog
          task={t}
          late={timeOpen === "late" ? late : null}
          check={t.blocked?.cause === "check_time"}
          runner={runner}
          // The run log is a sheet beside the task. The modal dialog closes first.
          onRunLog={(r) => {
            setTimeOpen(null);
            openLog(r);
          }}
          onClose={() => setTimeOpen(null)}
          {...(timeOpen === "line" && { finalFocus: () => document.getElementById("task-status") })}
        />
      )}
      {ciAsk && (
        <CiLogDialog
          runner={runner}
          builds={ciAsk.builds}
          unlisted={ciAsk.unlisted}
          reads={settings?.jenkins.baseUrl != null && settings.jenkins.tokenStored}
          onSend={(b, x) => act.mutateAsync({ kind: "ci", part: ciAsk.part, pr: b.pr, build: b.build, ...x })}
          onClose={() => setCiAsk(null)}
          // A menu item is gone after the close. After Send, the opener is gone too.
          finalFocus={() =>
            ciAsk.from instanceof HTMLElement &&
            ciAsk.from.isConnected &&
            !ciAsk.from.closest("[role=menu]") &&
            ciAsk.from !== document.body
              ? ciAsk.from
              : (primaryRef.current ?? primaryLink.current ?? document.getElementById("task-status"))
          }
        />
      )}
      {source && <JiraMoveDialog task={t.id} source={source} tracker={trackerName} issue={moving} onClose={() => setMoving(null)} />}
      {runLog && (
        <RunLog
          // A task run keeps its raw output on the server only. The PR raw route does not serve it.
          detail={log.data && { ...log.data, run: { ...log.data.run, hasRaw: false } }}
          meta={meta}
          prKey={t.key}
          now={Date.now()}
          target={{ agent: null, raw: false, n: runLog.n }}
          testPass
          onRaw={() => {}}
          onClose={() => setRunLog(null)}
          onSettings={onSection}
        />
      )}
    </div>
  );
});

// The link opens the PR in My PRs, as "Go to the PR" does. A click with a modifier key keeps the browser default.
function PrLink(props: { pr: PrRef; onPr: (ref: PrRef) => void; children: ReactNode }) {
  return (
    <a
      href={formatRoute({ ...listRoute("mine"), pr: props.pr })}
      className="text-ink-2 underline underline-offset-2 hover:text-foreground"
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        props.onPr(props.pr);
      }}
    >
      {props.children}
    </a>
  );
}

// spec.md AC-PRG122: the PRs that the app opened by itself and whose pages the user did not open since then.
function AppOpened({ rows, onPr }: { rows: readonly TaskPrDto[]; onPr: (ref: PrRef) => void }) {
  const prs = rows.flatMap((r) => (r.remotePr === null ? [] : [{ project: r.project, repo: r.repo, id: r.remotePr }]));
  if (!prs.length) return null;
  return (
    <p data-app-opened className="m-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
      {prs.length > 1 ? "The app opened these PRs. Read their texts: " : "The app opened this PR. Read its text: "}
      {prs.map((pr, i) => (
        <span key={`${pr.project}/${pr.repo}`} translate="no">
          {i > 0 && ", "}
          <PrLink pr={pr} onPr={onPr}>
            {pr.project}/{pr.repo} #{pr.id}
          </PrLink>
        </span>
      ))}
      .
    </p>
  );
}

// The content of the current step (spec.md section 6.12: "then the content of the current step").
// card: the form of the stop, for the card (task-stops.md section 2). Else the content below the header, without a form.
// shown: the main button of the view sends the form. The forms of a request stay mounted while the user looks at another part.
export function Content(props: {
  t: TaskDto;
  card: boolean;
  shown: boolean;
  runner: string;
  screen: ReturnType<typeof taskView>["screen"];
  // A step runs. The plan fields wait for its end, because the run can replace the plan.
  running: boolean;
  busy: boolean;
  limitOpen: boolean;
  limit: string;
  onLimit: (v: string) => void;
  onSend: (a: TaskAction, after?: () => void) => void;
  // PUT /api/tasks/:id/base. The confirm of the base picker shows its error. taskRepo: absent for the main repository.
  onBase: (branch: string, taskRepo?: number) => Promise<unknown>;
  onRun: (k: ActionKind) => void;
  onPr: (ref: PrRef) => void;
  // The part of the view: the focused part of a task with sub-tasks, else the current part.
  part: TaskPartDto | null;
  tracker: string;
  onMove: (issue: { key: string; status: string | null }) => void;
  onHold: (reason: string | null) => void;
  // PlanTab.tsx FormProblem: why the approval did not send.
  problem: FormProblem | null;
  onProblem: (p: FormProblem | null) => void;
  onRunLog: (run: number) => void;
  // The answer to a repository request that runs or that the server refused. stopping: another action of the task runs, such as Stop.
  repoAct?: { pending: boolean; sent: TaskAction | undefined; error: Error | null; clear: () => void };
  stopping?: boolean;
  onRepo?: (add: RepoPick) => void;
}) {
  const { t, runner, screen, busy, part } = props;
  const advice = useAdvice(t.id);
  const b = t.blocked;
  const step = b?.step ? t.steps.find((s) => s.id === b.step) : undefined;
  const box = (children: ReactNode, label: string) => (
    <section aria-label={label} className="grid gap-3 rounded-md border bg-card px-4 py-3">
      {children}
    </section>
  );
  // "Change the limit" (ps5-plan.md D1). form: the ID of a form outside the plan form, because forms do not nest.
  const limitButton = (
    <div>
      <Button type="button" variant="outline" size="sm" disabled={busy || t.working} onClick={() => props.onRun("change-limit")}>
        Change the limit
      </Button>
    </div>
  );
  const saveLimit = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(props.limit);
    if (Number.isInteger(n) && n > 0) props.onSend({ kind: "limit", lineBudget: n });
  };
  const limitFields = (placeholder: string, form?: string) => (
    <>
      <div className="grid gap-1 text-sm">
        <label htmlFor="task-limit" className="text-ink-2">
          New line limit for this task
        </label>
        <Input
          id="task-limit"
          name="lineBudget"
          type="number"
          min={1}
          max={100000}
          inputMode="numeric"
          className="h-8 w-32"
          form={form}
          value={props.limit}
          placeholder={placeholder}
          onChange={(e) => props.onLimit(e.target.value)}
        />
      </div>
      <Button type="submit" variant="outline" form={form} disabled={busy || !props.limit}>
        Save the limit
      </Button>
    </>
  );

  if (screen === "questions" && props.card === props.shown) {
    const source = questionSource(t);
    const loop = source === "loop";
    const open = openQuestions(t, source);
    return (
      <div className="grid gap-4">
        {t.interview?.summary && !loop && (
          <p className="m-0 max-w-[72ch] text-sm text-ink-2">
            <span className="font-medium text-foreground">What {runner} understood:</span> {t.interview.summary}
          </p>
        )}
        {open.length > 0 && t.blocked && (
          <QuestionsForm
            key={open.map((x) => x.id).join(",")}
            task={t}
            summary={loop ? null : t.interview?.summary}
            questions={open}
            label={(q) => questionPart(t, q)}
            onSend={(answers) => props.onSend({ kind: "answers", input: { answers } })}
            advice={
              loop
                ? {
                    partOf: (q) => t.steps.find((s) => s.id === q.step)?.part ?? null,
                    runs: t.advice,
                    pending: advice.start.isPending || advice.stop.isPending,
                    error: (advice.start.error ?? advice.stop.error)?.message ?? null,
                    onStart: (p) => advice.start.mutate(p),
                    onStop: (r) => advice.stop.mutate(r),
                    onRunLog: props.onRunLog,
                  }
                : undefined
            }
          />
        )}
      </div>
    );
  }

  if (screen === "plan" && !props.card) {
    if (t.plan?.adding)
      return (
        <AddApproval
          key={planFormKey(t)}
          t={t}
          runner={runner}
          tracker={props.tracker}
          onApprove={(input) => props.onSend({ kind: "plan", input })}
          onHold={props.onHold}
          problem={props.problem}
          onProblem={props.onProblem}
        />
      );
    // An approved plan on this screen waits for its second approval (spec-pr-path.md section 4.8).
    if (!t.plan) return null;
    // spec.md section 6.1: only the line rule sets large, and a new limit can lift it.
    const limit =
      t.plan.minimum !== "large" ? null : props.limitOpen ? (
        <div className="flex flex-wrap items-end gap-2">{limitFields(String(t.estimate?.lines ?? t.plan.budget), LIMIT_FORM)}</div>
      ) : (
        limitButton
      );
    return (
      <>
        <form id={LIMIT_FORM} hidden onSubmit={saveLimit} />
        {props.running && <p className="m-0 text-sm text-ink-2">You can edit when the plan is ready.</p>}
        {/* A disabled fieldset disables every control of the plan form inside it. */}
        <fieldset disabled={props.running} className="m-0 min-w-0 border-0 p-0">
          <PlanApproval
            key={planFormKey(t)}
            t={t}
            runner={runner}
            busy={busy}
            onSize={(size) => props.onSend({ kind: "size", size })}
            onApprove={(input) => props.onSend({ kind: "plan", input })}
            onBase={props.onBase}
            onRepo={(taskRepo, add) => props.onSend({ kind: "repo", taskRepo, add })}
            tracker={props.tracker}
            onMove={props.onMove}
            onHold={props.onHold}
            problem={props.problem}
            onProblem={props.onProblem}
            limit={limit}
          />
        </fieldset>
      </>
    );
  }

  if (props.card && props.shown && screen === "change" && step)
    return (
      <section aria-label="Change to the plan" className="grid gap-3">
        {step.detail.notes.map((n) => (
          <p key={n} className="m-0 text-sm text-ink-2">
            {n}
          </p>
        ))}
        <SpecChange task={t.id} step={step.id} paths={step.detail.specChange?.paths ?? []} runner={runner} />
      </section>
    );

  if (props.card && b?.kind === "allow" && t.allowAsk)
    return (
      <AllowAskForm
        key={t.allowAsk.step}
        ask={t.allowAsk}
        runner={runner}
        onSend={(decisions, shellWarning) =>
          props.onSend({ kind: "allow", step: t.allowAsk?.step ?? 0, decisions, ...(shellWarning && { shellWarning: true }) })
        }
      />
    );

  if (props.card && b?.kind === "repo" && t.repoAsk) {
    const { repoAct } = props;
    // An answer to an earlier request of the task says nothing about this one.
    const sent = repoAct?.sent?.kind === "repo-ask" && repoAct.sent.step === t.repoAsk.step ? repoAct.sent : null;
    return (
      <RepoAskForm
        key={t.repoAsk.step}
        ask={t.repoAsk}
        ended={!takesRepo(t)}
        runner={runner}
        main={`${t.project}/${t.repo}`}
        branch={(t.parts.find((p) => p.id === blockedPart(t)) ?? part)?.branch ?? null}
        joined={t.repos.filter((r) => r.role === "added" && r.proposal === "added")}
        busy={busy}
        first={sent?.add ?? null}
        sending={sent && repoAct?.pending ? { add: sent.add } : null}
        error={sent ? (repoAct?.error?.message ?? null) : null}
        stopping={props.stopping ?? false}
        onAdd={(add) => props.onRepo?.(add)}
        onEdit={() => repoAct?.clear()}
        onStop={() => props.onSend({ kind: "stop" })}
      />
    );
  }

  if (props.card && b?.kind === "command" && t.commandAsk)
    return (
      <CommandProposalForm
        key={t.commandAsk.step}
        ask={t.commandAsk}
        runner={runner}
        repo={`${t.project}/${t.repo}`}
        onHold={props.onHold}
        onSend={(decisions, defaults) =>
          props.onSend({ kind: "commands", step: t.commandAsk?.step ?? 0, decisions, ...(defaults && { defaults }) })
        }
      />
    );

  if (props.card) return null;

  if (screen === "build" || screen === "ready") {
    // spec-pr-path.md section 4.2: the spec part holds the plan files only. It has no tasks of its own and no line limit.
    const spec = part?.kind === "spec";
    const tasks = spec ? [] : plannedTasks(t, part);
    const done = tasks.filter((k) => k.done).length;
    const parts = t.parts.filter((p) => p.kind !== "spec").length;
    const budget = spec ? null : (t.settings.lineBudget ?? t.plan?.budget ?? null);
    const notes = readyNotes(t, part);
    const over = !spec && overLimit(t, part);
    const patch = step?.detail.patch ? patchText(step.detail.patch, true) : null;
    return box(
      <>
        <p className="m-0 flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <span className="font-medium">
            {partsPlan(t) && part ? partLabel(t, part) : parts > 1 && part ? `Part ${part.ord} of ${parts}` : "Your change"}
          </span>
          {tasks.length > 0 && (
            <span className="text-ink-2">
              Tasks: {done} of {tasks.length} done
            </span>
          )}
          {part?.lines != null && (
            <span className="text-ink-2">{budget ? `Lines: ${part.lines} of ${budget}` : `Lines: ${part.lines}`}</span>
          )}
        </p>
        {notes.length > 0 && (
          <ul aria-label="Notes of the newest commit" className="m-0 grid list-none gap-0.5 p-0 text-sm text-ink-2">
            {notes.map((n) => {
              // Without a head the Diff tab does not show, so the note stays text.
              const c = part?.head ? commitNote(n) : null;
              return (
                <li key={n}>
                  {c ? (
                    <>
                      <Button
                        type="button"
                        variant="link"
                        className="h-auto min-h-6 p-0"
                        title={c.hash}
                        onClick={() => props.onRun("show-diff")}
                      >
                        Commit {c.hash.slice(0, 7)}
                        <span className="sr-only">, show the diff</span>
                      </Button>
                      {c.repo && <span translate="no"> in {c.repo}</span>}
                    </>
                  ) : (
                    n
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {over && !props.limitOpen && limitButton}
        {over && props.limitOpen && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={saveLimit}>
            {limitFields(String(part?.lines ?? budget ?? ""))}
          </form>
        )}
        {b?.kind === "denied_path" && step && (
          <div className="grid gap-1 text-sm text-ink-2">
            {step.detail.deniedPaths.length > 0 && (
              <p className="m-0">
                Files that the app does not commit:{" "}
                <span translate="no" className="font-mono text-xs [overflow-wrap:anywhere]">
                  {step.detail.deniedPaths.join(", ")}
                </span>
              </p>
            )}
            {patch && (
              <p className="m-0">
                {patch.lead}
                {patch.file && (
                  <code translate="no" className="font-mono text-xs [overflow-wrap:anywhere]">
                    {patch.file}
                  </code>
                )}
                {patch.tail}
              </p>
            )}
          </div>
        )}
        {screen === "ready" && part && part.points.length > 0 && (
          <OwnPoints
            key={part.id}
            points={part.points}
            runner={runner}
            busy={busy}
            working={t.working}
            onFix={(points) => props.onSend({ kind: "fix", part: part.id, ...(points && { points }) })}
          />
        )}
      </>,
      "Build",
    );
  }

  // A task whose only part was declined shows no part.
  const several = partRows(t, part ?? t.parts.findLast((p) => withoutMain(t, p)) ?? null);
  const rows = several.filter((r) => r.landed || !noChange(r));
  if (screen === "pr" && several.length > 1)
    return box(
      <ul aria-label="Pull requests of the task" className="m-0 grid list-none gap-2.5 p-0 text-sm">
        {rows.map((r) => {
          // merged-below.md: the row takes its state from the part, and an away part keeps its state.
          const look = prRowLook(r.role === "main" && part?.away ? { ...r, state: "merged" } : r, t.steps, null);
          const id = r.remotePr;
          return (
            <li key={r.taskRepo} className="grid gap-0.5">
              <div className="flex flex-wrap items-baseline gap-x-2.5">
                <span translate="no" className="font-medium">
                  {prName(r)}
                </span>
                {id !== null ? (
                  <PrLink pr={{ project: r.project, repo: r.repo, id }} onPr={props.onPr}>
                    {look.text}
                  </PrLink>
                ) : (
                  <span className={look.state === "failed" ? "text-destructive" : "text-ink-2"}>{look.text}</span>
                )}
                <BuildLine b={r.build} className="text-ink-2" />
              </div>
              <span translate="no" className="font-mono text-xs text-ink-2 [overflow-wrap:anywhere]">
                {r.branch} → {r.baseBranch}
              </span>
              {r.earlier?.map(
                (e) =>
                  e.remotePr !== null && (
                    <span key={e.remotePr} className="text-xs text-ink-2">
                      <PrLink pr={{ project: r.project, repo: r.repo, id: e.remotePr }} onPr={props.onPr}>
                        PR #{e.remotePr}
                      </PrLink>{" "}
                      merged before.
                    </span>
                  ),
              )}
              {r.noReview && !r.landed && <span className="text-xs text-ink-2">{NO_REVIEW}</span>}
            </li>
          );
        })}
      </ul>,
      rows.filter((r) => !r.landed).length > 1 ? "Pull requests" : "Pull request",
    );

  if (screen === "pr") {
    const p = partsPlan(t) ? part : [...t.parts].reverse().find((x) => x.remotePr !== null);
    // otherHead has its place under the status.
    const { notes = [], otherHead } = t.steps.find((s) => s.kind === "pr" && s.state === "ok")?.detail ?? {};
    return box(
      <>
        {p?.remotePr != null && (
          <p className="m-0 text-sm">
            PR #{p.remotePr} from{" "}
            <span translate="no" className="font-mono text-xs">
              {p.branch}
            </span>{" "}
            into{" "}
            <span translate="no" className="font-mono text-xs">
              {p ? prTarget(t, p) : t.targetBranch}
            </span>
            .
          </p>
        )}
        {p && partRows(t, p).some((r) => r.noReview) && <p className="m-0 text-sm text-ink-2">{NO_REVIEW}</p>}
        {notes
          .slice(1)
          .filter((n) => n !== otherHead)
          .map((n) => (
            <p key={n} className="m-0 text-sm text-ink-2">
              {n}
            </p>
          ))}
      </>,
      "Pull request",
    );
  }

  return null;
}
