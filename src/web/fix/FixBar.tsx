// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Fix it on the own pull request (plan r3 UI-FIX, pr-view-v4 2.11 and 2.12, docs/plans/fix-ux.md): the Judge comments button and sheet
// (docs/plans/judge-comments.md section 3), the fix runs, the fix card of each thread and finding, the runner prompt, and the fix part of
// the bottom bar with the apply dialog.
// The fix part shows while a fix run runs, and while an edit is ticked, as the post part shows while an item is accepted.
import { useQueryClient } from "@tanstack/react-query";
import { Gavel, LoaderCircle, Wrench } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { copyText } from "@/lib/clipboard";
import { useFocusBack } from "@/lib/focus";
import { MAX_CONSULT_ENTRIES } from "../../shared/consult";
import type { FixCommitDto, FixDto, FixTellInput, MetaDto, PrRow, ReviewItemDto, RunConflict, RunDto, RunWaitDto } from "../../shared/dto";
import { type Choice, tells } from "../../shared/outcome";
import { MAX_REPLY_THREADS } from "../../shared/review";
import { draftStore } from "../ask/data";
import { savePicked, useSessions, useStartSession } from "../consult/data";
import type { LeadAttrs } from "../pr/lead";
import type { PromptCopy } from "../pr/Thread";
import type { ThreadModel } from "../pr/threads";
import { planKey } from "../publish/data";
import type { TalkCtx } from "../review/Discuss";
import { replyKey, sendItem, usePrRuns } from "../review/data";
import { threadTalk } from "../review/discuss-model";
import { againTell, lineText, plural, replyOf, shortHash } from "../review/model";
import { sizeText } from "../review/tasks";
import type { Focus } from "../review/useReview";
import { useSlots } from "../review/useSlots";
import { usePr, useSettings } from "../shell/data";
import { Hint, type Hints } from "../shell/Hint";
import { failText, prKey, repoOf } from "../shell/model";
import type { TaskAt } from "../tasks/model";
import { ApplyDialog, type ApplyTarget } from "./ApplyDialog";
import { CloneFolder } from "./CloneDialog";
import { cloneKey, declineFix, fixesKey, getClone, undeclineFix, undoFix, useClone, useFixes, useStartFix, useStartJudge } from "./data";
import { FixCard, type FixCtx } from "./FixCard";
import { JudgeSheet, PickBody, PickFooter } from "./FixPicker";
import { handoffText } from "./handoff";
import {
  chainSteps,
  chainText,
  chainView,
  flowOf,
  type JudgeRow,
  type JudgeWith,
  judgeBatch,
  judgeEntry,
  judgeReason,
  judgeRows,
  judgeWith,
  sessionGroups,
  takesEdits,
  verdictChoice,
  verdictsText,
} from "./judge";
import {
  type Asked,
  applyText,
  cardKey,
  chosenEdits,
  conversation,
  type FixTarget,
  findingFixWhy,
  fixable,
  fixReason,
  fixState,
  fixTargets,
  noteDraft,
  OWN_ONLY,
  selection,
  threadFixWhy,
} from "./model";
import { livePicks, loadPicks, loadTicks, newestOf, type Pick as StoredPick, savePicks, saveTicks, type Tick, withTicks } from "./picks";
import type { TellActs, TellSent } from "./Tell";
import { ChainProgress, JudgeButton, type Progress, VerdictsBody, VerdictsFooter } from "./Verdicts";

const icon = "size-[15px] shrink-0";

// sort: the Task view offers the sort of this PR (tasks/model.ts sortOffered), so the button opens the task and starts it.
// waits: the comments of the PR that wait for you in the task. takes: the threads whose replies only the task edits and posts. null: none
// (shared/dto.ts PrDetail.task). thread: the comment to land on.
export type TaskEntry = {
  key: string;
  sort: boolean;
  waits: number;
  takes: ReadonlySet<number> | null;
  open: (by: TaskAt["by"], thread?: number) => void;
};

export type FixUi = {
  // "Judge comments N" next to Draft replies. On the PR of a live task whose Task view offers no sort: "Comments in the task N". false on a
  // pull request of another author.
  button: (at: LeadAttrs) => ReactNode;
  // The count of that button: the reviewer comments without a current verdict. On the PR of a live task: the comments that wait for you.
  need: number;
  // The bar has Apply: a finished fix run has ticked edits, and the Judge comments sheet is closed.
  ready: boolean;
  // The fix card of each thread, keyed by thread ID.
  cards: ReadonlyMap<number, ReactNode>;
  // The fix card of each finding draft, keyed by review item ID.
  findingCards: ReadonlyMap<number, ReactNode>;
  // The fix parts of the bottom bar, or false. at: for the Apply of the newest run.
  bar: (at: LeadAttrs) => ReactNode;
  // The apply dialog and the Judge comments sheet.
  dialog: ReactNode;
  // The Judge comments sheet is open. It is a layer of the Esc order (keys.ts "judge").
  sheetOpen: boolean;
  // Closes the sheet. The focus goes back to the opener when it was in the sheet.
  closeSheet: () => void;
  fixes: FixDto[] | undefined;
  // Opens the sheet. thread absent: screen 1 with the comments that need a verdict ticked, or the Verdicts screen when none needs one.
  // A thread ID: screen 1 with only that thread ticked. null: no current thread.
  // A pull request of another author, a resolved thread, or a thread without a live message gives a toast.
  // key: a shortcut key opens the sheet, so it shows no animation.
  open: (thread?: number | null, key?: boolean) => void;
  // Opens screen 1 with only this finding ticked. A pull request of another author or a closed finding gives a toast.
  openFinding: (id: number, key?: boolean) => void;
  // Opens screen 1 with exactly these targets ticked: the accepts of a session answer (session-consult.md part C).
  openWith: (targets: FixTarget[]) => void;
  // Opens the Verdicts screen, also when other comments need a verdict.
  openVerdicts: () => void;
  // Copies the runner prompt of the thread. Call it in the click handler. Resolves to the next step, or null.
  copyPrompt: (thread: number) => Promise<PromptCopy | null>;
  // The choice of the user per free edit ID. Without a choice, selection() ticks the edits of the newest run.
  ticks: ReadonlyMap<number, boolean>;
  // Ticks or unticks these edits: "Keep the reply" of a conflict note (docs/plans/thread-outcome.md).
  tick: (edits: number[], on: boolean) => void;
  // Sets the choice of the comment in Judge comments to Fix: "Keep the fix" of a conflict note.
  chooseFix: (thread: number) => void;
  // The user took this new verdict of a talk: its row gets the choice of that verdict, also over an older choice.
  chooseVerdict: (rev: ReviewItemDto) => void;
  // A new fix run for one target, with the checks of Fix again. anyway: "Fix anyway".
  again: (t: FixTarget, anyway?: boolean) => void;
  // "Start again" of a cancelled fix or judge run (RunDto.again): the same targets, options, text, pasted output, and profile.
  startAgain: (r: RunDto) => void;
  // The run kinds with a start on its way.
  starting: { fix: boolean; judge: boolean };
};

