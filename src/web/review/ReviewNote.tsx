// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The hint above the first section of your own PR without a review (docs/plans/review-v2/review-queue.md D16 and T15). Waits.tsx has the
// lines of the starts that wait.
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { BriefDto, MetaDto, PrRow, RunDto } from "../../shared/dto";
import { archived } from "../../shared/views";
import type { ThreadModel } from "../pr/threads";
import { dismissReviewHint, loadLastProfile, reviewHintDismissed } from "./data";
import { briefProfile, profileOf } from "./model";

// runs: they show a click and a run end before the PR refetches. An archived PR gets no sync, so its head can be old.
export const hintDue = (pr: PrRow, runs: RunDto[] | undefined) =>
  pr.role === "AUTHOR" &&
  pr.toReview?.kind === "review" &&
  !pr.toReview.taskReviewed &&
  !archived(pr) &&
  !runs?.some((r) => r.kind === "review" && (r.status === "running" || (r.summary && !(r.explain ?? r.profile === "explain"))));

export const hintText = (runner: string, pr: Pick<PrRow, "reviewers">, threads: Pick<ThreadModel, "msgs">[]) =>
  pr.reviewers.some((r) => r.status !== "UNAPPROVED") || threads.some((t) => t.msgs.some((m) => !m.who.me && !m.deleted))
    ? `${runner} has not reviewed this pull request.`
    : "Review it before your colleagues do.";

// The profile that the brief preselects. An Explain profile gives way to the first review profile.
export function hintProfile(brief: BriefDto, last: string | null, profiles: MetaDto["profiles"]) {
  const p = profileOf(profiles, briefProfile(brief, last, profiles).profile);
  return p?.explain ? profiles.find((x) => !x.explain) : p;
}

// brief undefined: it still loads. The text keeps its line, so the page does not move.
export function ReviewHint(o: {
  pr: PrRow;
  meta: MetaDto;
  runs: RunDto[] | undefined;
  threads: ThreadModel[];
  brief: BriefDto | undefined;
  starting: boolean;
  // Why the server refused the last start.
  refusal: string | null;
  onStart: (profile: string) => void;
  onDismissed: () => void;
}) {
  const { pr, meta, brief } = o;
  const [gone, setGone] = useState(() => reviewHintDismissed(pr.id));
  if (gone || !hintDue(pr, o.runs) || meta.profiles.every((p) => p.explain)) return null;
  const profile = brief && hintProfile(brief, loadLastProfile(), meta.profiles);
  return (
    <Alert role="note" data-review-hint className="mt-4 max-w-[760px]">
      <AlertTitle>{hintText(meta.runner.short, pr, o.threads)}</AlertTitle>
      <AlertDescription>Profile: {profile ? `${profile.name}.` : "…"}</AlertDescription>
      {o.refusal && (
        <p role="alert" id="hint-refusal" className="m-0 text-sm text-destructive [overflow-wrap:anywhere]">
          {o.refusal}
        </p>
      )}
      <div className="mt-1.5 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!profile || o.starting}
          focusableWhenDisabled
          aria-describedby={o.refusal ? "hint-refusal" : undefined}
          onClick={() => profile && o.onStart(profile.id)}
        >
          Review now
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            dismissReviewHint(pr.id);
            setGone(true);
            o.onDismissed();
          }}
        >
          Dismiss for this pull request
        </Button>
      </div>
    </Alert>
  );
}
