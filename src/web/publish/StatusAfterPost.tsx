// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The review status that goes with a post: the choice in the confirm, and the line that shows what became of it.
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import type { PrRow } from "../../shared/dto";
import { type AfterPost, closeAfterPost, type StatusPick, setStatusAfter, VERB } from "./afterPost";

const NAME: Record<StatusPick, string> = { APPROVED: "Approve", NEEDS_WORK: "Needs work" };
const KEEP: Record<string, string> = { APPROVED: "Keep Approved", NEEDS_WORK: "Keep Needs work" };

// The rule of the header buttons (Header.tsx ReviewButtons).
export const canReview = (pr: PrRow) => pr.role === "REVIEWER" && pr.state === "OPEN";

// The current status is the default, and it is no choice of its own: value null keeps it.
export function StatusChoice(p: { current: string | null; value: StatusPick | null; onChange: (v: StatusPick | null) => void }) {
  const picks = (["APPROVED", "NEEDS_WORK"] as const).filter((s) => s !== p.current);
  const row = (v: StatusPick | null, label: string) => (
    <label key={label} className="inline-flex min-h-6 cursor-pointer items-center gap-1.5">
      <input
        type="radio"
        name="status-after-post"
        className="m-0 accent-foreground"
        checked={p.value === v}
        onChange={() => p.onChange(v)}
      />
      {label}
    </label>
  );
  return (
    <FieldSet data-status-choice aria-describedby="status-choice-note" className="gap-1 text-sm">
      <FieldLegend variant="label" className="mb-0">
        Your review status
      </FieldLegend>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {row(null, KEEP[p.current ?? ""] ?? "No status")}
        {picks.map((s) => row(s, NAME[s]))}
      </div>
      <p id="status-choice-note" className="m-0 text-xs text-muted-foreground">
        The status goes out last, and only when every comment is posted.
      </p>
    </FieldSet>
  );
}

export function AfterPostLine({ pr, a }: { pr: PrRow; a: AfterPost }) {
  const qc = useQueryClient();
  if (a.state === "waiting")
    return (
      <p role="status" data-after-post="waiting" className="m-0 flex items-center gap-1.5 py-2.5 text-ink-2">
        <LoaderCircle aria-hidden className="size-[15px] shrink-0 animate-spin motion-reduce:animate-none" />
        {a.text}
      </p>
    );
  return (
    <div data-after-post="failed" className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
      <p role="alert" className="m-0 flex min-w-0 flex-[1_1_28ch] items-start gap-1.5 text-destructive [overflow-wrap:anywhere]">
        <CircleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />
        {a.text}
      </p>
      <span className="ml-auto flex gap-1.5">
        {canReview(pr) && (
          <Button size="sm" variant="outline" onClick={() => void setStatusAfter(qc, pr, { ids: null, status: a.status, head: a.head })}>
            {VERB[a.status]}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => closeAfterPost(qc, pr.id)}>
          Dismiss
        </Button>
      </span>
    </div>
  );
}
