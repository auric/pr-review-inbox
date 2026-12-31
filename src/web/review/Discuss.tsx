// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Discuss a finding or a question (docs/plans/review-v2/spec.md sections 2.1 and 2.20): the talk under a draft card or under the thread
// of a posted finding, and the new text of a changed item. Also the talk about a verdict in Judge comments and in the Task view
// (verdict-talk.md section 4.1).
// Each message is one run in a slot of the run pool. Nothing posts.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  CircleStop,
  Info,
  LoaderCircle,
  MessagesSquare,
  PenLine,
  ScrollText,
  Undo2,
  User,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import {
  DISCUSS_FULL,
  DISCUSS_OVERTAKEN,
  type DiscussTurnDto,
  type ItemConflict,
  type MetaDto,
  type ReviewItemDto,
} from "../../shared/dto";
import { proofState } from "../../shared/outcome";
import { type DiscussVerdict, MAX_QUESTION, type PlanChange } from "../../shared/review";
import { api } from "../api";
import { BoxCap, useBoxCap } from "../ask/BoxCap";
import { moveDraft, saveSent, talkDraftKey } from "../ask/data";
import { ProofLine } from "../fix/Judged";
import { Text } from "../pr/Thread";
import { mdSnippet } from "../pr/threads";
import { ApiError, read } from "../shell/data";
import { failText } from "../shell/model";
import { useNow } from "../shell/Sidebar";
import { AiAvatar, Inline } from "./Drafts";
import { CAN_WAIT, replyKey, useCancelRun, useRun, useRunSlots, useStart, waitStarted } from "./data";
import {
  askedText,
  outcomeLines,
  pendingTurn,
  refusedLine,
  revisionParts,
  SUBJECT,
  startedText,
  type TalkThread,
  talkHint,
  talkLeft,
  talkName,
  turnAgain,
  turnView,
  turnWaitsText,
} from "./discuss-model";
import { draftTitle, replyOf } from "./model";
import { Cites, DiffText, type ReplyCtx, Suggestions } from "./ReplyDraft";
import { RunStatus } from "./RunLine";
import { useSlots } from "./useSlots";
import { useWaitBox } from "./useWaitBox";
import { EndWait, useWaitLines, WaitStatus } from "./Waits";

const icon = "size-[15px] shrink-0";
// A text button in a line of text. rl-hit gives it a 24 px target (WCAG 2.5.8).
const linkish =
  "rl-hit inline-flex cursor-pointer items-center gap-1 rounded text-sm font-medium text-pen hover:underline disabled:cursor-default disabled:opacity-60";
const PLACEHOLDER = "Ask why, push back, or add context";

const param = (id: number) => ({ param: { id: String(id) } });

// live.ts refreshes ['pr', pr] keys when a run of the PR starts or ends.
// name: talkName of the item.
export const talkKey = (pr: number, name: string) => ["pr", pr, "discuss", name] as const;

export const useTurns = (pr: number, it: ReviewItemDto) =>
  useQuery({
    queryKey: talkKey(pr, talkName(pr, it)),
    queryFn: async () => read<DiscussTurnDto[]>(await api.api.items[":id"].discuss.$get(param(it.id))),
  });

// The 409 of a start whose item changed on another page. item: the item as the server has it.
class ItemChanged extends Error {
  constructor(
    readonly item: ReviewItemDto,
    message: string,
  ) {
    super(message);
  }
}

