// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// ps6-ps7-plan.md section 4, PS6-C, and part-session.md section 2.14 step 3: the groups of the sorted PR comments of a task part, each
// with one choice. Fix groups go to the part session with "Send N groups". Push back and Reply only keep the draft of the sort, which
// the user accepts and posts from the PR view. Each row shows the comment of the reviewer first, then the verdict word, the proof state,
// and the basis (build-record.md section 6), and then the reply draft. A thread that came back says why (task-comments.md section 3.1).
import { CircleAlert } from "lucide-react";
import type { PartCommentsDto } from "../../shared/dto";
import type { Basis, BasisSource } from "../../shared/review";
import { ChoiceToggle } from "../components/ChoiceToggle";
import { ClampText } from "../components/ClampText";
import { JudgedBadge, ProofLine } from "../fix/Judged";
import { JudgementChip } from "../review/ReplyDraft";
import { type CommentChoice, type CommentPicks, choiceOf, commentPr, openGroups } from "./model";

const BASIS: Record<BasisSource, string> = { plan: "the plan", answers: "your answers", task: "the task text" };

function BasisLine({ b }: { b: Basis }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
      <span className="[overflow-wrap:anywhere]">{`Based on ${BASIS[b.source]}: “${b.quote}”`}</span>
      {!b.found && (
        <span className="inline-flex items-center gap-1 font-medium text-ink-2">
          <CircleAlert aria-hidden className="size-[13px] shrink-0" />
          Quote not found
        </span>
      )}
    </span>
  );
}

function notesOf(x: PartCommentsDto["groups"][number]["threads"][number], runner: string): string[] {
  return [
    ...(x.back === "cannot" ? [x.backReason ? `${runner} could not fix this: ${x.backReason}` : `${runner} could not fix this.`] : []),
    ...(x.back === "no-change" ? ["The last run changed no file."] : []),
    ...(x.back === "no-answer" ? ["The last run gave no answer for this comment."] : []),
    ...(x.state === "again" ? [`${x.comment?.author ?? "A reviewer"} wrote again after this draft.`] : []),
  ];
}

// The groups of one PR of the part. named: the part has several PRs, so the heading names this one.
export function CommentGroups(props: {
  of: PartCommentsDto;
  named: boolean;
  runner: string;
  picks: CommentPicks;
  onPick: (group: string, choice: CommentChoice) => void;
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
          return (
            <li key={g.key} data-group={g.n} className="grid gap-2 rounded-md border bg-card px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span id={label} className="text-sm font-semibold">
                  Group {g.n}
                </span>
                <ChoiceToggle
                  labelledBy={label}
                  disabled={props.disabled}
                  value={choiceOf(g, props.picks)}
                  onChange={(c) => c && props.onPick(g.key, c)}
                />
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
                    {notesOf(x, props.runner).map((n) => (
                      <span key={n} className="text-xs font-medium text-ink-2 [overflow-wrap:anywhere]">
                        {n}
                      </span>
                    ))}
                    <div className="grid gap-0.5 text-xs text-muted-foreground">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        {x.verdict ? <JudgedBadge v={x.verdict} /> : x.judgement && <JudgementChip j={x.judgement} />}
                        <ProofLine r={x} />
                      </span>
                      {x.basis && <BasisLine b={x.basis} />}
                    </div>
                    {x.draft.body && (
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
