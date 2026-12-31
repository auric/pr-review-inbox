// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The red checks of a stop with "Skip for this part", and the skipped checks of a part with Undo (skip-check.md section 5).
import { Button } from "@/components/ui/button";
import type { CheckList, CheckRow } from "./model";

export const skipId = (part: number, command: string) => `task-skip-${part}-${command}`;

export function SkipChecks({
  list,
  disabled,
  onAct,
}: {
  list: CheckList;
  disabled: boolean;
  onAct: (row: CheckRow, skip: boolean) => void;
}) {
  return (
    <ul data-skip-checks aria-label={list.red ? "Red checks" : "Skipped checks"} className="m-0 grid list-none gap-1.5 p-0 text-sm">
      {list.rows.map((r) => (
        <li key={r.key} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="m-0 min-w-0 flex-[1_1_16rem] text-ink-2 [overflow-wrap:anywhere]">
            <span className="font-medium text-foreground">{r.name}:</span> {r.lines.join(" ")}
          </p>
          {r.act && (
            <Button
              id={skipId(list.part, r.command)}
              variant="outline"
              size="sm"
              aria-label={r.act === "skip" ? `Skip for this part: ${r.name}` : `Undo the skip of ${r.name}`}
              disabled={disabled}
              onClick={() => onAct(r, r.act === "skip")}
            >
              {r.act === "skip" ? "Skip for this part" : "Undo"}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