// POST /api/items/:id/discuss. 202 starts a run, 200 gives the running run of the same message. The new turn shows at once.
function useStartTalk(pr: number, it: ReviewItemDto) {
  const qc = useQueryClient();
  return useStart(pr, async ({ message, revision }: { message: string; revision: number }) => {
    const res = await api.api.items[":id"].discuss.$post({ ...param(it.id), json: { message, revision, ...CAN_WAIT } });
    if (res.status === 409) {
      const body = (await res
        .clone()
        .json()
        .catch(() => null)) as Partial<ItemConflict> | null;
      if (body?.item) throw new ItemChanged(body.item, body.error ?? `The ${SUBJECT[it.kind]} changed on another page. Check it again.`);
    }
    const r = await waitStarted(res);
    if ("waiting" in r) saveSent(talkDraftKey(talkName(pr, it)), { at: r.waiting.at, id: r.waiting.id, text: message });
    if ("run" in r)
      qc.setQueryData<DiscussTurnDto[]>(talkKey(pr, talkName(pr, it)), (old) => [
        ...(old ?? []).filter((t) => t.run !== r.run.id),
        pendingTurn(r.run, message),
      ]);
    return r;
  });
}

// onLog: the run log sheet of one run. onBrief: opens the review brief, null where the page has none. toDraft: focuses the reply draft card of a thread.
// notes and cite: the note suggestion rows and the cites line, as on the reply draft cards.
export type TalkCtx = {
  pr: number;
  meta: MetaDto;
  announce: (text: string) => void;
  onLog: (run: number) => void;
  onBrief: (() => void) | null;
  toDraft: (draft: number) => void;
  notes: ReplyCtx["notes"];
  cite: ReplyCtx["cite"];
};

// The link on a finding card or on a row of a verdict (key t). It opens and closes the talk below it.
export function TalkLink(props: { pr: number; it: ReviewItemDto; open: boolean; runner: string; onClick: () => void }) {
  const { open, runner } = props;
  const name = talkName(props.pr, props.it);
  return (
    <button
      id={`talk-link-${name}`}
      type="button"
      title="Key: t"
      aria-keyshortcuts="t"
      aria-expanded={open}
      aria-controls={open ? `talk-${name}` : undefined}
      className="rl-hit ml-1 inline-flex cursor-pointer items-center gap-1 rounded text-sm font-medium text-pen hover:underline"
      onClick={props.onClick}
    >
      <MessagesSquare aria-hidden className={icon} />
      Ask {runner} about this
    </button>
  );
}

// Key t on a row with a TalkLink: it opens the talk. An open talk keeps its place, and the focus goes to its box. false: no such key.
export function talkKeyDown(e: KeyboardEvent, row: string): boolean {
  const at = e.target as HTMLElement;
  if (e.key !== "t" || e.ctrlKey || e.metaKey || e.altKey || at.closest("textarea, input")) return false;
  const link = at.closest(row)?.querySelector<HTMLElement>("[id^='talk-link-']");
  if (!link) return true;
  e.preventDefault();
  const box = link.getAttribute("aria-expanded") === "true" && document.getElementById(`${link.getAttribute("aria-controls")}-box`);
  if (box) box.focus();
  else link.click();
  return true;
}

const VERDICT_ICON: Record<DiscussVerdict, typeof CircleCheck> = { upheld: CircleCheck, revised: PenLine, withdrawn: CircleSlash };

function Err({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-start gap-1.5 text-destructive">
      <CircleAlert aria-hidden className={cn(icon, "mt-0.5")} />
      <span>{children}</span>
    </span>
  );
}

// A clock outside the live region: a screen reader reads the region again on each tick of a clock in it.
function Started({ at }: { at: number }) {
  return <span>{startedText(at, useNow(true))}</span>;
}

