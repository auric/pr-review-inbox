// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The start of review, re-review, and reply-draft runs, and the brief that a review starts from (plan v3 WP11, r2 UI-RR, replies.md step 6).
import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { CommitDto, MetaDto, PrRow, RunConflict, RunDto, RunSetup, RunWaitDto } from "../../shared/dto";
import type { LeadAttrs } from "../pr/lead";
import type { ThreadModel } from "../pr/threads";
import { Hint } from "../shell/Hint";
import { failText } from "../shell/model";
import type { BriefMode } from "./Brief";
import { type ReviewStart, saveLastProfile, slotsOf, useBrief, useStartReplies, useStartRereview, useStartReview } from "./data";
import { againStart, briefState, newCommits, plural, rereviewState, shortHash } from "./model";
import type { Focus } from "./useReview";
import { useSlots } from "./useSlots";

// The open brief and the review that its Start begins.
type Composer = { kind: "review" } | { kind: "rereview" } | null;

// Plan r2 UI-RR. It shows only when the server takes a re-review (rereviewState).
export function RereviewButton({ since, busy, at, onClick }: { since: string; busy: boolean; at: LeadAttrs; onClick: () => void }) {
  return (
    <Hint label={`Open the review brief for the commits after ${since}. The open drafts carry over and get a new check. Key: c`}>
      <Button id="rereview-btn" size="sm" {...at} disabled={busy} aria-keyshortcuts="c" onClick={onClick}>
        Review changes{" "}
        <span className="@max-[1100px]/detail:sr-only">
          since{" "}
          <code translate="no" className="font-mono">
            {since}
          </code>
        </span>
      </Button>
    </Hint>
  );
}

