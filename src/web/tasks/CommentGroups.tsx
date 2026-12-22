// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// ps6-ps7-plan.md section 4, PS6-C, and part-session.md section 2.14 step 3: the groups of the sorted PR comments of a task part, each
// with one choice. Fix groups go to the part session with "Send N groups". The drafts of a Reply group post with the confirm of the task.
// Each row shows the comment of the reviewer first, then the verdict word, the proof state, and the basis (build-record.md section 6), and
// then the reply draft with Edit and Discard. A thread that came back says why (task-comments.md section 3.1). A group with a reason
// against its fix has the choices Fix anyway and Use the reply (section 3.7). The final, discarded, and failed replies follow the groups.
import { CircleAlert, Pencil, RotateCw, Undo2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { PartCommentsDto } from "../../shared/dto";
import type { BasisSource, ReplyPayload } from "../../shared/review";
import { atWork, takesChoice } from "../../shared/task-status";
import { ChoiceToggle } from "../components/ChoiceToggle";
import { ClampText } from "../components/ClampText";
import { JudgedBadge, ProofLine } from "../fix/Judged";
import { dropPost, retryResolve } from "../publish/data";
import { JudgementChip, Revision } from "../review/ReplyDraft";
import { Editor, storedEdit, writeEdit } from "../review/Triage";
import { actOnDraft, toNewest } from "./data";
import { type CommentChoice, type CommentPicks, choiceOf, commentPr, objected, type CommentRow as Row, replies } from "./model";

const BASIS: Record<BasisSource, string> = { plan: "the plan", answers: "your answers", task: "the task text" };

const FIX = { value: "fix", label: "Fix" } as const;
const REPLY = { value: "reply", label: "Reply" } as const;
const FIX_ANYWAY = { value: "fix", label: "Fix anyway" } as const;
const USE_REPLY = { value: "reply", label: "Use the reply" } as const;
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

// A text that the app looked up, with its state.
function QuoteLine({ text, found }: { text: string; found: boolean }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
      <span className="[overflow-wrap:anywhere]">{text}</span>
      {!found && (
        <span className="inline-flex items-center gap-1 font-medium text-ink-2">
          <CircleAlert aria-hidden className="size-[13px] shrink-0" />
          Quote not found
        </span>
      )}
    </span>
  );
}

// verdict-talk.md section 3: what Fix changes in the plan. null: Fix goes against nothing.
function planLine(x: Row, fix: boolean, runner: string): string | null {
  if (!x.plan) return null;
  const { source, changedAt } = x.plan;
  if (changedAt !== null)
    return source === "answers"
      ? `You changed this answer on ${day(changedAt)}. ${runner} used the old one.`
      : `You changed this plan text on ${day(changedAt)}. ${runner} used the old text.`;
  if (!fix) return null;
  if (source === "plan") return `Fix goes against the plan. ${runner} gets your choice as a change of the plan.`;
  if (source === "answers") return `Fix goes against your earlier answer. ${runner} gets your choice as a change of that answer.`;
  return `${runner} left this point to you. It gets your choice as a decision for the whole task.`;
}

function notesOf(x: Row, fix: boolean, runner: string): string[] {
  const plan = planLine(x, fix, runner);
  return [
    ...(x.back === "cannot" ? [x.backReason ? `${runner} could not fix this: ${x.backReason}` : `${runner} could not fix this.`] : []),
    ...(x.back === "objection" ? [`${runner} found a reason against this fix: ${x.backReason}`] : []),
    ...(x.back === "no-change" ? ["The last run changed no file."] : []),
    ...(x.back === "no-answer" ? ["The last run gave no answer for this comment."] : []),
    ...(x.state === "again" ? [`${x.comment?.author ?? "A reviewer"} wrote again after this draft.`] : []),
    ...(plan ? [plan] : []),
  ];
}

// The ID of a row, for the focus after an action.
export const rowId = (pr: number, thread: number) => `comment-row-${pr}-${thread}`;

// work: the requests of one click. row: the element that keeps the focus after it. It rejects with the refusal of the server.
type OnAct = (row: string, work: () => Promise<unknown>) => Promise<void>;

