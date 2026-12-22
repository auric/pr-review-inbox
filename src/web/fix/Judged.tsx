// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The verdict word and the proof line of a judged comment. The Verdicts screen, the session answer, and the Task view share them.
import { CircleCheck, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { type ProofState, VERDICT, type Verdict } from "../../shared/outcome";

export function JudgedBadge({ v }: { v: Verdict }) {
  return (
    <Badge variant="outline" data-verdict={v}>
      {VERDICT[v]}
    </Badge>
  );
}

// The checked quote proves that the text exists at the head, not the argument (judge-comments.md section 11), so the line names only the place.
export function ProofLine({ r }: { r: { proof: ProofState; at: string | null } }) {
  if (r.proof === null) return null;
  return r.proof === "found" ? (
    <span className="inline-flex items-center gap-1">
      <CircleCheck aria-hidden className="size-[13px] shrink-0" />
      Quote found at{" "}
      <code translate="no" className="font-mono [overflow-wrap:anywhere]">
        {r.at}
      </code>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 font-semibold text-warn">
      <TriangleAlert aria-hidden className="size-[13px] shrink-0" />
      Proof not found
    </span>
  );
}