const NO_CARDS: ReadonlyMap<number, ReactNode> = new Map();
const NO_TICKS: ReadonlySet<string> = new Set();

// The fix card of each thread or finding with fix state, keyed by thread or review item ID. of: the threads, or the finding drafts
// with their status. replies: the current reply draft of each thread. declining: the cardKey of each card with a decline request out.
// tellable: the server takes a follow-up for the point. rework: the follow-up run that runs now.
function fixCards(
  kind: FixTarget["kind"],
  of: { id: number; tellable: boolean; status?: ReviewItemDto["status"]; from?: number }[],
  list: FixDto[] | undefined,
  asked: Asked | null,
  ticks: ReadonlyMap<number, boolean>,
  undoing: ReadonlySet<number>,
  replies: ReviewItemDto[] | undefined,
  declining: ReadonlySet<string>,
  rework: RunDto["tell"] | null,
  ctx: FixCtx,
) {
  const out = new Map<number, ReactNode>();
  for (const { id, status, tellable, from } of of) {
    const target = { kind, id };
    const s = fixState(list, target, asked);
    if (!s) continue;
    const done = s.kind === "done" ? s : null;
    const undone = done && [...done.earlier, ...(done.commit ? [done.commit] : [])].some((c) => undoing.has(c.id));
    const busy = !!undone || declining.has(cardKey(target));
    const draft = done ? noteDraft(done.fix, done.note, target, replies) : null;
    // The server refuses the undo once the "Won't fix" reply or the finding is posted. replies holds only the current, unposted draft
    // of each thread.
    const undecline = !!done?.note?.declined && (kind === "thread" ? draft !== null : status !== "posted");
    out.set(
      id,
      <FixCard
        state={s}
        target={target}
        from={from}
        ticks={ticks}
        busy={busy}
        draft={draft}
        undecline={undecline}
        turns={conversation(list, target)}
        reworking={tells(rework, target)}
        tellable={tellable}
        ctx={ctx}
      />,
    );
  }
  return out;
}