// The reply of a row that the user can still change. The editor is the one of the PR view and keeps its unsent text (Triage.tsx).
function ReplyBox(props: { pr: number; x: Row; title: string; disabled: boolean; edit: Edit; onAct: OnAct }) {
  const { pr, x, edit } = props;
  const row = rowId(pr, x.thread);
  const it = x.draft;
  const act = (work: () => Promise<unknown>) => void props.onAct(row, work).catch(() => {});
  if (edit.open === it.id)
    return (
      <Editor
        it={it}
        busy={props.disabled}
        flush
        saveLabel="Save"
        ctx={{
          pr,
          edit: () => {
            edit.set(null);
            requestAnimationFrame(() => document.getElementById(row)?.focus({ preventScroll: true }));
          },
          save: (_, body) =>
            void props
              .onAct(row, () => actOnDraft(it, [...toNewest(x), { action: "edit", body }]))
              .then(() => {
                writeEdit(pr, it.id, null);
                edit.set(null);
              })
              // The refusal shows under the status. The editor keeps the text.
              .catch(() => {}),
          quiet: (id) => edit.quiet === id,
        }}
      />
    );
  const place = `${row}-place`;
  // The server moves only a draft with a text to the newest message.
  const stuck = x.state === "again" && !it.body.trim();
  return (
    <>
      {stuck ? (
        <span className="text-xs text-muted-foreground">No reply text. Discard it, then sort the comment again.</span>
      ) : (
        <ReplyText title={props.title} text={it.body} resolves={(it.payload as ReplyPayload).resolveTick === true} />
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {!stuck && (
          <Button size="sm" variant="outline" disabled={props.disabled} aria-describedby={place} onClick={() => edit.set(it.id)}>
            <Pencil aria-hidden data-icon="inline-start" />
            Edit
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={props.disabled}
          aria-describedby={place}
          onClick={() =>
            act(async () => {
              await actOnDraft(it, [{ action: "discard" }]);
              writeEdit(pr, it.id, null);
            })
          }
        >
          <X aria-hidden data-icon="inline-start" />
          Discard
        </Button>
      </div>
    </>
  );
}

function ReplyText({ title, text, resolves }: { title: string; text: string; resolves: boolean }) {
  const has = text.trim() !== "";
  const note = resolves
    ? has
      ? "Resolves the thread after the post."
      : "Resolves the thread without a reply."
    : has
      ? null
      : "No reply text.";
  return (
    <div data-sort-draft className="grid gap-0.5 border-l-2 pl-2.5">
      <span className="text-xs font-semibold text-ink-2">{title}</span>
      {has && <ClampText text={text} name="the reply" className="text-ink-2" />}
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </div>
  );
}

// open: the item of the open editor. quiet: the item whose editor opened with the page, so it does not take the focus.
type Edit = { open: number | null; quiet: number | null; set: (item: number | null) => void };

// What a row offers under its comment, by its state (task-comments.md section 3.1).
function RowReply(props: { pr: number; x: Row; hide: boolean; runner: string; disabled: boolean; edit: Edit; onAct: OnAct }) {
  const { pr, x, runner, onAct } = props;
  const row = rowId(pr, x.thread);
  const act = (work: () => Promise<unknown>) => void onAct(row, work).catch(() => {});
  const line = (text: string) => <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{text}</span>;
  if (atWork(x)) return line("The reply comes with the commit.");
  if (x.state === "none")
    return (
      <span className="flex flex-wrap items-center gap-2">
        {line(
          (x.draft.payload as ReplyPayload).discardedBy === "user"
            ? "You discarded the reply."
            : `${runner} found that no reply is needed.`,
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={props.disabled}
          aria-describedby={`${row}-place`}
          onClick={() => act(() => actOnDraft(x.draft, [{ action: "restore" }]))}
        >
          <Undo2 aria-hidden data-icon="inline-start" />
          Restore
        </Button>
      </span>
    );
  if (x.post && x.state === "unresolved") {
    const { id, body, error } = x.post;
    const fail = error ?? "no reason given.";
    return (
      <>
        {body && <ReplyText title="Final reply:" text={body} resolves={false} />}
        {line(body ? `The reply went out. Only the resolve of the thread failed: ${fail}` : `The resolve of the thread failed: ${fail}`)}
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          disabled={props.disabled}
          aria-describedby={`${row}-place`}
          onClick={() => act(() => retryResolve(id))}
        >
          <RotateCw aria-hidden data-icon="inline-start" />
          Resolve again
        </Button>
      </>
    );
  }
  if (x.post) {
    const { id, body, error, unknown } = x.post;
    const late = x.state === "late";
    return (
      <>
        <ReplyText title="Final reply:" text={body} resolves={(x.draft.payload as ReplyPayload).resolveTick === true} />
        {x.state === "posting"
          ? line("The reply is on its way.")
          : line(
              unknown
                ? `The app does not know if this reply went out. ${late ? "“Back to the draft”" : "The next post"} checks that first.`
                : `This reply did not go out: ${error ?? "no reason given."}${late ? " The thread has a newer message, so the reply cannot post." : ""}`,
            )}
        {(late || (x.state === "failed" && !unknown)) && (
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            disabled={props.disabled}
            aria-describedby={`${row}-place`}
            onClick={() => act(() => dropPost(id, false, true))}
          >
            <Undo2 aria-hidden data-icon="inline-start" />
            Back to the draft
          </Button>
        )}
      </>
    );
  }
  const rev = x.draft.revised;
  if (x.state === "decide" && rev)
    return (
      <Revision
        it={x.draft}
        rev={rev}
        who={runner}
        busy={props.disabled}
        ctx={{
          revision: {
            take: (r, it) => act(() => actOnDraft(r, [{ action: "use-revision", draft: it.revision }])),
            keep: (r) => act(() => actOnDraft(r, [{ action: "keep-mine" }])),
          },
        }}
      />
    );
  if (props.hide) return null;
  return (
    <ReplyBox
      pr={pr}
      x={x}
      title={x.state === "ready" ? "Final reply:" : "Reply draft:"}
      disabled={props.disabled}
      edit={props.edit}
      onAct={onAct}
    />
  );
}

// The comments of one PR of the part: the groups that take a choice, then each other thread. named: the part has several PRs, so the
// heading names this one.
export function CommentGroups(props: {
  of: PartCommentsDto;
  named: boolean;
  runner: string;
  picks: CommentPicks;
  onPick: (group: string, choice: CommentChoice) => void;
  // Draft reply: a new sort of these threads.
  onDraft: (threads: number[]) => void;
  onAct: OnAct;
  disabled: boolean;
}) {
  const { pr } = props.of;
  const title = `comment-groups-title-${pr}`;
  const [quiet] = useState(() => storedEdit(pr));
  const [open, setOpen] = useState(quiet);
  const edit: Edit = { open, quiet, set: setOpen };
  return (
    <section aria-labelledby={title} className="grid gap-2" data-comment-groups={pr}>
      <h3 id={title} className="m-0 text-sm font-semibold [overflow-wrap:anywhere]">
        {props.named ? `Sorted comments of ${commentPr(props.of)}` : "Sorted PR comments"}
      </h3>
      <ol className="m-0 grid list-none gap-2 p-0">
        {props.of.groups.map((g) => {
          const label = `comment-group-${pr}-${g.n}`;
          const takes = g.threads.some(takesChoice);
          const revision = g.threads.some((x) => x.state === "decide");
          const choice = takes ? choiceOf(g, props.picks) : null;
          const against = takes && objected(g);
          const usable = replies(g);
          return (
            <li key={g.key} {...(takes && { "data-group": g.n })} className="grid gap-2 rounded-md border bg-card px-3 py-2">
              {takes && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span id={label} className="text-sm font-semibold">
                    Group {g.n}
                  </span>
                  {!revision && (
                    <span className="flex flex-wrap items-center gap-2">
                      <ChoiceToggle
                        labelledBy={label}
                        disabled={props.disabled}
                        value={choice}
                        choices={!against ? [FIX, REPLY] : usable ? [FIX_ANYWAY, USE_REPLY] : [FIX_ANYWAY]}
                        onChange={(c) => c && c !== "pushback" && props.onPick(g.key, c)}
                      />
                      {against && !usable && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={props.disabled}
                          onClick={() => props.onDraft(g.threads.map((x) => x.thread))}
                        >
                          Draft reply
                        </Button>
                      )}
                    </span>
                  )}
                </div>
              )}
              <ul className="m-0 grid list-none gap-3 p-0">
                {g.threads.map((x) => (
                  <li
                    key={x.thread}
                    id={rowId(pr, x.thread)}
                    data-thread={x.thread}
                    data-state={x.state}
                    data-task-item
                    tabIndex={-1}
                    className="grid gap-1 rounded text-sm"
                  >
                    <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {x.comment && <span className="text-sm font-semibold text-foreground">{x.comment.author}</span>}
                      <span id={`${rowId(pr, x.thread)}-place`} translate="no" className="min-w-0 truncate font-mono">
                        {x.place}
                      </span>
                    </span>
                    {x.comment && x.state !== "none" && <ClampText text={x.comment.text} name={`the comment of ${x.comment.author}`} />}
                    {takes && <Judged x={x} fix={choice === "fix"} runner={props.runner} />}
                    <RowReply
                      pr={pr}
                      x={x}
                      hide={against && (!usable || choice === "fix")}
                      runner={props.runner}
                      disabled={props.disabled}
                      edit={edit}
                      onAct={props.onAct}
                    />
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// Why the thread came back, the reason against a fix, and the verdict of the sort.
function Judged({ x, fix, runner }: { x: Row; fix: boolean; runner: string }) {
  return (
    <>
      {notesOf(x, fix, runner).map((n) => (
        <span key={n} className="text-xs font-medium text-ink-2 [overflow-wrap:anywhere]">
          {n}
        </span>
      ))}
      {x.objection && (
        <span data-objection className="text-xs text-muted-foreground">
          <QuoteLine
            text={[x.objection.cite || "No place given", x.objection.quote && `“${x.objection.quote}”`].filter(Boolean).join(": ")}
            found={x.objection.found}
          />
        </span>
      )}
      <div className="grid gap-0.5 text-xs text-muted-foreground">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          {x.verdict ? <JudgedBadge v={x.verdict} /> : x.judgement && <JudgementChip j={x.judgement} />}
          <ProofLine r={x} />
        </span>
        {x.basis && <QuoteLine text={`Based on ${BASIS[x.basis.source]}: “${x.basis.quote}”`} found={x.basis.found} />}
      </div>
    </>
  );
}