// The talk of one finding or question: its turns oldest first, then one box with one primary button. posted: the finding is posted, so
// the talk sits under its thread and an answer can make a reply draft there. onClose: Esc and Close; the caller moves the focus back.
// folded: only the last turn, without the box, so a closed talk never hides a run. ended: the item takes no message any more.
// children: the proposal of a talk about a verdict. ask: sends a message of a button outside the talk. A refused one waits in the box.
export function Talk(props: {
  it: ReviewItemDto;
  onClose: () => void;
  ctx: TalkCtx;
  folded?: boolean;
  ended?: boolean;
  children?: ReactNode;
  ask?: RefObject<((message: string) => void) | null>;
}) {
  const { it, onClose, ctx, folded = false } = props;
  const { meta } = ctx;
  const runner = meta.runner.short;
  const qc = useQueryClient();
  const turns = useTurns(ctx.pr, it);
  const list = turns.data ?? [];
  const start = useStartTalk(ctx.pr, it);
  const cancel = useCancelRun();
  // spec.md section 2.21: the unsent text stays in this browser, also after a reload.
  const name = talkName(ctx.pr, it);
  const draftKey = talkDraftKey(name);
  // The item that a re-review copied to this one.
  const from = it.kind === "reply" ? undefined : it.payload.carried?.from;
  useState(() => from !== undefined && moveDraft(talkDraftKey(String(from)), draftKey));
  const queue = useRunSlots().data?.queue;
  const own = (x: { kind: string; item?: number }) => x.kind === "discuss" && (x.item === it.id || (from !== undefined && x.item === from));
  const waitBox = useWaitBox(draftKey, {
    // A used verdict is a new item of the same talk, so the time of the click also finds the entry.
    wait: (click) => queue?.waiting.find((w) => own(w) || (w.kind === "discuss" && w.pr === ctx.pr && w.at === click?.at)),
    runs: () => list.map((t) => ({ at: t.at, text: t.message })),
  });
  const { text, held: sent } = waitBox;
  // sent: the message waits. The box shows it, and it is read-only.
  // The message waits, or it did not start. The note of the PR page has the full text. The Task view has no such note.
  const lines = useWaitLines(ctx.pr, runner);
  const waiting = lines.find((l) => l.id === waitBox.wait?.id);
  const left = queue?.left.find((l) => (own(l) || (l.kind === "discuss" && l.id === waitBox.sent?.id)) && l.text === text.trim());
  const notStarted = text.trim() ? lines.find((l) => l.id === left?.id) : undefined;
  const state = waiting ?? notStarted;
  const cap = useBoxCap(text);
  // A start that the server refused. run: the run of the PR, or the oldest run of a full pool.
  const [refused, setRefused] = useState<{ text: string; run: number | null } | null>(null);
  const id = `talk-${name}`;
  const box = `${id}-box`;
  // The buttons of a turn leave with its state. A folded talk has no box, so the focus goes to its link, else to its last turn.
  const toBox = () =>
    [box, `talk-link-${name}`, `talk-turn-${list.at(-1)?.run}`]
      .map((x) => document.getElementById(x))
      .find((x) => x !== null)
      ?.focus();
  const held = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!held.current || held.current.isConnected) return;
    held.current = null;
    const a = document.activeElement;
    if (!a || a === document.body) toBox();
  });
  const posted = it.status === "posted";
  const full = talkLeft(list) === 0;
  // The box leaves when the talk reaches the cap. Its focus goes to the first control of the cap line.
  const fullRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const a = document.activeElement;
    if (full && (!a || a === document.body)) fullRef.current?.focus({ preventScroll: true });
  }, [full]);

  // spec.md section 6.26.1: talks on other items and asks run beside this talk. One turn of this talk runs at a time.
  const { waits, where } = useSlots(ctx.pr, runner, { kind: "discuss" });
  const busy = !sent && list.some((t) => t.status === "running") ? turnWaitsText(runner) : null;
  const send = (message: string) => {
    toBox();
    const m = message.trim();
    if (!m) {
      toast.add({ title: "Type a message first." });
      return;
    }
    if (start.isPending || sent) return;
    if (busy) {
      toast.add({ title: busy });
      return;
    }
    setRefused(null);
    start.mutate(
      { message: m, revision: it.revision },
      {
        onSuccess: (r) => {
          if ("conflict" in r) {
            setRefused({ text: refusedLine(runner, r.conflict, where), run: r.conflict.running.run });
            return;
          }
          // The message stays in the box until its run exists.
          if ("waiting" in r) return waitBox.hold(r.waiting, m);
          // Text typed while the request was out stays in the box.
          waitBox.started(m);
          cap.clear();
          ctx.announce(askedText(runner));
        },
        onError: (e) => {
          const refused = e instanceof ItemChanged || (e instanceof ApiError && e.status === 409);
          // The Task view shows the draft too.
          if (it.kind === "reply" && refused) void qc.invalidateQueries({ queryKey: ["task"] });
          if (e instanceof ItemChanged) {
            void qc.invalidateQueries({ queryKey: it.kind === "reply" ? replyKey(ctx.pr) : ["run", e.item.run] });
            toast.add({ title: e.message });
            return;
          }
          // A 409 names its cause in one sentence: the message cap, a missing sync, a running turn, or an item that takes no talk.
          setRefused({ text: e instanceof ApiError && e.status === 409 ? e.message : failText(e), run: null });
          if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: talkKey(ctx.pr, name) });
        },
      },
    );
  };
  if (props.ask)
    props.ask.current = (message) => {
      if (!text.trim()) waitBox.change(message);
      send(message);
    };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || folded) return;
    // The shell key handler never sees it, so the detail stays.
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  if (folded && !list.length && !turns.error && !props.children) return null;
  return (
    <section
      id={id}
      data-talk={name}
      data-folded={folded || undefined}
      aria-label={`Talk with ${runner} about this ${SUBJECT[it.kind]}`}
      className="rl-enter mt-3 grid max-w-[72ch] gap-2 border-l-2 border-rule-strong pl-3"
      onKeyDown={onKeyDown}
    >
      {turns.isPending ? (
        <Skeleton className="h-10 w-full" />
      ) : turns.error ? (
        <p className="m-0 text-sm">
          <Err>Cannot load the talk. {turns.error.message}</Err>
        </p>
      ) : (
        list.length > 0 && (
          <ol
            className={cn("m-0 list-none p-0", folded && "[&>li]:border-b-0 [&>li]:pb-0")}
            onFocus={(e) => {
              held.current = e.target;
            }}
            onBlur={() => {
              held.current = null;
            }}
          >
            {(folded ? list.slice(-1) : list).map((t) => (
              <Turn
                key={t.run}
                t={t}
                posted={posted}
                kind={it.kind}
                waiting={it.revised?.id}
                cancelling={cancel.isPending && cancel.variables === t.run}
                onCancel={() =>
                  cancel.mutate(t.run, {
                    onSuccess: toBox,
                    onError: (e) => toast.add({ title: "Cancel failed", description: failText(e) }),
                  })
                }
                onAgain={props.ended ? null : () => send(t.message)}
                ctx={ctx}
              />
            ))}
          </ol>
        )
      )}
      {props.children}
      {folded ? null : full ? (
        <p data-talk-full className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2">
          <span>{DISCUSS_FULL}</span>
          {/* The box ID: an opened talk focuses its first control. */}
          {ctx.onBrief && (
            <button ref={fullRef} id={box} type="button" className={linkish} onClick={ctx.onBrief}>
              Open the review brief
            </button>
          )}
          <button {...(!ctx.onBrief && { ref: fullRef, id: box })} type="button" className={linkish} title="Key: Esc" onClick={onClose}>
            Close
          </button>
        </p>
      ) : (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
          // On the whole form: the Judge comments panel runs its own batch on Ctrl+Enter.
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send(text);
            }
          }}
        >
          <Textarea
            id={box}
            rows={2}
            maxLength={MAX_QUESTION}
            spellCheck
            autoComplete="off"
            name="message"
            value={text}
            readOnly={sent}
            aria-label={PLACEHOLDER}
            aria-describedby={`${id}-help`}
            placeholder={`${PLACEHOLDER}…`}
            className="field-sizing-fixed resize-y bg-pane leading-normal"
            onChange={(e) => waitBox.change(e.target.value)}
            onPaste={cap.onPaste}
          />
          <BoxCap count={cap.count} cut={cap.cut} />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <Button
              type="submit"
              size="sm"
              data-primary
              disabled={start.isPending || sent || !!busy}
              focusableWhenDisabled
              className="aria-disabled:cursor-default aria-disabled:opacity-50"
              aria-describedby={`${id}-help`}
              aria-keyshortcuts="Control+Enter"
              title="Key: Ctrl+Enter"
            >
              {start.isPending && <LoaderCircle aria-hidden data-icon="inline-start" className="animate-spin motion-reduce:animate-none" />}
              Ask
            </Button>
            {waiting && <EndWait line={waiting} about={`${id}-help`} onDone={toBox} />}
            <Button type="button" size="sm" variant="outline" title="Key: Esc" onClick={onClose}>
              Close
            </Button>
            <span id={`${id}-help`} className="ml-1 text-xs text-muted-foreground">
              {(ctx.onBrief === null ? state?.text : state?.short) ?? talkHint(list, busy ?? waits)}
            </span>
          </div>
        </form>
      )}
      {ctx.onBrief === null && <WaitStatus lines={state ? [state] : []} />}
      {refused && (
        <p role="alert" data-talk-refused className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <Err>{refused.text}</Err>
          {refused.run !== null && (
            <button type="button" className={linkish} onClick={() => ctx.onLog(refused.run as number)}>
              Open it
            </button>
          )}
        </p>
      )}
    </section>
  );
}

