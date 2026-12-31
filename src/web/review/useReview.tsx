// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The review half of the detail (plan v3 WP11, replies.md WP18, pr-view-v4 2.6): buttons, brief, run record, drafts, questions,
// reply drafts, and run log for one PR.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { type CommitDto, type MetaDto, MOVED_ON, type PrRow, type ReviewItemDto, type RunDetail, type RunDto } from "../../shared/dto";
import { undecided } from "../../shared/outcome";
import { MovedOn, useAskDrafts, useAsks, useStartAsk } from "../ask/data";
import { type ConsultUi, useConsult } from "../consult/Consult";
import type { Card } from "../diff/model";
import { type FixUi, type TaskEntry, useFix } from "../fix/FixBar";
import type { Layer } from "../keys";
import { useMeta } from "../meta";
import { type Lead, leadAttrs } from "../pr/lead";
import { putNote, useNoteSend } from "../pr/Notes";
import type { ThreadTalkEntry } from "../pr/Thread";
import { ordered, type ThreadModel } from "../pr/threads";
import { usePosts } from "../publish/data";
import { Hint, type Hints } from "../shell/Hint";
import { failText, prKey } from "../shell/model";
import { BriefComposer, ReviewButton } from "./Brief";
import { Talk, type TalkCtx, TalkMenu, ThreadTalk } from "./Discuss";
import { type DraftCtx, Drafts } from "./Drafts";
import { useCancelRun, usePrRuns, useReplyDrafts, useRun } from "./data";
import { talkThreads } from "./discuss-model";
import type { OpenSettings } from "./LimitText";
import { kindRuns, latestExplain, latestReview, leadRun, liveProposal, noCard, replyMap, replyOf, withQuestions } from "./model";
import { DraftRepliesButton, type Held, heldText, type RepliesMenu, type ReplyCtx } from "./ReplyDraft";
import { ReviewHint } from "./ReviewNote";
import { RunRecord } from "./RunLine";
import { RunLog } from "./RunLog";
import { TaskChips } from "./TaskChips";
import { useRunLog } from "./useRunLog";
import { useRunRecord } from "./useRunRecord";
import { RereviewButton, useStart } from "./useStart";
import { useThreadCards } from "./useThreadCards";
import { NO_ITEMS, useTriage } from "./useTriage";
import { useWaitLines, WaitNote } from "./Waits";
// flash: mark the target as a jump target. It gets a static highlight while it holds the focus, with no animation.
export type Focus = { id: string; block: ScrollLogicalPosition; flash: boolean };

export type ReviewApi = {
  // Keys r and Shift+R: open the brief.
  rerun(): void;
  // Key c (plan r2 UI-RR): open the brief for a review of the commits since the newest review run.
  rereview(): void;
  brief(): void;
  drafts(): void;
  log(): void;
  // The log sheet of one run, such as an ask run (plan r2 UI-ASK). raw: show its raw output.
  openRunLog(run: number, raw?: boolean): void;
  // Keys a, e, and d act on the draft, question, or reply draft that holds the focus (prototype/v3 triageKey).
  triage(key: "accept" | "edit" | "discard"): void;
  // A reply-draft run for one thread (replies.md step 6).
  draftReply(thread: number): void;
  // Keys f and F (plan pr-view-v4 section 6): Judge comments. thread absent: the default ticks. null: no current thread.
  // key: a shortcut key opens the list, so it shows no animation.
  fix(thread?: number | null, key?: boolean): void;
  // Key f on a finding draft: Judge comments with only that finding ticked.
  fixFinding(id: number, key?: boolean): void;
  // Judge comments on its Verdicts screen.
  verdicts(): void;
  // Plan r2 UI-DIFF: opens a draft and focuses it, for "Go to draft" in the diff.
  openDraft(id: number): void;
  // Key t (docs/plans/review-v2/spec.md sections 2.1 and 2.20): the talk about the focused finding or question, or about the posted
  // finding of the focused thread, with the focus in its box.
  discuss(): void;
  // The layer that Esc closes first, for focus at target.
  layer(target: EventTarget | null): Layer;
  close(layer: Exclude<Layer, null>): void;
};

