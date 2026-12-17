// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { TaskPointDto } from "../../shared/dto";
import { fixPointsLabel } from "./model";

// The points of the own review that the loop does not fix. One click fixes all ticked points in one run. points: absent when all
// points are ticked, so the run also takes the points of the same review that the list does not show yet.
export function OwnPoints(props: {
  points: TaskPointDto[];
  runner: string;
  busy: boolean;
  working: boolean;
  onFix: (points?: number[]) => void;
}) {
  const { points, runner } = props;
  // The points that the user left out. A new point starts ticked.
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const picked = points.filter((p) => !left.has(p.id));
  const many = points.length > 1;
  const why = props.working
    ? `${runner} works on the task. Fix waits for the end of the run.`
    : picked.length === 0
      ? "Tick a point to fix."
      : null;
  const tick = (id: number, on: boolean) =>
    setLeft((x) => {
      const next = new Set(x);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <div className="grid gap-2">
      <p className="m-0 text-sm">
        {runner}'s own review left {many ? `${points.length} points` : "1 point"}:
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          variant="outline"
          size="sm"
          disabled={props.busy || why !== null}
          aria-describedby={why ? "own-points-why" : undefined}
          onClick={() => props.onFix(picked.length < points.length ? picked.map((p) => p.id) : undefined)}
        >
          {fixPointsLabel(points.length, picked.length)}
        </Button>
        {why && (
          <span id="own-points-why" className="text-xs text-ink-2">
            {why}
          </span>
        )}
      </div>
      <ul aria-label="Points of the own review" className="m-0 grid list-none gap-1.5 p-0 text-sm">
        {points.map((p) => {
          const place = `${p.path}${p.line === null ? "" : `:${p.line}`}`;
          const body = (
            <span className="grid min-w-0 gap-0.5">
              <span className="text-xs text-ink-2">
                <span className="font-medium capitalize">{p.severity}</span>{" "}
                <code translate="no" className="font-mono">
                  {place}
                </code>
              </span>
              <span className="line-clamp-3 whitespace-pre-wrap">{p.text}</span>
            </span>
          );
          return (
            <li key={p.id}>
              {many ? (
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="m-0 mt-[3px] accent-foreground"
                    checked={!left.has(p.id)}
                    disabled={props.working}
                    aria-label={`Fix ${p.severity} point at ${place}`}
                    onChange={(e) => tick(p.id, e.target.checked)}
                  />
                  {body}
                </label>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