export function useFix(
  pr: PrRow,
  o: {
    meta: MetaDto;
    hints: Hints;
    threads: ThreadModel[];
    replies: ReviewItemDto[] | undefined;
    // The finding drafts of the newest review run, in screen order.
    findings: ReviewItemDto[];
    // The brief profile. Each fix run uses it, and a session run of the sheet records it.
    profile: { id: string; name: string; explain: boolean };
    // The server has the source and target head of the PR.
    synced: boolean;
    announce: (text: string) => void;
    focusAfter: (f: Focus) => void;
    onLog: (run: number) => void;
    slotTaken: (c: RunConflict) => void;
    // The start waits: the focus goes to its line above the first section.
    runWaits: (w: RunWaitDto["waiting"]) => void;
    // The words of slotTaken. "Tell …" shows them under its field.
    refused: (c: RunConflict) => string;
    // Opens these threads, so their fix cards mount.
    show: (threads: number[]) => void;
    // Opens these finding drafts, so their fix cards mount.
    showFindings: (ids: number[]) => void;
    // "Copy for your session" in the sheet footer.
    onConsult: () => void;
    // A session run that the sheet started: its dialog.
    onSession: (run: number) => void;
    // AC-B397: the PR belongs to a live task part, so each Fix opens that Task view instead. null: Fix works here.
    task: TaskEntry | null;
    // The talks about the verdicts. busy: the items with a request out. focus: the element that takes the focus after the change.
    talk: {
      ctx: TalkCtx;
      busy: ReadonlySet<number>;
      take: (rev: ReviewItemDto, mine: ReviewItemDto, focus: string) => void;
      keep: (rev: ReviewItemDto, focus: string) => void;
    };
  },
): FixUi {
  const author = pr.role === "AUTHOR";
  const qc = useQueryClient();
  const fixes = useFixes(pr.id, author);
  const start = useStartFix(pr.id);
  const { waits } = useSlots(pr.id, o.meta.runner.short, { kind: "fix" });
  const judgeWaits = useSlots(pr.id, o.meta.runner.short, { kind: "reply", judge: true }).waits;
  const sessionBusy = useSlots(pr.id, o.meta.runner.short, { kind: "session" }).blocked;
  // The threads and findings of the fix run that this page started. They show a pending card while it runs.
  const [asked, setAsked] = useState<Asked | null>(null);
  const [ticks, setTicks] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [undoing, setUndoing] = useState<ReadonlySet<number>>(new Set());
  const [declining, setDeclining] = useState<ReadonlySet<string>>(new Set());
  const [target, setTarget] = useState<ApplyTarget | null>(null);
  const clone = useClone(pr.id, author && target !== null);
  // The element that takes the focus when the apply dialog closes. The dialog can read it more than once, so only an open clears it.
  const focusTo = useRef<string | null>(null);
  const threads = useRef(o.threads);
  threads.current = o.threads;
  const findings = useRef(o.findings);
  findings.current = o.findings;
  const list = fixes.data;
  const { announce, focusAfter } = o;

  // ---------- The Judge comments sheet (docs/plans/judge-comments.md section 3) ----------
  const targets = useMemo(() => fixTargets(o.threads, o.replies, list, o.findings), [o.threads, o.replies, list, o.findings]);
  const runs = usePrRuns(pr.id).data;
  const prHead = usePr(pr.id).data?.sourceHead ?? null;
  // The judge run that this page started. It shows before GET runs lists it.
  const [started, setStarted] = useState<RunDto | null>(null);
  const chain = useMemo(() => (author ? chainView(runs, started) : null), [author, runs, started]);
  // The follow-up run that runs now. The run that this page started shows before GET /fixes lists it.
  const rework = useMemo<RunDto["tell"] | null>(() => {
    const run = list?.find((f) => f.run.status === "running" && f.run.tell)?.run;
    if (run?.tell) return run.tell;
    if (!asked?.tell || list?.some((f) => f.run.id === asked.run)) return null;
    return { text: "", output: 0, threads: asked.threads, findings: asked.findings, anyway: false };
  }, [list, asked]);
  const judged = useMemo(
    () => judgeRows({ threads: o.threads, replies: o.replies, fixes: list, chain, prHead, rework }),
    [o.threads, o.replies, list, chain, prHead, rework],
  );
  const need = useMemo(() => new Set(judged.need), [judged.need]);
  const judgeAgain = useMemo(() => new Set(judged.again), [judged.again]);
  // Section 4: one run judges at most 25 comments, so the rest start unticked.
  const over = useMemo(() => new Set(judged.need.slice(MAX_REPLY_THREADS)), [judged.need]);
  const verdicts = useMemo(() => new Map(judged.rows.map((r) => [r.thread, r])), [judged.rows]);
  // The open sheet: its screen, the cardKey of each ticked row of screen 1, and the count of opens. null: closed.
  const [sheet, setSheet] = useState<{ view: "pick" | "verdicts"; ticks: ReadonlySet<string>; n: number } | null>(null);
  // The ticks of screen 1 that the user changed. A run start and Cancel drop them.
  const [tickPicks, setTickPicks] = useState<ReadonlyMap<string, Tick>>(() => loadTicks(pr.id));
  useEffect(() => saveTicks(pr.id, tickPicks), [pr.id, tickPicks]);
  // started: the rows of a run that started. A start from screen 1 sends its ticks, so all of them go.
  const dropTicks = (started?: string[]) =>
    setTickPicks((m) => (started && sheet?.view !== "pick" ? new Map([...m].filter(([k]) => !started.includes(k))) : new Map()));
  // The element that had the focus before the sheet opened.
  const opener = useRef<HTMLElement | null>(null);
  const focusBack = useFocusBack(sheet !== null);
  const [keyed, setKeyed] = useState(false);
  const [withKind, setWith] = useState<JudgeWith["kind"]>("app");
  const [fixAfter, setFixAfter] = useState(true);
  // Screen 2: the choice of the user per thread, and the rows with their details open.
  const [stored, setStored] = useState(() => loadPicks(pr.id));
  useEffect(() => savePicks(pr.id, stored), [pr.id, stored]);
  const picks = useMemo(() => livePicks(stored, o.threads), [stored, o.threads]);
  const pick = (ids: number[], choice: Choice | null) => {
    const at = threads.current.flatMap((t): [number, StoredPick][] => (ids.includes(t.id) ? [[t.id, { choice, at: newestOf(t) }]] : []));
    if (at.length) setStored((m) => new Map([...m, ...at]));
  };
  const unpick = (ids: number[]) => setStored((m) => new Map([...m].filter(([t]) => !ids.includes(t))));
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  // The threads with an open talk. They outlive the closed panel.
  const [talks, setTalks] = useState<ReadonlySet<number>>(new Set());
  const [accepting, setAccepting] = useState(false);
  // The typed "Why not fix it?" text, and the typed text and pasted output of each "Tell …" field, by cardKey. The browser keeps them.
  const [reasons] = useState(() => draftStore(`rl:why:${pr.id}`));
  const told = useRef({
    drafts: draftStore(`rl:tell:${pr.id}`),
    outputs: draftStore(`rl:tell-output:${pr.id}`),
  });
  const sessionsOn = useSettings().data?.sessions === true;
  // Criterion 11: the app reads the transcript list only with the opt-in on, while screen 1 shows.
  const sessionList = useSessions(pr.id, author && sessionsOn && sheet?.view === "pick").data;
  // The first session is the default of the session picker: in the clone, else the newest.
  const session = sessionList?.sessions[0] ?? null;
  const options = judgeWith(o.profile.name, sessionsOn, session);
  const bySession = withKind === "session" && sessionsOn && session !== null;
  const startJudge = useStartJudge(pr.id);
  const startSession = useStartSession(pr.id);
  const primary = useRef<HTMLButtonElement>(null);
  const verdictFocus = useRef<HTMLButtonElement>(null);
  // A switch of the screen unmounts the clicked button, so the focus goes to the primary button of the new screen.
  const view0 = useRef<"pick" | "verdicts" | null>(null);
  const shownView = sheet?.view ?? null;
  useEffect(() => {
    const was = view0.current;
    view0.current = shownView;
    if (!shownView || !was || was === shownView) return;
    const to = shownView === "pick" ? primary.current : (verdictFocus.current ?? document.getElementById("judge-state"));
    to?.focus({ preventScroll: true });
  }, [shownView]);

  const tick = (kind: FixTarget["kind"], id: number) => cardKey({ kind, id });
  const newestAt = (thread: number) => {
    const t = threads.current.find((x) => x.id === thread);
    return t ? newestOf(t) : 0;
  };
  // seen: a newer message of another person, a new verdict, or a new fix outcome changes it.
  const tickRows = () => [
    ...targets.rows.map((r) => ({
      key: tick("thread", r.thread),
      fixed: r.fixed !== null,
      seen: `${newestAt(r.thread)}/${r.judgement ?? ""}/${r.outcome?.label ?? ""}`,
    })),
    ...targets.findings.map((r) => ({ key: tick("finding", r.finding), fixed: r.fixed !== null, seen: r.outcome?.label ?? "" })),
  ];
  const sheetTicks = sheet?.ticks ?? NO_TICKS;
  const tickedOf = (own: boolean) =>
    targets.rows.flatMap((r) => (!!r.badge === own && sheetTicks.has(tick("thread", r.thread)) ? [r.thread] : []));
  const reviewerTicks = tickedOf(false);
  const ownTicks = tickedOf(true);
  const tickedFindings = targets.findings.flatMap((r) => (sheetTicks.has(tick("finding", r.finding)) ? [r.finding] : []));
  // Your session judges every kind. The app run judges the reviewer comments without a current verdict. A comment with a current
  // verdict, your own threads, and findings go to a fix run, as in the Fix list.
  const toJudge = bySession ? reviewerTicks : reviewerTicks.filter((t) => judgeAgain.has(t));
  const toFix = bySession ? [] : [...reviewerTicks.filter((t) => !judgeAgain.has(t)), ...ownTicks];
  const judgeK = bySession ? reviewerTicks.length + ownTicks.length + tickedFindings.length : toJudge.length;
  const proposeM = bySession ? 0 : toFix.length + tickedFindings.length;
  const rowCount = targets.rows.length + targets.findings.length;
  const reason = fixReason({ rows: rowCount, ticked: proposeM, synced: o.synced, profile: o.profile, waits });
  const why = judgeReason({
    ticked: judgeK,
    synced: o.synced,
    profile: o.profile,
    fix: fixAfter && !bySession,
    busy: bySession ? sessionBusy : null,
    waits: bySession ? null : judgeWaits,
    max: bySession ? MAX_CONSULT_ENTRIES : undefined,
  });
  const judgeWhy =
    bySession && session && why.kind === "ok"
      ? {
          kind: why.kind,
          text: `Your session judges each item${fixAfter ? " and proposes edits for the valid ones" : ""}. The resume loads its whole history: ${sizeText(session.bytes)}, up to about ${session.tokens.toLocaleString()} tokens of your plan quota. Nothing posts.`,
        }
      : why;

  // Criterion 13: a reviewer gets the reason, and a live task PR opens its Task view.
  const entry = judgeEntry(pr.role, o.task !== null);
  const count = entry === "task" ? (o.task?.waits ?? 0) : need.size;
  const enter = (by: TaskAt["by"] = null, thread?: number) => {
    if (entry === "task") o.task?.open(by, thread);
    else if (entry === "none") toast.add({ title: OWN_ONLY });
    return entry === "sheet";
  };
  // What the last start of the sheet left out. The next act in the sheet removes it.
  const [leftOut, setLeftOut] = useState<string | null>(null);
  const showSheet = (ticks: Iterable<string>, key: boolean, view: "pick" | "verdicts" = "pick") => {
    const at = document.activeElement;
    if (at instanceof HTMLElement && !at.closest("#judge-panel")) opener.current = at;
    setKeyed(key);
    setLeftOut(null);
    setSheet((p) => ({ view, ticks: new Set(ticks), n: (p?.n ?? 0) + 1 }));
  };
  // A close that leaves the focus in the page keeps it there. Show in the thread and the run starts set their own focus after this.
  const closeSheet = () => {
    const at = document.activeElement;
    if (!at || at === document.body || at.closest("#judge-panel")) {
      focusBack.current = opener.current?.isConnected ? opener.current : document.getElementById("fix-btn");
    }
    setSheet(null);
  };
  // A task that opens again takes the comments of the open panel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the change to the task closes the panel.
  useEffect(() => {
    if (entry === "task" && sheet) closeSheet();
  }, [entry]);
  const open = (thread?: number | null, key = false) => {
    // Fix of one thread starts no sort. Only the button and key F do.
    if (!enter(thread === undefined && o.task?.sort ? "sort" : null, thread ?? undefined)) return;
    if (thread === undefined) {
      // The comments of a running chain are taken, so the panel opens on their rows and the strip.
      if (chain?.running) return showSheet([], key, "verdicts");
      // Your own threads and findings keep the default ticks of the Fix list.
      const rest = [
        ...targets.rows.flatMap((r) => (r.badge && r.tick ? [tick("thread", r.thread)] : [])),
        ...targets.findings.flatMap((r) => (r.tick ? [tick("finding", r.finding)] : [])),
      ];
      const first = judged.need.slice(0, MAX_REPLY_THREADS).map((t) => tick("thread", t));
      const all = withTicks([...first, ...rest], tickPicks, tickRows());
      return showSheet(all, key, first.length || rest.length || all.size || !judged.rows.length ? "pick" : "verdicts");
    }
    const t = threads.current.find((x) => x.id === thread);
    const why = threadFixWhy(t);
    if (why !== null || !t) return void toast.add({ title: why ?? "" });
    showSheet([tick("thread", t.id)], key);
  };
  const openFinding = (id: number, key = false) => {
    if (!enter("finding")) return;
    const why = findingFixWhy(findings.current.find((x) => x.id === id));
    if (why !== null) return void toast.add({ title: why });
    showSheet([tick("finding", id)], key);
  };
  const openWith = (targets: FixTarget[]) => {
    if (!enter()) return;
    showSheet(targets.map(cardKey), false);
  };

  const openVerdicts = () => {
    if (enter()) showSheet([], false, "verdicts");
  };

  // The start of the open sheet waits. A start that leaves some picks out keeps the sheet open, so its sentence stands at the button.
  const waitsNow = (w: RunWaitDto["waiting"], lead: string) => {
    if (w.without && document.getElementById("judge-panel")) {
      const text = `${lead} ${w.without}`;
      setLeftOut(text);
      return announce(text);
    }
    closeSheet();
    o.runWaits(w);
  };

  // Step 1 of the chain, or a session run with the ticked items. The sheet stays open on the Verdicts screen for an app run.
  const judge = () => {
    if (judgeWhy.kind !== "ok" || startJudge.isPending || startSession.isPending) return;
    if (bySession && session) {
      const items = [...reviewerTicks, ...ownTicks].map((t) => `T${t}`).concat(tickedFindings.map((f) => `F${f}`));
      const groups = sessionGroups({
        reviewers: reviewerTicks.length,
        own: ownTicks.map((t) => targets.rows.find((r) => r.thread === t)?.badge ?? null),
        findings: tickedFindings.length,
      });
      startSession.mutate(
        { session: session.id, groups, mode: fixAfter ? "fix" : "judge", profile: o.profile.id, items },
        {
          onSuccess: (r) => {
            if ("conflict" in r) return o.slotTaken(r.conflict);
            dropTicks();
            closeSheet();
            savePicked(r.run.id, items);
            announce(`Asked ${session.title ?? "your session"} about ${plural(items.length, "item")}.`);
            o.onSession(r.run.id);
          },
          onError: (e) => toast.add({ title: "The session was not asked", description: failText(e) }),
        },
      );
      return;
    }
    judgeRun(toJudge, fixAfter);
  };
  // profile: "Start again" of a cancelled judge run. Absent: the brief profile.
  const judgeRun = (threads: number[], fix: boolean, profile?: string) =>
    startJudge.mutate(
      { threads, fix, profile },
      {
        onSuccess: (r) => {
          if ("conflict" in r) return o.slotTaken(r.conflict);
          // The ticks stay: a start that does not come needs them again.
          if ("waiting" in r) return waitsNow(r.waiting, "The judge run waits.");
          setStarted(r.run);
          dropTicks(threads.map((t) => tick("thread", t)));
          // The new verdicts bring their own default choices.
          unpick(threads);
          setSheet((s) => s && { ...s, view: "verdicts" });
          announce(`Judging ${plural(threads.length, "comment")}.`);
          focusAfter({ id: profile ? "runline-log" : "judge-state", block: "nearest", flash: false });
        },
        onError: (e) => toast.add({ title: "The judge run did not start", description: failText(e) }),
      },
    );

  // focus: the element that takes the focus after the start, or null. anyway: "Fix anyway" for the targets. profile, tell:
  // "Start again" of a cancelled run.
  const runFor = (
    ts: number[],
    fs: number[],
    focus: string | null = null,
    anyway = false,
    { profile, tell }: { profile?: string; tell?: FixTellInput } = {},
  ) => {
    const n = ts.length + fs.length;
    start.mutate(
      // fixRunInput refuses an empty list.
      { threads: ts.length ? ts : undefined, findings: fs.length ? fs : undefined, anyway, profile, tell },
      {
        onSuccess: (r) => {
          if ("conflict" in r) return o.slotTaken(r.conflict);
          const waiting = "waiting" in r;
          if (!waiting) setAsked({ run: r.run.id, threads: ts, findings: fs, ...(tell && { tell: true }) });
          // The user asked for these edits, so an earlier Push back or Reply only does not hold them back. The new edits of a follow-up
          // bring their own default choices.
          if (tell) unpick(ts);
          else pick(ts, "fix");
          // The ticks stay while the start waits: a start that does not come needs them again.
          if (waiting) return waitsNow(r.waiting, "The fix waits.");
          dropTicks([...ts.map((t) => tick("thread", t)), ...fs.map((f) => tick("finding", f))]);
          closeSheet();
          o.show(ts);
          o.showFindings(fs);
          void qc.invalidateQueries({ queryKey: fixesKey(pr.id) });
          if (tell) announce(`Reworking ${plural(n, "fix", "fixes")}.`);
          else announce(n === 1 ? "Proposing a fix." : `Proposing fixes for ${plural(n, "point")}.`);
          if (focus) focusAfter({ id: focus, block: "nearest", flash: false });
        },
        onError: (e) => toast.add({ title: "The fix run did not start", description: failText(e) }),
      },
    );
  };
  // Screen 1: the ticked rows that need no new verdict go to a fix run.
  const propose = () => {
    if (reason.kind !== "ok" || start.isPending) return;
    runFor(toFix, tickedFindings);
  };
  // Fix again and Fix anyway on a card: the same checks as screen 1 with one ticked row.
  const again = (t: FixTarget, anyway = false) => {
    if (start.isPending) return;
    const why = fixReason({ rows: rowCount, ticked: 1, synced: o.synced, profile: o.profile, waits });
    if (why.kind !== "ok") return void toast.add({ title: why.text });
    // The button leaves with the card, so the focus goes to the running card.
    runFor(t.kind === "thread" ? [t.id] : [], t.kind === "finding" ? [t.id] : [], `fx-${cardKey(t)}`, anyway);
  };

  const startAgain = (r: RunDto) => {
    const a = r.again;
    if (!a || start.isPending || startJudge.isPending) return;
    if (a.judge) return judgeRun(a.threads, a.judge.fix, r.profile);
    runFor(a.threads, a.findings, "runline-log", !!a.anyway, { profile: r.profile, tell: againTell(r) });
  };

  // "Tell …": a follow-up on the earlier results of these targets. The panel stays open, and the cards keep the earlier result. The
  // reason shows under the field.
  const tellRun = async (at: FixTarget[], tell: FixTellInput, anyway: boolean, focus: string): Promise<TellSent> => {
    if (start.isPending) return "Another fix run starts now. Try again.";
    const why = fixReason({ rows: at.length, ticked: at.length, synced: o.synced, profile: o.profile, waits });
    if (why.kind !== "ok") return why.text;
    const ids = (kind: FixTarget["kind"]) => at.flatMap((t) => (t.kind === kind ? [t.id] : []));
    const threads = ids("thread");
    const findings = ids("finding");
    try {
      const r = await start.mutateAsync({
        threads: threads.length ? threads : undefined,
        findings: findings.length ? findings : undefined,
        anyway,
        tell,
      });
      if ("conflict" in r) return o.refused(r.conflict);
      // The new edits bring their own default choices.
      unpick(threads);
      if ("waiting" in r) return { waiting: r.waiting };
      setAsked({ run: r.run.id, threads, findings, tell: true });
      void qc.invalidateQueries({ queryKey: fixesKey(pr.id) });
      announce(`Reworking ${plural(at.length, "fix", "fixes")}.`);
      focusAfter({ id: focus, block: "nearest", flash: false });
      return null;
    } catch (e) {
      return failText(e);
    }
  };
  // "Send again" repeats a failed run for all its targets. "Change it anyway" names one point.
  const resend = async (t: FixTarget, run: number, anyway: boolean, focus: string) => {
    const old = list?.find((f) => f.run.id === run)?.run;
    const tell = old && againTell(old);
    if (!old?.tell || !tell) return;
    const all = [
      ...old.tell.threads.map((id): FixTarget => ({ kind: "thread", id })),
      ...old.tell.findings.map((id): FixTarget => ({ kind: "finding", id })),
    ];
    const at = old.status === "failed" || old.status === "cancelled" ? all : [t];
    const why = await tellRun(at, tell, anyway, focus);
    if (typeof why === "string") toast.add({ title: "The follow-up did not start", description: why });
    else if (why) o.runWaits(why.waiting);
  };

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: fixesKey(pr.id) });
    void qc.invalidateQueries({ queryKey: replyKey(pr.id) });
    void qc.invalidateQueries({ queryKey: planKey(pr.id) });
    void qc.invalidateQueries({ queryKey: cloneKey(pr.id) });
  };
  const put = (c: FixCommitDto) =>
    qc.setQueryData<FixDto[]>(fixesKey(pr.id), (old) =>
      old?.map((f) => (f.run.id === c.run ? { ...f, commits: [c, ...f.commits.filter((x) => x.id !== c.id)] } : f)),
    );

  // Opens the threads and findings of a selection, so their cards mount. Returns the cardKey of its first edit.
  const reveal = (s: Pick<ApplyTarget, "threads" | "findings" | "first">) => {
    o.show(s.threads);
    o.showFindings(s.findings);
    return s.first ? cardKey(s.first) : null;
  };

  const committed = (c: FixCommitDto, s: ApplyTarget) => {
    put(c);
    refresh();
    announce(
      c.mode === "clone"
        ? `Committed ${c.short ?? ""} on ${c.branch ?? "the branch"}. Push it, then post the “Fixed in” reply.`
        : `Committed ${c.short ?? ""} to an app branch. Run the two commands in your clone.`,
    );
    const key = reveal(s);
    focusTo.current = key && `fxc-${key}`;
    if (c.mode === "clone") setTarget(null);
  };

  // target: the card to focus after the undo. null: the focus stays, as in the apply dialog.
  const undo = async (c: FixCommitDto, target: FixTarget | null) => {
    if (undoing.has(c.id)) return;
    setUndoing((s) => new Set(s).add(c.id));
    try {
      const r = await undoFix(c.id);
      put(r);
      announce(r.mode === "clone" ? `Undone. Your clone is back at ${shortHash(r.before)}.` : "Undone. The app branch is deleted.");
      if (target !== null) focusAfter({ id: `fx-${cardKey(target)}`, block: "nearest", flash: false });
    } catch (e) {
      toast.add({ title: "The undo did not run", description: failText(e) });
    } finally {
      refresh();
      setUndoing((s) => {
        const out = new Set(s);
        out.delete(c.id);
        return out;
      });
    }
  };

  // "Don't fix" with a reason, or its undo with reason null. The card keeps the focus, so a keyboard user stays at the outcome.
  // focus: the element that takes the focus after it. The Verdicts screen keeps the focus in its row.
  const decline = async (t: FixTarget, run: number, reason: string | null, focus = `fx-${cardKey(t)}`) => {
    const key = cardKey(t);
    if (declining.has(key)) return false;
    setDeclining((s) => new Set(s).add(key));
    const at = t.kind === "thread" ? { run, thread: t.id } : { run, finding: t.id };
    try {
      if (reason === null) await undeclineFix(at);
      else {
        await declineFix({ ...at, reason });
        reasons.delete(key);
      }
      announce(
        reason === null
          ? "Undone. The proposal is back."
          : t.kind === "thread"
            ? "Declined. A “Won't fix” reply draft is in the thread."
            : "Declined. The finding is discarded.",
      );
      focusAfter({ id: focus, block: "nearest", flash: false });
      return true;
    } catch (e) {
      toast.add({ title: reason === null ? "The undo did not run" : "The decline did not save", description: failText(e) });
      return false;
    } finally {
      refresh();
      setDeclining((s) => {
        const out = new Set(s);
        out.delete(key);
        return out;
      });
    }
  };

  const { meta, hints, onLog } = o;
  const onLogRef = useRef(onLog);
  onLogRef.current = onLog;
  const copyPrompt = async (thread: number) => {
    const t = threads.current.find((x) => x.id === thread);
    if (!t) return null;
    const newest = t.last && t.last.id !== t.root.id ? t.last : null;
    const text = handoffText({
      pr: prKey(pr),
      branch: pr.sourceBranch,
      place: t.anchor && { path: t.anchor.path, line: t.anchor.line },
      root: { id: t.root.id, author: t.root.who.name, text: t.root.text ?? "" },
      newest: newest && { id: newest.id, author: newest.who.name, text: newest.text ?? "" },
    });
    const copied = await copyText(text);
    if (copied) announce("Copied the prompt.");
    const path = await qc
      .fetchQuery({ queryKey: cloneKey(pr.id), queryFn: () => getClone(pr.id), staleTime: 30_000 })
      .then((c) => c.path)
      .catch(() => null);
    // runner.login is the command that signs the runner in. Its first word is the command of the runner.
    const command = meta.runner.login.split(" ")[0] ?? meta.runner.short;
    const next = `Open a terminal in ${path ?? `your clone of ${repoOf(pr)}`}, run ${command}, and paste.`;
    return copied ? { next } : { next, text };
  };
  // A tick asks for the edit, so its comment goes to Fix. Without that, the bar would leave out a ticked edit.
  const tickEdits = (ids: number[], on: boolean) => {
    setTicks((m) => new Map([...m, ...ids.map((id) => [id, on] as const)]));
    if (on)
      pick([...new Set((list ?? []).flatMap((f) => f.edits.flatMap((e) => (e.thread && ids.includes(e.id) ? [e.thread] : []))))], "fix");
  };
  const setMany = useCallback((ids: number[], on: boolean) => acts.current.tickEdits(ids, on), []);
  // The newest actions. The stable ctx calls them, so a card never runs a stale one.
  const acts = useRef({ undo, decline, again, copyPrompt, tellRun, resend, tickEdits, closeSheet });
  acts.current = { undo, decline, again, copyPrompt, tellRun, resend, tickEdits, closeSheet };
  // focus: the element that takes the focus after the start, because the button leaves its place.
  const tellActs = useCallback(
    (focus: (t: FixTarget | undefined) => string): TellActs => ({
      pr: pr.id,
      short: meta.runner.short,
      ...told.current,
      send: (at, text, output) => acts.current.tellRun(at, { text, ...(output && { output }) }, false, focus(at[0])),
      resend: (t, turn, anyway) => void acts.current.resend(t, turn.run, anyway, focus(t)),
    }),
    [meta, pr.id],
  );
  // Stable, so the memo cards render again only when their own data changes.
  const ctx = useMemo<FixCtx>(
    () => ({
      meta,
      hints,
      announce,
      onLog: (r) => onLogRef.current(r),
      onTick: (id, on) => acts.current.tickEdits([id], on),
      onUndo: (c, target) => void acts.current.undo(c, target),
      onDecline: (t, run, reason) => acts.current.decline(t, run, reason),
      onUndecline: (t, run) => void acts.current.decline(t, run, null),
      onAgain: (t, anyway) => acts.current.again(t, anyway),
      onPrompt: (thread) => acts.current.copyPrompt(thread),
      onDraft: (item) => focusAfter({ id: `rd-${item}`, block: "nearest", flash: true }),
      reasons,
      tell: tellActs((t) => (t ? `fx-${cardKey(t)}` : "")),
    }),
    [meta, hints, announce, focusAfter, tellActs, reasons],
  );

  const { replies } = o;
  const cards = useMemo(() => {
    if (!author) return NO_CARDS;
    // jobs.ts fixThreads refuses a resolved thread and one without a live message.
    const of = o.threads.map((t) => ({ id: t.id, tellable: t.turn !== "resolved" && !!t.last }));
    return fixCards("thread", of, list, asked, ticks, undoing, replies, declining, rework, ctx);
  }, [author, o.threads, list, asked, ticks, undoing, replies, declining, rework, ctx]);
  const findingCards = useMemo(() => {
    if (!author) return NO_CARDS;
    // jobs.ts fixFindings: a follow-up also takes a finding that a fix commit closed.
    const of = o.findings.map((f) => ({
      id: f.id,
      status: f.status,
      from: f.payload.carried?.from,
      tellable: fixable(f) || (f.status === "discarded" && !!f.payload.fixed && f.anchor !== null),
    }));
    return fixCards("finding", of, list, asked, ticks, undoing, replies, declining, rework, ctx);
  }, [author, o.findings, list, asked, ticks, undoing, replies, declining, rework, ctx]);
  const places = useMemo(
    () => new Map(o.findings.flatMap((f) => (f.anchor ? [[f.id, `${f.anchor.path}:${lineText(f.anchor)}`] as const] : []))),
    [o.findings],
  );

  // The bar and the panel take the same comments (judge.ts takesEdits). A finding, or a comment without a row, has no choice to follow.
  const out = new Set(judged.rows.flatMap((r) => (takesEdits(r, picks) ? [] : [r.thread])));
  const free = (list ?? []).flatMap((f) => {
    if (f.run.status === "running") return [];
    const s = selection(list ?? [], f, ticks, rework, out);
    return s.edits.length ? [{ f, s }] : [];
  });
  // The open panel has its own Apply, so the Apply parts of the bar wait until it closes (docs/plans/ui-polish-design.md section 6).
  const applies = sheet === null ? free : [];
  // The folder of this PR: the worktree of the clone with the source branch, else the clone.
  const prClone = useClone(pr.id, author && free.length > 0).data;
  const folder = prClone?.problems.some((p) => p.kind === "missing") ? undefined : prClone?.path;
  // A fix run outside the chain. The strip shows the fix step of the chain. The run that this page started shows before GET /fixes lists it.
  const fixing = list?.find((f) => f.run.status === "running")?.run;
  const runningRun = fixing ? (fixing.judge ? null : fixing.id) : asked && !list?.some((f) => f.run.id === asked.run) ? asked.run : null;
  const points = asked && asked.run === runningRun ? asked.threads.length + asked.findings.length : 0;
  // Review edits: the card of the first ticked edit.
  const reviewEdits = (s: Pick<ApplyTarget, "threads" | "findings" | "first">) => {
    const key = reveal(s);
    if (key) focusAfter({ id: `fx-${key}`, block: "start", flash: true });
  };
  // ---------- Screen 2: the batch actions and the flow ----------
  const batch = judgeBatch(judged.rows, picks);
  // One commit holds the edits of one fix run, so Apply takes the newest run of the Fix rows, with the comments that the bar names.
  // When every edit is unticked, the button stays and says why it does nothing.
  const inBar = free.find(({ s }) => s.threads.some((t) => batch.apply.includes(t)));
  const applyRun = inBar?.f ?? list?.find((f) => batch.apply.some((t) => verdicts.get(t)?.fix === f.run.id)) ?? null;
  const applyThreads = inBar
    ? inBar.s.threads.filter((t) => batch.apply.includes(t))
    : applyRun
      ? batch.apply.filter((t) => verdicts.get(t)?.fix === applyRun.run.id)
      : [];
  const shown = { ...batch, apply: applyThreads };
  const flow = flowOf(chain, judged.rows, shown, picks, {
    starting: startJudge.isPending,
    fixing: runningRun !== null,
    applying: target !== null,
  });
  const toPick = (ticks: Iterable<string>) => setSheet((p) => p && { ...p, view: "pick", ticks: new Set(ticks) });
  const threadTicks = (ids: number[]) => ids.map((t) => tick("thread", t));
  const ended = flow === "stopped" || flow === "failed";
  const rejudge = ended && chain ? chain.chain.threads.filter((t) => judgeAgain.has(t)) : [];
  const reworks = rework && `Reworking ${plural(rework.threads.length + rework.findings.length, "fix", "fixes")}…`;
  const progress: Progress = {
    steps: chainSteps(chain, flow, rework !== null),
    text: flow === "fixing" && !chain?.running ? (reworks ?? "Proposing fixes…") : ended || chain?.running ? chainText(chain) : null,
    run: chain?.running || ended ? (chain?.run ?? null) : flow === "fixing" ? runningRun : null,
    tools: o.meta.tools,
    onLog: o.onLog,
    onAgain: rejudge.length ? () => toPick(threadTicks(rejudge)) : null,
  };
  const part = "inline-flex flex-wrap items-center gap-x-3 gap-y-2";
  // The Verdicts screen has its own strip, so the bar part shows only without that screen.
  const judgeBar =
    sheet?.view === "verdicts" ? null : chain?.running ? (
      <ChainProgress p={progress} bar />
    ) : flow === "ready" ? (
      <span data-judgebar className={part}>
        <span className="inline-flex items-center gap-1.5 text-ink-2">
          <Gavel aria-hidden className={icon} />
          {verdictsText(shown, judged.rows, picks)}
        </span>
        <Button variant="link" size="sm" className="rl-hit h-auto px-0" onClick={() => showSheet([], false, "verdicts")}>
          Show verdicts
        </Button>
      </span>
    ) : null;
  const bar = (at: LeadAttrs) =>
    author &&
    (judgeBar !== null || runningRun !== null || applies.length > 0) && (
      <>
        {judgeBar}
        {runningRun !== null && (
          <span data-fixbar className={part}>
            <span className="inline-flex items-center gap-1.5 text-ink-2">
              <LoaderCircle aria-hidden className={`${icon} animate-spin`} />
              {reworks ?? `Fix: checking ${points ? plural(points, "point") : "the points"} and proposing edits`}
            </span>
            <Button variant="link" size="sm" className="rl-hit h-auto px-0" onClick={() => o.onLog(runningRun)}>
              Log
            </Button>
          </span>
        )}
        {applies.map(({ f, s }, i) => (
          <span key={f.run.id} data-fixbar className={part}>
            <span className="inline-flex items-center gap-1.5 text-ink-2">
              <Wrench aria-hidden className={icon} />
              {f.run.consult ? "Fix from your session" : "Fix"}: {plural(f.edits.length, "edit")} proposed
            </span>
            {s.first && (
              <Button variant="link" size="sm" className="rl-hit h-auto px-0" onClick={() => reviewEdits(s)}>
                Review edits
              </Button>
            )}
            {i === 0 && folder && <CloneFolder pr={pr.id} path={folder} worktree icons />}
            <Button
              id={`fix-apply-${f.run.id}`}
              size="sm"
              {...(i === 0 ? at : { variant: "outline" })}
              onClick={() => {
                focusTo.current = null;
                setTarget({ run: f.run.id, ...s });
              }}
            >
              {applyText(s.edits.length, s.threads.length, s.findings.length)}
            </Button>
          </span>
        ))}
      </>
    );

  const proposeChosen = () => {
    if (start.isPending || !batch.propose.length) return;
    runFor(batch.propose, [], null, batch.anyway);
  };
  const applyChosen = () => {
    if (!applyRun) return;
    // The edit ticks of the cards count, as in the bar: an unticked edit stays out. An untouched edit of an older run is unticked.
    const edits = chosenEdits(list ?? [], applyRun, ticks, rework).filter((e) => e.thread !== undefined && applyThreads.includes(e.thread));
    if (!edits.length) return void toast.add({ title: "Each edit of these comments is unticked. Tick an edit under its thread first." });
    const first = edits[0]?.thread;
    closeSheet();
    focusTo.current = null;
    setTarget({
      run: applyRun.run.id,
      edits: edits.map((e) => e.id),
      threads: applyThreads,
      findings: [],
      first: first === undefined ? null : { kind: "thread", id: first },
    });
  };
  const acceptChosen = async () => {
    if (accepting || !batch.accept.length) return;
    setAccepting(true);
    let done = 0;
    try {
      for (const it of batch.accept) {
        const r = await sendItem(it.id, { action: "accept", revision: it.revision });
        if ("item" in r) done++;
      }
    } catch (e) {
      toast.add({ title: "Some replies were not accepted", description: failText(e) });
    } finally {
      setAccepting(false);
      void qc.invalidateQueries({ queryKey: replyKey(pr.id) });
      void qc.invalidateQueries({ queryKey: planKey(pr.id) });
    }
    const left = batch.accept.length - done;
    announce(
      left
        ? `Accepted ${plural(done, "reply", "replies")}. ${plural(left, "draft")} changed in another page. Check them in the threads.`
        : `Accepted ${plural(done, "reply", "replies")}. They post only after your confirm.`,
    );
  };
  const panelTell = useMemo(() => tellActs(() => "judge-state"), [tellActs]);
  // The card of a cited thread and the brief are in the page, so the panel closes first.
  const talkCtx = useMemo<TalkCtx>(() => {
    const leave = () => acts.current.closeSheet();
    const { cite, onBrief } = o.talk.ctx;
    return {
      ...o.talk.ctx,
      onBrief: onBrief && (() => (leave(), onBrief())),
      cite: { ...cite, go: (t) => (leave(), cite.go(t)) },
    };
  }, [o.talk.ctx]);
  const rowActs = {
    talk: {
      ctx: talkCtx,
      open: talks,
      busy: o.talk.busy,
      onToggle: (t: number) => {
        const closes = talks.has(t);
        setTalks((s) => {
          const out = new Set(s);
          if (!out.delete(t)) out.add(t);
          return out;
        });
        const name = threadTalk(pr.id, t);
        focusAfter({ id: closes ? `talk-link-${name}` : `talk-${name}-box`, block: "nearest", flash: false });
      },
      onTake: (r: JudgeRow, rev: ReviewItemDto) => r.draft && o.talk.take(rev, r.draft, `jr-${r.thread}-head`),
      onKeep: (r: JudgeRow, rev: ReviewItemDto) => o.talk.keep(rev, `jr-${r.thread}-head`),
    },
    onDecline: (r: { thread: number }, run: number, reason: string) =>
      void decline({ kind: "thread", id: r.thread }, run, reason, `jr-${r.thread}-head`).then((ok) => {
        if (!ok) return;
        unpick([r.thread]);
      }),
    reasons,
    tell: panelTell,
    onShow: (r: { thread: number }) => {
      closeSheet();
      o.show([r.thread]);
      focusAfter({ id: `t-${r.thread}`, block: "start", flash: true });
    },
  };
  const declineKeys = new Set([...declining].flatMap((k) => (k.startsWith("f") ? [] : [Number(k)])));

  // Screen 1 start buttons: Judge for the reviewer comments, Propose fixes for your own threads and findings. The first one with rows
  // is the primary.
  const starts = [
    ...(judgeK > 0 || proposeM === 0
      ? [
          {
            id: "judge-start",
            whyId: "judge-why",
            text: `Judge ${plural(judgeK, "comment")}`,
            why: judgeWhy,
            run: judge,
            starting: startJudge.isPending || startSession.isPending,
            primary: true,
          },
        ]
      : []),
    ...(proposeM > 0
      ? [
          {
            id: "fix-propose",
            whyId: "fix-why",
            text: `Propose fixes for ${proposeM}`,
            why: reason,
            run: propose,
            starting: start.isPending,
            primary: judgeK === 0,
          },
        ]
      : []),
  ].map((x) => ({ ...x, ref: x.primary ? primary : undefined }));
  const view = sheet?.view ?? "pick";
  const onPrimary = () => {
    if (view === "pick") return (starts.find((x) => x.primary) ?? starts[0])?.run();
    if (shown.propose.length) return proposeChosen();
    if (shown.apply.length) return applyChosen();
    if (shown.accept.length) void acceptChosen();
  };
  const toggle = (key: string, on: boolean) => {
    const row = tickRows().find((r) => r.key === key);
    if (row) setTickPicks((m) => new Map(m).set(key, { on, seen: row.seen }));
    setSheet((p) => {
      if (!p) return p;
      const out = new Set(p.ticks);
      if (on) out.add(key);
      else out.delete(key);
      return { ...p, ticks: out };
    });
  };

  const dialog = author && (
    <>
      <JudgeSheet
        opened={sheet?.n ?? 0}
        instant={keyed}
        prKey={prKey(pr)}
        view={view}
        initialFocus={view === "pick" ? primary : verdictFocus}
        onPrimary={onPrimary}
        onClose={closeSheet}
        note={leftOut}
        onAct={() => setLeftOut(null)}
        body={
          view === "pick" ? (
            <PickBody targets={targets} ticks={sheetTicks} need={need} over={over} verdicts={verdicts} onTick={toggle} />
          ) : (
            <VerdictsBody
              rows={judged.rows}
              picks={picks}
              open={opened}
              progress={progress}
              onChoice={(t, c) => pick([t], c)}
              onOpen={(t) =>
                setOpened((s) => {
                  const out = new Set(s);
                  if (!out.delete(t)) out.add(t);
                  return out;
                })
              }
              acts={rowActs}
              declining={declineKeys}
            />
          )
        }
        footer={
          view === "pick" ? (
            <PickFooter
              options={options}
              with={bySession ? "session" : "app"}
              onWith={setWith}
              fix={fixAfter}
              onFix={setFixAfter}
              starts={starts}
              verdicts={judged.rows.length}
              onVerdicts={() => setSheet((p) => p && { ...p, view: "verdicts" })}
              onClose={() => {
                dropTicks();
                closeSheet();
              }}
              onConsult={() => {
                closeSheet();
                o.onConsult();
              }}
            />
          ) : (
            <VerdictsFooter
              batch={shown}
              waits={waits}
              starting={start.isPending}
              onPropose={proposeChosen}
              onApply={applyChosen}
              onAccept={() => void acceptChosen()}
              accepting={accepting}
              primaryRef={verdictFocus}
              extra={
                <>
                  <span className="flex-1" />
                  <Button
                    id="judge-more"
                    variant="ghost"
                    size="sm"
                    className="text-ink-2"
                    onClick={() => toPick(withTicks(threadTicks(judged.need.slice(0, MAX_REPLY_THREADS)), tickPicks, tickRows()))}
                  >
                    Judge more comments
                  </Button>
                  <Button variant="outline" onClick={closeSheet}>
                    Close
                  </Button>
                </>
              }
            />
          )
        }
      />
      <ApplyDialog
        target={target}
        pr={pr.id}
        prNumber={pr.prId}
        repo={repoOf(pr)}
        fixes={list ?? []}
        places={places}
        clone={{ data: clone.data, error: clone.error, refetch: () => void clone.refetch() }}
        onCommitted={committed}
        onRefused={(s) => {
          // A failed commit holds the edits, so the bar can go. The focus then goes to the card of the edits.
          const key = reveal(s);
          focusTo.current = key && `fx-${key}`;
          refresh();
        }}
        onClose={() => setTarget(null)}
        ctx={ctx}
        focusTo={() => focusTo.current}
      />
    </>
  );

  return {
    button: (at) =>
      entry !== "none" && (
        <Hint
          label={
            entry === "task"
              ? o.task?.sort
                ? `Opens the task and starts the sort of the comments. ${o.meta.runner.short} works on this branch only in the task. Key: F.`
                : `Opens the task at this pull request. ${o.meta.runner.short} works on this branch only in the task. Key: F.`
              : "Judge the reviewer comments, then fix them or push back. Key: F. The f key opens it with the current thread."
          }
        >
          <JudgeButton
            task={entry === "task" ? (o.task?.sort ? "sort" : "open") : undefined}
            count={count}
            onClick={() => open()}
            {...at}
          />
        </Hint>
      ),
    need: count,
    ready: author && applies.length > 0,
    cards,
    findingCards,
    bar,
    dialog,
    sheetOpen: sheet !== null,
    closeSheet,
    fixes: list,
    open,
    openFinding,
    openWith,
    openVerdicts,
    copyPrompt,
    ticks,
    tick: setMany,
    chooseFix: (thread) => pick([thread], "fix"),
    startAgain,
    starting: { fix: start.isPending, judge: startJudge.isPending },
    chooseVerdict: (rev) => pick([replyOf(rev).thread], verdictChoice(replyOf(rev))),
    again: (t, anyway) => acts.current.again(t, anyway),
  };
}
