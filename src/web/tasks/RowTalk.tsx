// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The talk about the verdict of a comment row in the Task view (docs/plans/review-v2/verdict-talk.md, VT4), and the plan change of the
// row. The talk itself is the one of the PR view (review/Discuss.tsx). Nothing here posts, pushes, or starts work on the code.
import { useQueryClient } from "@tanstack/react-query";
import { CircleHelp, Undo2 } from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { MetaDto, PartCommentsDto, PlanSource, ReviewItemDto } from "../../shared/dto";
import { fromTalk } from "../../shared/outcome";
import type { ReplyPayload } from "../../shared/review";
import { atWork } from "../../shared/task-status";
import { takesTalk } from "../fix/judge";
import { putNote, useNoteSend } from "../pr/Notes";
import { FindingRevision, Talk, type TalkCtx, TalkLink, talkKeyDown, useTurns } from "../review/Discuss";
import { talkName } from "../review/discuss-model";
import { type OnAct, rowId } from "./CommentGroups";
import { actOnDraft } from "./data";
import { type CommentRow, onPlan, planFileText } from "./model";

// live: the part and its task are open, so the server takes a talk, a plan change, and Undo. open: the row IDs with an open talk.
// onPr: the PR of the comments. onChangePlan: takes the waiting verdict rev of draft it with its plan change.
export type RowTalks = {
  meta: MetaDto;
  live: boolean;
  open: ReadonlySet<string>;
  onOpen: (row: string, open: boolean) => void;
  onLog: (run: number) => void;
  onPr: () => void;
  announce: (text: string) => void;
  onChangePlan: (it: ReviewItemDto, rev: ReviewItemDto) => Promise<unknown>;
  onUndo: (change: number) => Promise<unknown>;
};

const focusOn = (id: string) => document.getElementById(id)?.focus();

// The verdict of a talk that waits on the draft, or null. "Use revision" of a sort has its own block (ReplyDraft.tsx Revision).
export const waitingVerdict = (x: CommentRow): ReviewItemDto | null => {
  const rev = x.draft.revised;
  return rev && fromTalk(rev.payload as ReplyPayload) ? rev : null;
};

// The notes, the cites, and the log of a talk of this PR. The task has no review brief.
export function useTalkCtx(of: PartCommentsDto, o: RowTalks): TalkCtx {
  const qc = useQueryClient();
  const { pr } = of;
  const send = useNoteSend(pr);
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const author = (thread: number) => of.groups.flatMap((g) => g.threads).find((x) => x.thread === thread)?.comment?.author ?? null;
  return {
    pr,
    meta: o.meta,
    announce: o.announce,
    onLog: o.onLog,
    onBrief: null,
    toDraft: () => {},
    notes: {
      busy,
      choose: async (n, state, card) => {
        setBusy((b) => new Set(b).add(n.id));
        const r = await send(() => putNote(n.id, { version: n.version, state }));
        await qc.invalidateQueries({ queryKey: ["pr", pr] });
        setBusy((b) => new Set([...b].filter((x) => x !== n.id)));
        if (r.error) toast.add({ title: r.error });
        else o.announce(state === "kept" ? "Note kept." : "Suggestion dismissed.");
        requestAnimationFrame(() => focusOn(card));
      },
    },
    cite: {
      name: author,
      go: (thread) => {
        const row = document.getElementById(rowId(pr, thread));
        if (!row) return o.onPr();
        row.focus();
        row.scrollIntoView({ block: "nearest" });
      },
    },
  };
}