// One message and its answer. waiting: the revision that the card or the row shows now.
function Turn(props: {
  t: DiscussTurnDto;
  posted: boolean;
  kind: ReviewItemDto["kind"];
  waiting: number | undefined;
  cancelling: boolean;
  onCancel: () => void;
  onAgain: (() => void) | null;
  ctx: TalkCtx;
}) {
  const { t, ctx } = props;
  const runner = ctx.meta.runner.short;
  const v = turnView(t, runner, props.kind);
  const turnId = `talk-turn-${t.run}`;
  // The buttons of each turn name its message for screen readers.
  const about = `${turnId}-q`;
  // The keys keep the focus on Log when the run ends. Without them, the focused button turns into "Ask again".
  const log = (
    <button key="log" type="button" className={linkish} aria-describedby={about} onClick={() => ctx.onLog(t.run)}>
      <ScrollText aria-hidden className={icon} />
      Log
    </button>
  );
  const again = props.onAgain && (
    <button key="again" type="button" className={linkish} aria-describedby={about} onClick={props.onAgain}>
      Ask again
    </button>
  );
  let status: ReactNode;
  let actions: ReactNode;
  switch (v.kind) {
    case "running":
      status = (
        <span className="inline-flex items-center gap-1.5 text-foreground">
          <LoaderCircle aria-hidden className={cn(icon, "animate-spin motion-reduce:animate-none")} />
          {runner} is reading the code.
        </span>
      );
      actions = (
        <>
          {log}
          <button
            key="cancel"
            type="button"
            className={linkish}
            aria-describedby={about}
            disabled={props.cancelling}
            onClick={props.onCancel}
          >
            {props.cancelling ? "Cancelling…" : "Cancel"}
          </button>
        </>
      );
      break;
    case "answered": {
      const Icon = t.verdict ? VERDICT_ICON[t.verdict] : Check;
      status = v.chip ? (
        <Badge variant="outline" data-verdict={t.verdict}>
          <Icon aria-hidden data-icon="inline-start" />
          {v.chip}
        </Badge>
      ) : (
        <span className="text-foreground">{runner} answered.</span>
      );
      // spec.md section 2.21: the item changed during the run, so the answer applied nothing. Ask again sends the message once more.
      actions = (
        <>
          {turnAgain(t) && again}
          {log}
        </>
      );
      break;
    }
    case "failed":
      status = <Err>{v.text}</Err>;
      actions = (
        <>
          {again}
          {log}
        </>
      );
      break;
    default:
      status = (
        <span className="inline-flex items-center gap-1.5">
          <CircleStop aria-hidden className={icon} />
          You cancelled this message.
        </span>
      );
      actions = (
        <>
          {again}
          {log}
        </>
      );
  }
  const lines = v.kind === "answered" ? outcomeLines(t, { posted: props.posted, waiting: props.waiting, runner, kind: props.kind }) : [];
  return (
    <li id={turnId} data-turn={t.run} tabIndex={-1} className="rl-enter grid grid-cols-[minmax(0,1fr)] gap-1.5 border-b py-2.5 first:pt-0">
      <p className="m-0 flex gap-2">
        <User aria-hidden className={cn(icon, "mt-[3px] text-muted-foreground")} />
        <span id={about} className="min-w-0 font-medium whitespace-pre-line [overflow-wrap:anywhere]">
          <span className="sr-only">You wrote: </span>
          {t.message}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2">
        <AiAvatar meta={ctx.meta} />
        <RunStatus state={v.kind}>{status}</RunStatus>
        {v.kind === "running" && <Started at={v.startedAt} />}
        <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">{actions}</span>
      </div>
      {v.kind === "answered" && (
        <div className="rl-fade grid pl-7">
          {v.answer && (
            <div className="[overflow-wrap:anywhere]">
              <Text text={v.answer} />
            </div>
          )}
          {v.reason?.trim() && (
            <p className="m-0 mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              <Inline text={v.reason} />
            </p>
          )}
          <Cites cites={t.cites} flush ctx={ctx} />
          <Suggestions notes={t.notes} card={turnId} flush ctx={ctx} />
          {lines.map((l) => (
            <p key={l} data-talk-outcome className="m-0 mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
              <Info aria-hidden className="size-[13px] shrink-0" />
              <span className="min-w-0">{l}</span>
              {t.applied.draft !== undefined && (
                <button type="button" className={linkish} onClick={() => ctx.toDraft(t.applied.draft as number)}>
                  Go to the draft
                </button>
              )}
            </p>
          ))}
        </div>
      )}
    </li>
  );
}

