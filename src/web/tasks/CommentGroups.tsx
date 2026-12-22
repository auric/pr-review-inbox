// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// ps6-ps7-plan.md section 4, PS6-C, and part-session.md section 2.14 step 3: the groups of the sorted PR comments of a task part, each
// with one choice. Fix groups go to the part session with "Send N groups". Push back and Reply only keep the draft of the sort, which
// the user accepts and posts from the PR view. Each comment shows its verdict word, proof state, and basis (build-record.md section 6).
import { CircleAlert } from "lucide-react";
import type { PartCommentsDto } from "../../shared/dto";
import type { Basis, BasisSource } from "../../shared/review";
import { ChoiceToggle } from "../components/ChoiceToggle";
import { JudgedBadge, ProofLine } from "../fix/Judged";
import { JudgementChip } from "../review/ReplyDraft";
import { type CommentChoice, type CommentPicks, choiceOf, commentPr } from "./model";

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

// The groups of one PR of the part. named: the part has several PRs, so the heading names this one.
export function CommentGroups(props: {
  of: PartCommentsDto;
  named: boolean;
  picks: CommentPicks;
  onPick: (group: number, choice: CommentChoice) => void;
  disabled: boolean;
}) {
  const { pr, sorted } = props.of;
  const title = `comment-groups-title-${pr}`;
  return (
    <section aria-labelledby={title} className="grid gap-2" data-comment-groups={pr}>
      <h3 id={title} className="m-0 text-sm font-semibold [overflow-wrap:anywhere]">
        {props.named ? `Sorted comments of ${commentPr(props.of)}` : "Sorted PR comments"}
      </h3>
      <ol className="m-0 grid list-none gap-2 p-0">
        {sorted?.groups.map((g) => {
          const label = `comment-group-${pr}-${g.n}`;
          return (
            <li key={g.n} data-group={g.n} className="grid gap-2 rounded-md border bg-card px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span id={label} className="text-sm font-semibold">
                  Group {g.n}
                </span>
                <ChoiceToggle
                  labelledBy={label}
                  disabled={props.disabled}
                  value={choiceOf(g, props.picks)}
                  onChange={(c) => c && props.onPick(g.n, c)}
                />
              </div>
              <ul className="m-0 grid list-none gap-1.5 p-0">
                {g.threads.map((x) => (
                  <li key={x.thread} data-thread={x.thread} className="grid gap-0.5 text-sm">
                    <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span translate="no" className="min-w-0 truncate font-mono">
                        {x.place}
                      </span>
                      {x.verdict ? <JudgedBadge v={x.verdict} /> : x.judgement && <JudgementChip j={x.judgement} />}
                    </span>
                    {(x.proof || x.basis) && (
                      <div className="grid gap-0.5 text-xs text-muted-foreground">
                        <ProofLine r={x} />
                        {x.basis && <BasisLine b={x.basis} />}
                      </div>
                    )}
                    {x.body && <p className="m-0 line-clamp-3 whitespace-pre-wrap text-ink-2">{x.body}</p>}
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
