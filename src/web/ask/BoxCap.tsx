// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 2.21: the counter near the cap of a question or talk box, and the note of a paste that the cap
// cut. The box keeps maxLength, so the browser still cuts the text.
import { type ClipboardEvent, useState } from "react";
import { MAX_QUESTION } from "../../shared/review";
import { CUT_NOTE, countText, pasteCut } from "./model";

export function useBoxCap(text: string) {
  const [cut, setCut] = useState(false);
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const t = e.currentTarget;
    setCut(pasteCut(t.value, t.selectionStart, t.selectionEnd, e.clipboardData.getData("text"), MAX_QUESTION));
  };
  return { onPaste, count: countText(text.length, MAX_QUESTION), cut: cut && text.length > 0, clear: () => setCut(false) };
}

// The counter is no live region: a screen reader would read it on each key. The status region stays mounted, so a screen reader reads
// the cut note when it comes.
export function BoxCap({ count, cut }: { count: string | null; cut: boolean }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-xs empty:hidden">
      {count && (
        <span data-box-count className="text-muted-foreground tabular-nums">
          {count}
        </span>
      )}
      <span role="status" data-box-cut className="text-destructive empty:hidden">
        {cut ? CUT_NOTE : ""}
      </span>
    </span>
  );
}