// spec.md section 2.21: the More items of a thread that posted findings started. An inline comment holds one finding. A general
// comment holds many items, and each of its findings gets an item with its name. The run detail gives the kinds, so a question gets no
// item: a posted question takes no talk.
export function TalkMenu({ t, runner, onOpen }: { t: TalkThread; runner: string; onOpen: (item: number) => void }) {
  const d = useRun(t.shared ? t.run : null);
  const first = t.items[0];
  if (!t.shared)
    return first === undefined ? null : (
      <DropdownMenuItem onClick={() => onOpen(first)}>
        <MessagesSquare aria-hidden />
        Ask {runner} about this comment
      </DropdownMenuItem>
    );
  return (d.data?.items ?? [])
    .filter((x) => x.kind === "finding" && t.items.includes(x.id))
    .map((x) => (
      <DropdownMenuItem key={x.id} data-talk-item={x.id} onClick={() => onOpen(x.id)}>
        <MessagesSquare aria-hidden />
        <span className="truncate">
          Ask {runner} about “{mdSnippet(draftTitle(x), 60)}”
        </span>
      </DropdownMenuItem>
    ));
}

// The talk of a posted finding under its thread. The run detail of the finding gives its revision for the start.
export function ThreadTalk({ item, run, onClose, ctx }: { item: number; run: number; onClose: () => void; ctx: TalkCtx }) {
  const d = useRun(run);
  const it = d.data?.items.find((x) => x.id === item);
  if (it) return <Talk it={it} onClose={onClose} ctx={ctx} />;
  if (d.isPending) return <Skeleton className="mt-3 h-10 max-w-[72ch]" />;
  return (
    <p className="m-0 mt-3 text-sm">
      <Err>Cannot load the finding of this comment. {d.error ? failText(d.error) : "Its review run no longer lists it."}</Err>
    </p>
  );
}