export function useStart(
  pr: PrRow,
  o: {
    meta: MetaDto;
    latest: RunDto | null;
    newest: RunDto | null;
    commits: CommitDto[] | undefined;
    // The PR runs loaded, and a fetch after mount ended. Cached runs from an earlier visit can miss the new commits.
    runsSettled: boolean;
    threads: ThreadModel[];
    announce: (text: string) => void;
    focusAfter: (f: Focus) => void;
  },
) {
  const { meta, latest, newest, focusAfter } = o;
  const brief = useBrief(pr.id);
  const slots = useSlots(pr.id, meta.runner.short);
  const { refused } = slots;
  const qc = useQueryClient();
  const start = useStartReview(pr.id);
  const startReplies = useStartReplies(pr.id);
  const startRereview = useStartRereview(pr.id);
  const [composer, setComposer] = useState<Composer>(null);
  // The threads of the reply run that this page started. They show a pending card while it runs.
  const [asked, setAsked] = useState<{ run: number; threads: number[] } | null>(null);

  const state = briefState(brief.data, meta.profiles);

  const slotTaken = (c: RunConflict) => toast.add({ title: refused(c) });

  // Why the server refused the last start of the open brief or of the hint. It shows at their button until the next start.
  const [refusal, setRefusal] = useState<string | null>(null);
  // atButton: false for Start again of a run row, which has no such line. The user can also close the brief before the answer comes.
  const notStarted = (atButton: boolean, title: string, text: string) =>
    atButton && document.querySelector("#brief, [data-review-hint]")
      ? setRefusal(`${title}: ${text}`)
      : toast.add({ title, description: text });

  // review-queue.md section 6: the focus goes to the waiting note. A tick can start the run, or leave it out, before the slots refetch.
  // other: the element that takes the focus when the note has no line.
  const toNote = (other: () => void) => {
    const q = slotsOf(qc)?.queue;
    if ([...(q?.waiting ?? []), ...(q?.left ?? [])].some((l) => l.pr === pr.id))
      focusAfter({ id: "review-note", block: "nearest", flash: false });
    else other();
  };
  const waits = () => {
    const mine = slotsOf(qc)?.queue?.waiting.find((w) => w.pr === pr.id && w.kind === "review");
    if (mine?.profile) saveLastProfile(mine.profile);
    setComposer(null);
    toNote(focusReview);
  };
  // What the last click left out of its waiting start. The note shows it under the line of the start.
  const [without, setWithout] = useState<{ id: number; text: string } | null>(null);
  // The start of another run waits. The note says so.
  const runWaits = ({ id, without: text }: RunWaitDto["waiting"]) => {
    setWithout(text ? { id, text } : null);
    if (text) o.announce(text);
    toNote(() => focusAfter({ id: "runline-log", block: "nearest", flash: false }));
  };

  // A review runs the stored brief. Its profile becomes the last used one (decision D2).
  // sent: a double click comes before the render that shows isPending.
  const sent = useRef(false);
  const runNow = (from: ReviewStart = {}, atButton = true) => {
    if (sent.current) return;
    sent.current = true;
    setRefusal(null);
    const title = "The review did not start";
    start.mutate(from, {
      onSettled: () => {
        sent.current = false;
      },
      onSuccess: (r) => {
        if ("conflict" in r) return notStarted(atButton, title, refused(r.conflict));
        if ("waiting" in r) return waits();
        saveLastProfile(r.run.profile);
        setComposer(null);
        focusAfter({ id: "runline-log", block: "nearest", flash: false });
      },
      onError: (e) => notStarted(atButton, title, failText(e)),
    });
  };

  const rr = rereviewState(latest, brief.data, meta.profiles);
  const rereviewNow = (from: ReviewStart = {}, atButton = true) => {
    if (startRereview.isPending) return;
    setRefusal(null);
    const title = "The review of the new commits did not start";
    startRereview.mutate(from, {
      onSuccess: (r) => {
        if ("conflict" in r) return notStarted(atButton, title, refused(r.conflict));
        if ("waiting" in r) return waits();
        saveLastProfile(r.run.profile);
        setComposer(null);
        focusAfter({ id: "runline-log", block: "nearest", flash: false });
      },
      onError: (e) => notStarted(atButton, title, failText(e)),
    });
  };

  // threads absent: every thread where it is my turn, as the server selects them (WP17). The run uses the brief profile.
  // bulk: threads holds the threads of Draft replies that need a reply draft, not a pick. profile: "Start again" of a cancelled run.
  const draftReplies = (threads?: number[], bulk = false, profile?: string) => {
    const ids = threads ?? o.threads.filter((t) => t.turn === "your").map((t) => t.id);
    startReplies.mutate(
      { threads, bulk, profile },
      {
        onSuccess: (r) => {
          if ("conflict" in r) return slotTaken(r.conflict);
          if ("waiting" in r) return runWaits(r.waiting);
          setAsked({ run: r.run.id, threads: ids });
          o.announce(threads && !bulk && ids.length === 1 ? "Drafting a reply." : `Drafting replies for ${plural(ids.length, "thread")}.`);
          if (profile) focusAfter({ id: "runline-log", block: "nearest", flash: false });
        },
        onError: (e) => toast.add({ title: "The reply drafts did not start", description: failText(e) }),
      },
    );
  };

  // An open brief keeps its note and only changes the review that Start begins.
  const openBrief = (next: NonNullable<Composer> = { kind: "review" }) => {
    if (composer) document.getElementById("brief-note")?.focus();
    setRefusal(null);
    setComposer(next);
  };
  // A narrow layout can have Review in More (Header.tsx MoreMenu).
  const focusReview = () =>
    focusAfter({ id: document.getElementById("review-btn") ? "review-btn" : "more-btn", block: "nearest", flash: false });
  const closeBrief = () => {
    setRefusal(null);
    setComposer(null);
    focusReview();
  };
  // Key c, the button, and the list chip. A PR that the chip just opened is still loading, so the check waits for its runs and brief.
  const wantRereview = useRef(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (!wantRereview.current || !o.runsSettled || brief.isPending) return;
    wantRereview.current = false;
    if ("why" in rr) toast.add({ title: rr.why });
    else openBrief({ kind: "rereview" });
  });
  const rereview = () => {
    wantRereview.current = true;
    rerender();
  };
  // A re-review keeps the head of its base also when the brief profile makes it impossible, so the brief can say why.
  const mode: BriefMode =
    composer?.kind === "rereview" && latest
      ? { kind: "rereview", since: shortHash(latest.sourceHead), commits: newCommits(latest, o.commits) }
      : { kind: "review" };
  const blocked = slots.blocked ?? (mode.kind === "rereview" && "why" in rr ? rr.why : null);
  const pending = asked && newest?.id === asked.run && newest.status === "running" ? asked : null;

  return {
    brief,
    state,
    slotTaken,
    runWaits,
    without,
    refused,
    refusal,
    starting: start.isPending || startRereview.isPending,
    drafting: startReplies.isPending,
    rereviewPending: startRereview.isPending,
    // setup: the checks and the volume that the user picked for this run only.
    startNow: (setup: RunSetup) => (mode.kind === "rereview" ? rereviewNow({ setup }) : runNow({ setup })),
    reviewWith: (profile: string) => runNow({ profile }),
    startAgain: (r: RunDto) => {
      if (r.again) return draftReplies(r.again.threads, !!r.again.bulk, r.profile);
      const { rereview, from } = againStart(r);
      if (rereview) rereviewNow(from, false);
      else runNow(from, false);
    },
    draftReplies,
    composer,
    openBrief,
    closeBrief,
    focusReview,
    rereview,
    mode,
    blocked,
    waits: slots.waits,
    note: slots.note,
    rr,
    pending,
  };
}
