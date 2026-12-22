// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// ps6-ps7-plan.md section 4, PS6-C, and part-session.md section 2.14 step 3: the groups of the sorted PR comments of a task part, each
// with one choice. Fix groups go to the part session with "Send N groups". Push back and Reply only keep the draft of the sort, which
// the user accepts and posts from the PR view. Each row shows the comment of the reviewer first, then the verdict word, the proof state,
// and the basis (build-record.md section 6), and then the reply draft. A thread that came back says why (task-comments.md section 3.1).
// A group with a reason against its fix has the choices Fix anyway and Use the reply (section 3.7).
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PartCommentsDto } from "../../shared/dto";
import type { BasisSource } from "../../shared/review";
import { ChoiceToggle } from "../components/ChoiceToggle";
import { ClampText } from "../components/ClampText";
import { JudgedBadge, ProofLine } from "../fix/Judged";
import { JudgementChip } from "../review/ReplyDraft";
import { type CommentChoice, type CommentPicks, choiceOf, commentPr, objected, openGroups, replies } from "./model";

const BASIS: Record<BasisSource, string> = { plan: "the plan", answers: "your answers", task: "the task text" };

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

type Row = PartCommentsDto["groups"][number]["threads"][number];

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

// The groups of one PR of the part. named: the part has several PRs, so the heading names this one.
export function CommentGroups(props: {
  of: PartCommentsDto;
  named: boolean;
  runner: string;
  picks: CommentPicks;
  onPick: (group: string, choice: CommentChoice) => void;
  // Draft reply: a new sort of these threads.
  onDraft: (threads: number[]) => void;
  disabled: boolean;
}) {
  const { pr } = props.of;
  const title = `comment-groups-title-${pr}`;
  return (
    <section aria-labelledby={title} className="grid gap-2" data-comment-groups={pr}>
      <h3 id={title} className="m-0 text-sm font-semibold [overflow-wrap:anywhere]">
        {props.named ? `Sorted comments of ${commentPr(props.of)}` : "Sorted PR comments"}
      </h3>
      <ol className="m-0 grid list-none gap-2 p-0">
        {openGroups(props.of).map((g) => {
          const label = `comment-group-${pr}-${g.n}`;
          const choice = choiceOf(g, props.picks);
          const against = objected(g);
          const usable = replies(g);
          return (
            <li key={g.key} data-group={g.n} className="grid gap-2 rounded-md border bg-card px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span id={label} className="text-sm font-semibold">
                  Group {g.n}
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <ChoiceToggle
                    labelledBy={label}
                    disabled={props.disabled}
                    value={choice}
                    {...(against && { choices: usable ? [FIX_ANYWAY, USE_REPLY] : [FIX_ANYWAY] })}
                    onChange={(c) => c && props.onPick(g.key, c)}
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
              </div>
              <ul className="m-0 grid list-none gap-3 p-0">
                {g.threads.map((x) => (
                  <li key={x.thread} data-thread={x.thread} className="grid gap-1 text-sm">
                    <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {x.comment && <span className="text-sm font-semibold text-foreground">{x.comment.author}</span>}
                      <span translate="no" className="min-w-0 truncate font-mono">
                        {x.place}
                      </span>
                    </span>
                    {x.comment && <ClampText text={x.comment.text} name={`the comment of ${x.comment.author}`} />}
                    {notesOf(x, choice === "fix", props.runner).map((n) => (
                      <span key={n} className="text-xs font-medium text-ink-2 [overflow-wrap:anywhere]">
                        {n}
                      </span>
                    ))}
                    {x.objection && (
                      <span data-objection className="text-xs text-muted-foreground">
                        <QuoteLine
                          text={[x.objection.cite || "No place given", x.objection.quote && `“${x.objection.quote}”`]
                            .filter(Boolean)
                            .join(": ")}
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
                    {x.draft.body && !(against && (!usable || choice === "fix")) && (
                      <div data-sort-draft className="grid gap-0.5 border-l-2 pl-2.5">
                        <span className="text-xs font-semibold text-ink-2">Reply draft:</span>
                        <ClampText text={x.draft.body} name="the reply draft" className="text-ink-2" />
                      </div>
                    )}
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