// onTaken: the row takes the preset of the new verdict in place of an older choice.
export function RowTalk(props: { x: CommentRow; o: RowTalks; ctx: TalkCtx; disabled: boolean; onAct: OnAct; onTaken: () => void }) {
  const { x, o, ctx } = props;
  const { pr } = ctx;
  const row = rowId(pr, x.thread);
  const it = x.draft;
  const name = talkName(pr, it);
  const runner = o.meta.runner.short;
  const turns = useTurns(pr, it);
  const ask = useRef<((message: string) => void) | null>(null);
  const can = o.live && !atWork(x);
  const open = can && o.open.has(row);
  // The box and the link are in the page only after the commit.
  const toggle = (to: boolean) => {
    flushSync(() => o.onOpen(row, to));
    focusOn(to ? `talk-${name}-box` : `talk-link-${name}`);
  };
  const rev = can && (x.state === "decide" || x.state === "again") ? waitingVerdict(x) : null;
  const plan = rev ? (rev.payload as ReplyPayload).plan : undefined;
  const act = (work: () => Promise<unknown>, done?: () => void) =>
    void props.onAct(row, work, true).then(done, () => {
      // The refusal shows in the row.
    });
  const question = "Is the plan wrong here?";
  const asks = can && !rev && onPlan(x) && x.plan?.changedAt === null && turns.data?.length === 0;
  return (
    <>
      {can && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <TalkLink pr={pr} it={it} open={open} runner={runner} onClick={() => toggle(!open)} />
          {asks && (
            <Button
              size="sm"
              variant="outline"
              aria-describedby={`${row}-place`}
              onClick={() => {
                toggle(true);
                ask.current?.(question);
              }}
            >
              <CircleHelp aria-hidden data-icon="inline-start" />
              {question}
            </Button>
          )}
        </div>
      )}
      <Talk it={it} folded={!open} ended={!can} onClose={() => toggle(false)} ctx={ctx} ask={ask}>
        {rev && (
          <FindingRevision
            it={it}
            rev={rev}
            busy={props.disabled}
            runner={runner}
            over={x.state === "again"}
            plan={plan}
            onTake={() =>
              act(() => (plan ? o.onChangePlan(it, rev) : actOnDraft(rev, [{ action: "use-revision", draft: it.revision }])), props.onTaken)
            }
            onKeep={() => act(() => actOnDraft(rev, [{ action: "keep-mine" }]))}
          />
        )}
      </Talk>
    </>
  );
}

// The server takes a talk about this draft in some state of the row.
export const hasTalk = (x: CommentRow) => takesTalk({ draft: x.draft, judging: false });

const CHANGED: Record<PlanSource, string> = {
  plan: "You changed the plan here.",
  answers: "You changed your earlier answer here.",
  decision: "You decided this point here.",
};
const WAS: Record<PlanSource, string> = { plan: "The plan said", answers: "Your answer was", decision: "" };

// verdict-talk.md section 4.2: the plan change of the row, in each state. reply: the user picked Reply after it.
export function PlanChangeLine(props: { pr: number; x: CommentRow; reply: boolean; o: RowTalks; disabled: boolean; onAct: OnAct }) {
  const { x, o } = props;
  const c = x.change;
  if (!c) return null;
  const row = rowId(props.pr, x.thread);
  return (
    <div data-plan-change={c.id} className="grid gap-0.5 border-l-2 border-pen/60 pl-2.5 text-xs text-ink-2 [overflow-wrap:anywhere]">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">
          {CHANGED[c.source]}
          {props.reply && " The plan change stays."}
        </span>
        {c.undo && o.live && (
          <Button
            size="xs"
            variant="outline"
            disabled={props.disabled}
            aria-describedby={`${row}-place`}
            onClick={() =>
              void props
                .onAct(row, () => o.onUndo(c.id), true)
                .then(
                  () => toast.add({ title: "The plan counts again." }),
                  () => {},
                )
            }
          >
            <Undo2 aria-hidden data-icon="inline-start" />
            Undo
          </Button>
        )}
      </span>
      {c.quote && (
        <span>
          {WAS[c.source]}: “{c.quote}”
        </span>
      )}
      <span>What applies now: {c.now}</span>
      {c.file && (o.live || c.file.path || c.file.why) && <span>{planFileText(c.file, !!x.back, o.meta.runner.short)}</span>}
    </div>
  );
}

// A read of the task can take the element with the focus away, for example when a new message gives the group a new key. The focus then goes
// to the new copy of the element, else to its row, else to the status. Only for the part of the page that gets the two handlers.
export function useRowFocus() {
  const held = useRef<{ el: HTMLElement; row: string } | null>(null);
  useLayoutEffect(() => {
    const was = held.current;
    if (!was || was.el.isConnected) return;
    held.current = null;
    const a = document.activeElement;
    if (a && a !== document.body) return;
    const ids = [was.el.id, was.row, "task-status"].filter(Boolean);
    const next = ids.map((id) => document.getElementById(id)).find((x) => x !== null);
    next?.focus({ preventScroll: true });
    if (was.el instanceof HTMLTextAreaElement && next instanceof HTMLTextAreaElement)
      next.setSelectionRange(was.el.selectionStart, was.el.selectionEnd);
  });
  return {
    onFocus: (e: { target: HTMLElement }) => {
      held.current = { el: e.target, row: e.target.closest("[data-thread]")?.id ?? "" };
    },
    onBlur: () => {
      held.current = null;
    },
    onKeyDown: (e: KeyboardEvent) => void talkKeyDown(e, "[data-thread]"),
  };
}
