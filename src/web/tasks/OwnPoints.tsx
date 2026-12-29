// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { TaskPartDto, TaskPointDto } from "../../shared/dto";
import { ClampText } from "../components/ClampText";
import { CopyButton } from "../lib/CopyButton";
import { fixPointsLabel } from "./model";

const placeOf = (p: TaskPointDto) => `${p.path}${p.line === null ? "" : `:${p.line}`}`;

// What the own review leaves open, under the sentence of grantHold (spec.md AC-PRG41 and AC-PRG44). onPoints: go to the list of OwnPoints.
export function GrantPoints({ part, onPoints }: { part: TaskPartDto; onPoints: () => void }) {
  // A point without a title has its body here, which OwnPoints shows too. Its place then points at it.
  const problems = (part.grantProblems ?? []).map((text) => {
    const same = part.points.find((p) => p.text === text);
    return { kind: "Problem", text: same ? `The point at ${placeOf(same)}.` : text };
  });
  const list = [...problems, ...(part.grantQuestions ?? []).map((text) => ({ kind: "Question", text }))];
  if (!list.length) return null;
  return (
    <div data-grant-points className="mt-1 grid justify-items-start gap-1.5">
      <ul aria-label="What the own review left open" className="m-0 grid list-none gap-1.5 p-0 text-sm">
        {list.map((x, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two points can have the same text
          <li key={i} className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] items-baseline gap-x-2">
            <span className="text-xs font-medium text-ink-2">{x.kind}</span>
            <ClampText text={x.text} name={`${x.kind.toLowerCase()} ${i + 1}`} />
          </li>
        ))}
      </ul>
      {problems.length > 0 && part.points.length > 0 && (
        <Button variant="link" size="xs" className="h-auto min-h-6 px-0" onClick={onPoints}>
          Show the points of the own review
        </Button>
      )}
    </div>
  );
}

// Where the new files of grantHold are (spec.md AC-PRG33).
export const GrantFolder = ({ path }: { path: string }) => (
  <p data-grant-folder className="m-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
    Folder of the app: <code translate="no">{path}</code>
    <CopyButton text={path} label="Copy the folder path" title="Copy the folder path" className="ml-1 align-middle" />
  </p>
);

// The points that nobody settled, beside an open PR (spec.md AC-PRG295). tell: the box that sends a text to the runner shows.
export function LeftPoints({ points, runner, tell }: { points: TaskPointDto[]; runner: string; tell: boolean }) {
  if (!points.length) return null;
  return (
    <details data-left-points>
      <summary className="inline-flex min-h-6 max-w-full flex-wrap items-center gap-x-1 rounded text-xs font-medium text-ink-2 hover:text-foreground">
        <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0" />
        {points.length > 1 ? `${points.length} points` : "1 point"} of {runner}'s own review
      </summary>
      <div className="mt-1.5 grid gap-2 pl-[19px]">
        <p className="m-0 text-xs text-ink-2">
          {points.length > 1 ? "These points are" : "This point is"} not fixed.
          {tell && ` To fix ${points.length > 1 ? "one" : "it"}, tell ${runner}.`}
        </p>
        <ul aria-label="Points of the own review" className="m-0 grid list-none gap-1.5 p-0 text-sm">
          {points.map((p, i) => (
            <li key={p.id} className="grid min-w-0 gap-0.5">
              <PointHead point={p} />
              <ClampText text={p.text} name={`point ${i + 1}`} />
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

const PointHead = ({ point }: { point: TaskPointDto }) => (
  <span className="text-xs text-ink-2 [overflow-wrap:anywhere]">
    <span className="font-medium capitalize">{point.severity}</span>{" "}
    <code translate="no" className="font-mono">
      {placeOf(point)}
    </code>
  </span>
);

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
    <div id="own-points" tabIndex={-1} className="grid gap-2 outline-offset-2">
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
          const place = placeOf(p);
          const body = (
            <span className="grid min-w-0 gap-0.5">
              <PointHead point={p} />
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