export type ReviewUi = {
  // The run buttons and the main button (pr/lead.ts). filled: leadAttrs. post: the Post button while it leads.
  action: (lead: Lead, filled: boolean, post: ReactNode) => ReactNode;
  // The drafts that wait for a decision, for the lead. rereview: the server takes a re-review. reviewing: a review runs, starts, or waits.
  open: number;
  rereview: boolean;
  reviewing: boolean;
  // A review of this PR waits for a run slot.
  waits: boolean;
  // Draft replies for the More menu of a narrow layout, where the action bar leaves out its button. null: the PR has no thread.
  replies: RepliesMenu | null;
  brief: ReactNode;
  // Above the first section: the waiting review, the review that did not start, or the hint on your own PR without a review.
  hint: ReactNode;
  // The review row, and the rows of the other run kinds. Without a review row, run holds every row and runs shows nothing.
  run: ReactNode;
  runs: ReactNode;
  // A review run exists, so the run record and the Drafts go before the Description (docs/plans/ui-polish-design.md section 1).
  reviewed: boolean;
  // The open drafts and questions of the newest review run, for the status strip.
  draftCount: number;
  drafts: ReactNode;
  // The first finding or question that is not discarded, in screen order. null: none. undefined: the newest review still loads.
  firstDraft: number | null | undefined;
  // The reply draft card of each thread, keyed by thread ID.
  cards: ReadonlyMap<number, ReactNode>;
  // The threads of posted findings: the More item that opens the talk, and the open talk.
  talks: ReadonlyMap<number, ThreadTalkEntry>;
  // The threads with a reply draft that the user can accept, or one on the way. Their footer has no Draft reply.
  drafted: ReadonlySet<number>;
  // The threads with an open re-check proposal whose code the re-check did not find. Their excerpt is old code.
  codeGone: ReadonlySet<number>;
  sheet: ReactNode;
  api: ReviewApi;
  // Plan r2 UI-DIFF: the finding drafts, the source head of their run, and the reply draft of each thread. checked: the run had the
  // check step, so each draft card shows its check chip. why: uncheckedWhy of the run.
  diff: { drafts: ReviewItemDto[]; head: string | null; replies: ReadonlyMap<number, ReviewItemDto>; checked: boolean; why: string | null };
  // Plan pr-view-v4 2.11 and 2.12: the fix parts of the bottom bar, the Judge comments sheet and the apply dialog, and the runner prompt.
  fix: Pick<FixUi, "bar" | "need" | "ready" | "dialog" | "sheetOpen" | "copyPrompt">;
  // docs/plans/session-consult.md parts A to C: the More menu items, the Judge comments footer link, the session run row, and their dialogs.
  consult: ConsultUi;
};

// A new run shows its line at once. Its log and items come with the next fetch.
// A synced push changes only `stale`, with no run event. Then only the runs list refetches (live.ts), so `stale` comes from it.
const detailOf = (r: RunDto | null, d: RunDetail | undefined): RunDetail | null =>
  r ? (d?.run.id === r.id ? { ...d, run: { ...d.run, stale: r.stale } } : { run: r, events: [], items: [] }) : null;

// The box of the talk about a finding or a question (Discuss.tsx Talk).
const boxOf = (item: number) => `talk-${item}-box`;

const without = (s: ReadonlySet<number>, v: number): ReadonlySet<number> => {
  if (!s.has(v)) return s;
  const out = new Set(s);
  out.delete(v);
  return out;
};

