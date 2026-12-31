// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The run pool for the start controls of one PR (docs/plans/review-v2/parallel-runs.md section 3.6). The server still decides.
import { useQueryClient } from "@tanstack/react-query";
import type { PrRow, RunConflict, RunKind } from "../../shared/dto";
import { refusedText, slotNote } from "../ask/model";
import { prKey } from "../shell/model";
import { usePrRuns, useRunSlots } from "./data";
import { slotBusy } from "./model";
import { othersWaiting, startOff, startsText } from "./wait-model";

// own: a run whose state the caller shows itself. It gives no note. kind: the kind of the start (slotBusy). judge: Judge comments.
// note: W1 or W2 while the start cannot begin now, else null. blocked: the same note while the server refuses the start, so its button is
// off. waits: what the start waits for, while its button stays on (docs/plans/review-v2/wait-for-slot.md section 7).
// refused: the text of a 409. where: a run place in words.
export function useSlots(pr: number, runner: string, o: { own?: (run: number) => boolean; kind?: RunKind; judge?: boolean } = {}) {
  const { own, kind = "review", judge } = o;
  const qc = useQueryClient();
  const slots = useRunSlots().data;
  const busy = slotBusy(slots, usePrRuns(pr).data, pr, kind);
  const where = (id: number | null, task?: string) => {
    if (id === null) return task ?? "a task";
    if (id === pr) return "this pull request";
    const other = qc.getQueryData<PrRow[]>(["prs"])?.find((p) => p.id === id);
    return other ? prKey(other) : "another pull request";
  };
  const shown = busy && !(busy.kind === "pr" && own?.(busy.run.run)) ? busy : null;
  const note = shown && slotNote(runner, shown, where);
  const off = !!shown && startOff(shown, kind);
  return {
    note,
    blocked: off ? note : null,
    waits: shown && !off ? startsText(runner, shown, { kind, judge, others: othersWaiting(slots, pr, kind), where }) : null,
    where,
    refused: (c: RunConflict) => refusedText(runner, c, where),
  };
}