// spec.md sections 2.1 and 2.20: the new text of a changed finding or question as a word diff against the current text, with Use the
// new text and Keep mine. For a reply draft, the new verdict of a talk with its reply. over: a new message ended its wait, so it has no buttons.
// plan: the change of the plan that comes with the verdict (verdict-talk.md section 4.1). onTake then takes both, and onKeep drops both.
export function FindingRevision(props: {
  it: ReviewItemDto;
  rev: ReviewItemDto;
  busy: boolean;
  runner: string;
  over?: boolean;
  plan?: PlanChange;
  onTake: () => void;
  onKeep: () => void;
}) {
  const id = useId();
  const parts = revisionParts(props.it, props.rev);
  const what = SUBJECT[props.it.kind];
  const verdict = props.it.kind === "reply";
  const { plan } = props;
  const proof = verdict ? replyOf(props.rev).proof : null;
  return (
    <section
      aria-labelledby={`${id}-t`}
      data-revision={props.rev.id}
      className="rl-enter mt-3 max-w-[72ch] border-l-2 border-pen/60 pl-2.5"
    >
      <p id={`${id}-t`} className="m-0 flex flex-wrap items-center gap-x-1.5 text-sm font-semibold">
        <PenLine aria-hidden className="size-[13px] shrink-0 text-pen" />
        {plan
          ? `${props.runner} thinks the plan is wrong here.`
          : verdict
            ? `${props.runner} proposes a new ${parts.severity ? "verdict" : "reply"}`
            : what === "question"
              ? `${props.runner} reworded this question`
              : `${props.runner} changed this point`}
      </p>
      {plan && (
        <p data-diff-plan className="m-0 mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span className="font-semibold">Plan: </span>
          <DiffText
            parts={[
              { kind: "del", text: plan.quote },
              { kind: "same", text: "\n" },
              { kind: "add", text: plan.now },
            ]}
          />
        </p>
      )}
      {parts.severity && (
        <p data-diff-severity className="m-0 mt-1 text-sm">
          <span className="font-semibold">{verdict ? "Verdict" : "Severity"}:</span> <DiffText parts={parts.severity} />
        </p>
      )}
      {parts.title && (
        <p data-diff-title className="m-0 mt-1 font-medium whitespace-pre-wrap [overflow-wrap:anywhere]">
          <DiffText parts={parts.title} />
        </p>
      )}
      <p data-diff className="m-0 mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {verdict && <span className="font-semibold">Reply: </span>}
        <DiffText parts={parts.body} />
      </p>
      {proof && (
        <p className="m-0 mt-1 text-xs text-muted-foreground">
          <ProofLine r={{ proof: proofState({ proof }), at: `${proof.path}:${proof.line}` }} />
        </p>
      )}
      {parts.why && (
        <p data-diff-why className="m-0 mt-1 text-ink-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span className="font-semibold">Why:</span> <DiffText parts={parts.why} />
        </p>
      )}
      <p id={`${id}-d`} className="m-0 mt-1.5 text-xs text-muted-foreground">
        {props.over
          ? DISCUSS_OVERTAKEN.message
          : plan
            ? "Change the plan and fix takes the new verdict and picks Fix. The new text applies to each later run of this task. Nothing starts before you send the comment. Keep the plan drops the proposal."
            : verdict
              ? "Use this verdict changes the verdict and the reply draft, and sets the choice of the row. The reply is not accepted yet. Keep mine drops the proposal."
              : `Struck text leaves your text, underlined text comes in. Use the new text makes it the ${what}, not accepted. Keep mine drops it.`}
      </p>
      {!props.over && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="outline" disabled={props.busy} aria-describedby={`${id}-d`} onClick={props.onTake}>
            <Check aria-hidden data-icon="inline-start" />
            {plan ? "Change the plan and fix" : verdict ? "Use this verdict" : "Use the new text"}
          </Button>
          <Button size="sm" variant="outline" disabled={props.busy} aria-describedby={`${id}-d`} onClick={props.onKeep}>
            <Undo2 aria-hidden data-icon="inline-start" />
            {plan ? "Keep the plan" : "Keep mine"}
          </Button>
        </div>
      )}
    </section>
  );
}