export function useReview(
  pr: PrRow,
  o: {
    commits: CommitDto[] | undefined;
    threads: ThreadModel[];
    hints: Hints;
    now: number;
    focusAfter: (f: Focus) => void;
    // Opens and shows a thread, so its reply draft card mounts.
    reveal: (thread: number) => void;
    // Opens these threads without a focus change, so their fix cards mount.
    show: (threads: number[]) => void;
    announce: (text: string) => void;
    onSettings: () => void;
    // Opens Settings, Task IDs: "Set up task IDs" in the brief.
    onTaskIds: () => void;
    // Opens the settings at one profile: "Edit <profile>" in the brief.
    onProfile: (id: string) => void;
    // Opens a Settings section: a limit hint in a run message.
    onSection: OpenSettings;
    // Focuses the line of a draft or a thread in the diff.
    showInDiff: (card: Card) => void;
    // Opens the Explain page: "Open the walkthrough" on the Explain row of the run record.
    openExplain: () => void;
    // Opens the Ask panel at one answer: "Show the answer" on the Ask row of the run record.
    openAsk: (run: number) => void;
    // Opens a changed file in the Files diff: the unread files of Details.
    openFile: (path: string) => void;
    // AC-B397: the live task part of the PR. null: the PR has no such part.
    task: TaskEntry | null;
  },
): ReviewUi {
  const meta = useMeta().data as MetaDto;
  const runsQ = usePrRuns(pr.id);
  const prRuns = runsQ.data;
  // R14: the run list shows the newest run of each kind. The newest review run drives the drafts, the summary, and the brief.
  const newest = leadRun(prRuns);
  const latest = latestReview(prRuns);
  const kinds = kindRuns(prRuns);
  const run = useRun(latest?.id ?? null);
  // docs/plans/review-v2/spec.md section 3.1: the questions of the newest explain run with a result join the Drafts, marked From Explain.
  const explainRun = latestExplain(prRuns);
  const explained = useRun(explainRun?.id ?? null);
  const replies = useReplyDrafts(pr.id);
  // docs/plans/review-v2/task-comments.md section 3.8: the replies that only the live task edits and posts.
  const openTask = useRef(o.task?.open);
  openTask.current = o.task?.open;
  const { key: taskKey, takes = null } = o.task ?? {};
  const held = useMemo<Held | null>(
    () => (takes && taskKey !== undefined ? { key: taskKey, threads: takes, open: (thread) => openTask.current?.(null, thread) } : null),
    [takes, taskKey],
  );
  const cancel = useCancelRun();
  const { focusAfter } = o;
  const runsSettled = !runsQ.isPending && (runsQ.isFetchedAfterMount || !runsQ.isFetching);
  const st = useStart(pr, { meta, latest, newest, commits: o.commits, runsSettled, threads: o.threads, announce: o.announce, focusAfter });
  const runLog = useRunLog(latest, newest);
  const { log, openLog, closeLog } = runLog;

  const detail = detailOf(latest, run.data);
  const reviewItems = detail?.items ?? NO_ITEMS;
  const explainItems = explained.data?.run.id === explainRun?.id ? explained.data?.items : undefined;
  const askItems = useAskDrafts(pr.id).data;
  const asks = useAsks(pr.id).data;
  const items = useMemo(() => withQuestions(reviewItems, explainItems, askItems), [reviewItems, explainItems, askItems]);
  const replyItems = replies.data ?? NO_ITEMS;
  const summary = detail?.run.summary;
  // useFix comes after useTriage.
  const onVerdict = useRef((_: ReviewItemDto) => {});
  const tr = useTriage(pr, {
    meta,
    items,
    summary,
    replyItems,
    threads: o.threads,
    held,
    announce: o.announce,
    focusAfter,
    onVerdict: (rev) => onVerdict.current(rev),
  });
  const { triage, ds, qs, groups, list, openDraft, triageCtx, onTriage } = tr;

  const onLog = useRef(openLog);
  onLog.current = openLog;
  const onDraft = useRef(st.draftReplies);
  onDraft.current = st.draftReplies;
  const onShow = useRef(o.showInDiff);
  onShow.current = o.showInDiff;
  const author = pr.role === "AUTHOR";
  // useFix comes after the drafts context, so the Fix action of a draft reads it through this ref.
  const onFix = useRef((_: number) => {});
  // The questions ask the author. On your own PR, the runner asks you as the author.
  const asker = pr.role === "AUTHOR" ? "the author" : ((pr.authorName ?? pr.authorSlug ?? "the author").split(/\s+/)[0] ?? "the author");
  const { toggleDraft } = tr;
  const checked = groups.checked;
  const why = groups.why;
  const explainId = explainRun?.id ?? null;

  // ---------- Note suggestions and cites on the draft cards (docs/plans/review-v2/spec.md section 2.7) ----------
  const noteSend = useNoteSend(pr.id);
  const sendNote = useRef(noteSend);
  sendNote.current = noteSend;
  const [noteBusy, setNoteBusy] = useState<ReadonlySet<number>>(new Set());
  const { announce, reveal } = o;
  const notes = useMemo<ReplyCtx["notes"]>(
    () => ({
      busy: noteBusy,
      // The card keeps the focus: the Notes block is far above it.
      choose: async (n, state, card) => {
        setNoteBusy((b) => new Set(b).add(n.id));
        const r = await sendNote.current(() => putNote(n.id, { version: n.version, state }));
        setNoteBusy((b) => new Set([...b].filter((x) => x !== n.id)));
        if (r.error) return void toast.add({ title: r.error });
        announce(state === "kept" ? "Note kept." : "Suggestion dismissed.");
        focusAfter({ id: card, block: "nearest", flash: false });
      },
    }),
    [noteBusy, announce, focusAfter],
  );
  const cite = useMemo<ReplyCtx["cite"]>(
    () => ({
      name: (thread) => {
        const t = o.threads.find((x) => x.id === thread);
        return t?.last ? (t.root.who.me ? "you" : t.root.who.name) : null;
      },
      go: reveal,
    }),
    [o.threads, reveal],
  );

  // The talks about findings and about verdicts use one context.
  const onBrief = useRef(st.openBrief);
  onBrief.current = st.openBrief;
  const talkCtx = useMemo<TalkCtx>(
    () => ({
      pr: pr.id,
      meta,
      announce,
      onLog: (run) => onLog.current(null, false, run),
      onBrief: () => onBrief.current(),
      toDraft: (id) => focusAfter({ id: `rd-${id}`, block: "nearest", flash: true }),
      notes,
      cite,
    }),
    [pr.id, meta, announce, focusAfter, notes, cite],
  );

  // ---------- Fix it (plan r3 UI-FIX) ----------
  // useConsult comes after useFix, so the Judge comments sheet reads it through these refs.
  const onConsult = useRef(() => {});
  const onSession = useRef((_: number) => {});
  // Screen order (AC-R25), so the finding rows of the panel follow the Drafts list.
  const inOrder = useMemo(() => [...groups.main, ...groups.fold, ...groups.preexisting, ...groups.hidden], [groups]);
  const fix = useFix(pr, {
    meta,
    hints: o.hints,
    threads: o.threads,
    replies: replies.data,
    findings: inOrder,
    profile: {
      id: st.state.profile,
      name: st.state.name,
      explain: meta.profiles.find((p) => p.id === st.state.profile)?.explain ?? false,
    },
    synced: pr.synced,
    announce: o.announce,
    focusAfter,
    onLog: (id) => openLog(null, false, id),
    slotTaken: st.slotTaken,
    runWaits: st.runWaits,
    refused: st.refused,
    show: o.show,
    showFindings: tr.showFindings,
    onConsult: () => onConsult.current(),
    onSession: (run) => onSession.current(run),
    task: o.task,
    talk: {
      ctx: talkCtx,
      busy: triage.busy,
      take: (rev, mine, focus) => onTriage.current.takeRevision(rev, mine, focus),
      keep: (rev, focus) => onTriage.current.keepMine(rev, focus),
    },
  });
  onVerdict.current = fix.chooseVerdict;
  onFix.current = fix.openFinding;
  const consult = useConsult(pr, { announce: o.announce, openFix: fix.openWith });
  onConsult.current = () => consult.copy("fix-btn");
  onSession.current = (run) => consult.session("fix-btn", run);

  // ---------- Talks about findings (docs/plans/review-v2/spec.md section 2.1) ----------
  // items: the findings with an open talk under their card. threads: the threads of posted findings with an open talk under them.
  const [talkItems, setTalkItems] = useState<ReadonlySet<number>>(() => new Set());
  // The posted findings with an open talk under their thread (spec.md section 2.21: a general comment can have several).
  const [talkPosted, setTalkPosted] = useState<ReadonlySet<number>>(() => new Set());
  const posts = usePosts(pr.id).data;
  const talkable = useMemo(() => talkThreads(posts), [posts]);
  const { openDraft: showDraft } = tr;
  // openDraft opens the fold of the finding and its row. The focus then goes to the box.
  const openTalk = useCallback(
    (id: number) => {
      showDraft(id);
      setTalkItems((s) => (s.has(id) ? s : new Set(s).add(id)));
      focusAfter({ id: boxOf(id), block: "nearest", flash: false });
    },
    [showDraft, focusAfter],
  );
  const talkOpen = useRef(talkItems);
  talkOpen.current = talkItems;
  // Stable, so a change of the threads or the notes renders again only the cards with an open talk.
  const talk = useMemo<DraftCtx["talk"]>(
    () => ({ toggle: (id) => (talkOpen.current.has(id) ? setTalkItems((s) => without(s, id)) : openTalk(id)) }),
    [openTalk],
  );
  const talkCards = useMemo(() => {
    const out = new Map<number, ReactNode>();
    for (const id of talkItems) {
      const it = ds.find((x) => x.id === id) ?? qs.find((x) => x.id === id);
      const close = () => {
        setTalkItems((s) => without(s, id));
        focusAfter({ id: `talk-link-${id}`, block: "nearest", flash: false });
      };
      if (it) out.set(id, <Talk it={it} onClose={close} ctx={talkCtx} />);
    }
    return out;
  }, [talkItems, ds, qs, talkCtx, focusAfter]);
  const openThreadTalk = (thread: number, item: number) => {
    if (!talkable.get(thread)?.items.includes(item)) return;
    o.show([thread]);
    setTalkPosted((s) => (s.has(item) ? s : new Set(s).add(item)));
    focusAfter({ id: boxOf(item), block: "nearest", flash: false });
  };
  const onThreadTalk = useRef(openThreadTalk);
  onThreadTalk.current = openThreadTalk;
  // The More button of the thread stays mounted, so it takes the focus back at once.
  const closeThreadTalk = useCallback((thread: number, item: number) => {
    setTalkPosted((s) => without(s, item));
    document.querySelector<HTMLElement>(`#t-${thread} [data-thread-more]`)?.focus({ preventScroll: true });
  }, []);
  const short = meta.runner.short;
  const talks = useMemo(() => {
    const out = new Map<number, ThreadTalkEntry>();
    for (const [thread, t] of talkable) {
      const open = t.items.filter((item) => talkPosted.has(item));
      out.set(thread, {
        menu: <TalkMenu t={t} runner={short} onOpen={(item) => onThreadTalk.current(thread, item)} />,
        chat: open.length
          ? open.map((item) => (
              <ThreadTalk key={item} item={item} run={t.run} onClose={() => closeThreadTalk(thread, item)} ctx={talkCtx} />
            ))
          : null,
      });
    }
    return out;
  }, [talkable, talkPosted, short, closeThreadTalk, talkCtx]);

  const draftCtx = useMemo<DraftCtx>(
    () => ({
      meta,
      asker,
      checked,
      why,
      explainRun: explainId,
      onToggle: toggleDraft,
      onFrom: (agent) => onLog.current(agent, false, "review"),
      onShowInDiff: (id) => onShow.current({ kind: "draft", id }),
      onFix: author ? (id) => onFix.current(id) : null,
      triage: triageCtx,
      talk,
      revision: { take: (rev, it) => onTriage.current.takeRevision(rev, it), keep: (rev) => onTriage.current.keepMine(rev) },
    }),
    [meta, asker, checked, why, explainId, toggleDraft, triageCtx, author, talk, onTriage],
  );

  // ---------- Reply drafts (replies.md step 6) ----------
  const replyCtx = useMemo<ReplyCtx>(
    () => ({
      meta,
      hints: o.hints,
      announce: o.announce,
      triage: triageCtx,
      again: (thread) => onDraft.current([thread]),
      plain: (it) => onTriage.current.plain(it),
      revision: { take: (rev, it) => onTriage.current.takeRevision(rev, it), keep: (rev) => onTriage.current.keepMine(rev) },
      newest: (it) => onTriage.current.newest(it),
      diff: (thread) => onShow.current({ kind: "thread", id: thread }),
      author,
      notes,
      cite,
      held,
    }),
    [meta, o.hints, o.announce, triageCtx, onTriage, author, notes, cite, held],
  );
  const byThread = useMemo(() => replyMap(replies.data), [replies.data]);
  // The reply drafts with a card, in screen order. A removed or settled re-check proposal has no card (noCard).
  const replyRows = ordered(o.threads, false).flatMap((t) => {
    const it = byThread.get(t.id);
    return it && !noCard(it, t.turn === "resolved") ? [{ thread: t.id, it }] : [];
  });
  const openReplies = replyRows.filter((r) => undecided(r.it) && !held?.threads.has(r.thread));
  const goReply = (thread: number, id: number) => {
    o.reveal(thread);
    focusAfter({ id: `rd-${id}`, block: "start", flash: true });
  };
  // recheck-findings.md section 7: a live re-check proposal opens its thread once, so a thread that the user closes stays closed.
  const { show, threads } = o;
  const shownProposals = useRef(new Set<number>());
  useEffect(() => {
    const fresh = threads.flatMap((t) => {
      const it = byThread.get(t.id);
      return it && liveProposal(it) && !noCard(it, t.turn === "resolved") && !shownProposals.current.has(it.id) ? [it] : [];
    });
    if (!fresh.length) return;
    for (const it of fresh) shownProposals.current.add(it.id);
    show(fresh.map((it) => replyOf(it).thread));
  }, [threads, byThread, show]);
  const { cards, drafted, codeGone, findingCards, need } = useThreadCards(pr, {
    threads: o.threads,
    commits: o.commits,
    byThread,
    pending: st.pending,
    findings: ds,
    triage,
    replyCtx,
    fix,
    author,
    send: tr.send,
    onTriage,
    announce: o.announce,
    focusAfter,
  });

  const api: ReviewApi = {
    rerun: () => st.openBrief(),
    rereview: st.rereview,
    brief: () => st.openBrief(),
    drafts() {
      // prototype/v3 goDrafts: the first row of the Drafts section that is not discarded. A fold draft counts only when no other row exists.
      // The reply drafts come next, in screen order. A press in the Drafts section goes on to them. While a draft waits for a decision,
      // only such drafts count, so the key and "Check N drafts" go to one of the N.
      const inReview = !!document.activeElement?.closest("#s-drafts");
      const waits = openReplies[0];
      const next = list.find(undecided);
      if (waits && (inReview || !next)) return goReply(waits.thread, waits.it.id);
      if (next) return openDraft(next.id);
      const first = list.find((i) => i.status !== "discarded") ?? list[0] ?? groups.fold[0];
      const reply = replyRows.find((r) => r.it.status !== "discarded") ?? replyRows[0];
      if (reply && (inReview || !first)) goReply(reply.thread, reply.it.id);
      else if (first) openDraft(first.id);
      else toast.add({ title: `No drafts. Press r to start a review with ${meta.runner.name}.` });
    },
    log: () => openLog(null),
    openRunLog: (id, raw = false) => openLog(null, raw, id),
    triage: tr.triageKey,
    draftReply: (thread) => (held?.threads.has(thread) ? toast.add({ title: heldText(held.key) }) : st.draftReplies([thread])),
    fix: (thread, key) => fix.open(thread, key),
    fixFinding: (id, key) => fix.openFinding(id, key),
    verdicts: fix.openVerdicts,
    openDraft,
    discuss() {
      const at = document.activeElement;
      const card = at?.closest("[data-draft], [data-draft-question]");
      const d = Number(card?.getAttribute("data-draft") ?? card?.getAttribute("data-draft-question"));
      if (d) return openTalk(d);
      const t = Number(at?.closest("[data-thread]")?.getAttribute("data-thread"));
      const posted = t ? talkable.get(t) : undefined;
      if (posted && !posted.shared) return openThreadTalk(t, posted.items[0] as number);
      if (posted) {
        toast.add({ title: `This general comment holds several drafts. Open More to pick the finding that ${short} talks about.` });
        return;
      }
      toast.add({ title: `Move to a finding or a question first. Then t asks ${short} about it.` });
    },
    layer(target) {
      const inSheet = target instanceof Element && !!target.closest("#run-log, #judge-panel");
      if (st.composer && !inSheet) return "brief";
      return log ? "log" : fix.sheetOpen ? "judge" : null;
    },
    close: (layer) => (layer === "brief" ? st.closeBrief() : layer === "judge" ? fix.closeSheet() : closeLog()),
  };

  const head = latest?.sourceHead ?? null;
  const forDiff = useMemo(() => ({ drafts: ds, head, replies: byThread, checked, why }), [ds, head, byThread, checked, why]);
  const { rows, details, qJump, ledger } = useRunRecord(pr.id, {
    meta,
    kinds,
    review: run.data,
    explain: explained.data,
    pinned: runLog.pinned.data,
    groups,
    items,
    fixes: fix.fixes,
    commits: o.commits,
    now: o.now,
    openDraft,
    proposals: replyRows.flatMap((r) => (liveProposal(r.it) ? [r.it] : [])),
    openReply: (id) => {
      const r = replyRows.find((x) => x.it.id === id);
      if (r) goReply(r.thread, id);
    },
    restore: (it) => triageCtx.act(it, "restore"),
    busy: triage.busy,
  });
  const { rr } = st;
  const waitLines = useWaitLines(pr.id, short);
  const queued = waitLines.find((l) => l.kind === "review");
  const waits = queued?.state === "waits";
  const open = list.filter(undecided).length + openReplies.length;
  const loaded =
    runsSettled && (!latest || run.isError || (run.data?.run.id === latest.id && (run.isFetchedAfterMount || !run.isFetching)));
  const firstDraft = loaded ? ([...list, ...groups.fold].find((i) => i.status !== "discarded")?.id ?? null) : undefined;
  const answered = useMemo(() => new Set(asks?.flatMap((a) => (a.answer === null ? [] : [a.run.id]))), [asks]);
  const turns = o.threads.map((t) => t.turn);
  // "Start again" of a cancelled ask: the same question as the next turn of its conversation, as "Ask again" in the Ask panel.
  const startAsk = useStartAsk(pr.id);
  const askAgain = (r: RunDto) =>
    startAsk.mutate(
      { question: r.question ?? "", parent: r.id, profile: r.profile },
      {
        onSuccess: (x) => {
          if ("conflict" in x) return st.slotTaken(x.conflict);
          if ("waiting" in x) return st.runWaits(x.waiting);
          announce(`Asked again. ${short} is answering.`);
          focusAfter({ id: "runline-log", block: "nearest", flash: false });
        },
        onError: (e) =>
          toast.add(e instanceof MovedOn ? { title: MOVED_ON } : { title: "The question was not sent", description: failText(e) }),
      },
    );
  const startAgain = (r: RunDto) => {
    if (r.kind === "ask") askAgain(r);
    else if (r.kind === "fix" || r.again?.judge) fix.startAgain(r);
    else st.startAgain(r);
  };
  const starting = { review: st.starting, ask: startAsk.isPending, reply: st.drafting || fix.starting.judge, fix: fix.starting.fix };
  const record = (part: "review" | "rest") => (
    <RunRecord
      part={part}
      rows={rows}
      meta={meta}
      now={o.now}
      cancelling={cancel.isPending ? cancel.variables : null}
      onLog={(id, raw) => openLog(null, raw, id)}
      onCancel={(id) => cancel.mutate(id, { onError: (e) => toast.add({ title: "Cancel failed", description: failText(e) }) })}
      starting={starting}
      taskPr={o.task !== null}
      onAgain={startAgain}
      onAnswer={(id) => consult.session("session-answer-btn", id)}
      onExplain={o.openExplain}
      answered={answered}
      onAsk={o.openAsk}
      onFile={o.openFile}
      onSettings={o.onSection}
    />
  );
  return {
    replies: turns.length && !held ? { turns, need: need.length, onRun: () => st.draftReplies(need, true) } : null,
    action: (lead, filled, post) => (
      <ReviewButton
        state={st.state}
        meta={meta}
        at={leadAttrs("review", lead, filled)}
        extra={
          <>
            {"since" in rr && (
              <RereviewButton since={rr.since} busy={st.rereviewPending} at={leadAttrs("rereview", lead, filled)} onClick={st.rereview} />
            )}
            {!held && <DraftRepliesButton turns={turns} need={need.length} onRun={() => st.draftReplies(need, true)} />}
            {fix.button(leadAttrs("judge", lead, filled))}
            {lead === "check" && (
              <Hint label="Go to the first draft that waits for your decision. Key: 2">
                <Button id="check-btn" size="sm" {...leadAttrs("check", lead, filled)} aria-keyshortcuts="2" onClick={api.drafts}>
                  Check {open} <span className="@max-[520px]/detail:sr-only">{open === 1 ? "draft" : "drafts"}</span>
                </Button>
              </Hint>
            )}
            {post}
          </>
        }
        onOpen={() => st.openBrief()}
      />
    ),
    open,
    rereview: "since" in rr,
    waits,
    reviewing: waits || st.starting || !!prRuns?.some((r) => r.kind === "review" && r.status === "running"),
    // Plan r3 Feature C: every run kind reads the fetched task text. While the brief is closed, its task row shows here.
    brief: st.composer ? (
      st.brief.data ? (
        <BriefComposer
          pr={pr.id}
          brief={st.brief.data}
          tasks={pr.tasks}
          meta={meta}
          mode={st.mode}
          blocked={st.blocked}
          waits={st.waits}
          note={st.note}
          starting={st.starting}
          refusal={st.refusal}
          onStart={st.startNow}
          onClose={st.closeBrief}
          onSettings={o.onSettings}
          onTaskIds={o.onTaskIds}
          onEditProfile={o.onProfile}
          announce={o.announce}
        />
      ) : (
        <Skeleton className="mt-1.5 h-40 w-full rounded-lg" />
      )
    ) : (
      <TaskChips
        pr={pr.id}
        tasks={pr.tasks}
        meta={meta}
        id="tk-runs"
        focusTo="review-btn"
        compact
        announce={o.announce}
        onSettings={o.onSettings}
      />
    ),
    // The brief has its own Start, with a note that can still be unsaved.
    hint: (
      <>
        <WaitNote
          lines={waitLines}
          without={st.without}
          onDone={(line, rest) => {
            if (line?.state === "waits") announce(line.ended);
            if (!rest) st.focusReview();
          }}
        />
        {!queued && !st.composer && !st.brief.isLoadingError && (
          <ReviewHint
            pr={pr}
            meta={meta}
            runs={prRuns}
            threads={o.threads}
            brief={st.brief.data}
            starting={st.starting}
            refusal={st.refusal}
            onStart={st.reviewWith}
            onDismissed={() => {
              announce("Hint dismissed.");
              st.focusReview();
            }}
          />
        )}
      </>
    ),
    run: record("review"),
    runs: record("rest"),
    reviewed: latest !== null,
    draftCount: ds.filter((d) => d.status !== "discarded").length + (qJump?.n ?? 0),
    drafts: (
      <Drafts
        groups={groups}
        questions={tr.qs}
        ledger={ledger}
        onDraft={openDraft}
        foldOpen={tr.foldOpen}
        onFold={tr.toggleFold}
        preOpen={tr.preOpen}
        onPre={tr.togglePre}
        isOpen={tr.isDraftOpen}
        triage={triage}
        cards={findingCards}
        talks={talkCards}
        ctx={draftCtx}
      />
    ),
    firstDraft,
    cards,
    talks,
    drafted,
    codeGone,
    sheet: log && (
      <RunLog
        detail={details.find((d) => d && d.run.id === runLog.logRun)}
        meta={meta}
        prKey={prKey(pr)}
        now={o.now}
        target={log}
        onRaw={(show) => runLog.setLog((l) => l && { ...l, agent: null, raw: show, n: show ? l.n + 1 : l.n })}
        onClose={closeLog}
        onSettings={o.onSection}
      />
    ),
    api,
    diff: forDiff,
    fix,
    consult,
  };
}
