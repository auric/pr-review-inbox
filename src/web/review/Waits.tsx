// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The starts of a PR that wait, and the ones that did not start (docs/plans/review-v2/wait-for-slot.md section 7).
import { ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useSettled } from "../pr/Thread";
import { failText } from "../shell/model";
import { useQueueCancel, useRunSlots } from "./data";
import { type WaitLine, waitLines } from "./wait-model";

export const useWaitLines = (pr: number, runner: string) => waitLines(useRunSlots().data, pr, runner);

// Cancel ends the wait, and OK removes a line that did not start. about: the ID of the text of the line.
export function EndWait({ line, about, onDone }: { line: WaitLine; about: string; onDone?: () => void }) {
  const cancel = useQueueCancel();
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      data-wait-end={line.state}
      disabled={cancel.isPending}
      focusableWhenDisabled
      aria-describedby={about}
      onClick={() =>
        cancel.mutate(
          { id: line.id },
          { onSuccess: onDone, onError: (e) => toast.add({ title: "Cancel failed", description: failText(e) }) },
        )
      }
    >
      {line.state === "waits" ? "Cancel" : "OK"}
    </Button>
  );
}

// The spoken words of the lines. The region stays in the page, and it reads only a line that is new or that changed.
export const WaitStatus = ({ lines }: { lines: WaitLine[] }) => (
  <div role="status" aria-atomic={false} className="sr-only">
    {lines.map((l) => (
      <p key={l.id}>{l.spoken}</p>
    ))}
  </div>
);

const LEAVE_MS = 200;
// The lines, with each line that left still in its place until its height is closed.
function useLeaving(lines: WaitLine[]): { line: WaitLine; gone: boolean }[] {
  const [was, setWas] = useState({ lines, gone: [] as { line: WaitLine; at: number }[] });
  const ids = (l: WaitLine[]) => l.map((x) => x.id).join();
  let { gone } = was;
  if (ids(was.lines) !== ids(lines)) {
    const has = (id: number) => lines.some((l) => l.id === id);
    gone = [...gone.filter((g) => !has(g.line.id)), ...was.lines.flatMap((line, at) => (has(line.id) ? [] : [{ line, at }]))];
    setWas({ lines, gone });
  }
  useEffect(() => {
    if (!gone.length) return;
    const t = setTimeout(() => setWas((w) => ({ ...w, gone: [] })), LEAVE_MS);
    return () => clearTimeout(t);
  }, [gone]);
  const out = lines.map((line) => ({ line, gone: false }));
  for (const g of gone) out.splice(g.at, 0, { line: g.line, gone: true });
  return out;
}

// The note above the first section of a PR: one line and one button for each start. onDone: the user ended the wait of a line, or a line
// left with the focus on its button (null). rest: other lines stay, so the note keeps the focus.
// without: what the click left out of the start with this ID.
export function WaitNote(props: {
  lines: WaitLine[];
  without?: { id: number; text: string } | null;
  onDone: (line: WaitLine | null, rest: boolean) => void;
}) {
  const { lines, without, onDone } = props;
  const steady = useSettled(useRunSlots().isSuccess);
  const rows = useLeaving(lines);
  const box = useRef<HTMLDivElement>(null);
  const held = useRef<number | null>(null);
  const done = (line: WaitLine | null) => {
    held.current = null;
    const rest = lines.some((l) => l.id !== line?.id);
    if (rest) box.current?.focus({ preventScroll: true });
    onDone(line, rest);
  };
  // A run start takes its line away. The focus of its button must not get lost.
  useLayoutEffect(() => {
    if (held.current !== null && !lines.some((l) => l.id === held.current)) done(null);
  });
  return (
    <>
      <WaitStatus lines={lines} />
      {/* The scroll anchor is never a line, so a scrolled page keeps its place when a line comes or goes. */}
      <div data-mounting={!steady || undefined} className="[overflow-anchor:none]">
        {rows.length > 0 && (
          <div className="rl-line" data-gone={!lines.length || undefined}>
            <div>
              <Alert ref={box} role="note" id="review-note" tabIndex={-1} aria-label="Starts that wait" className="mt-4 max-w-[760px] py-1">
                <ul className="m-0 grid list-none p-0">
                  {rows.map(({ line, gone }) => (
                    <li
                      key={line.id}
                      className="rl-line"
                      data-wait={line.state}
                      data-kind={line.kind}
                      data-gone={gone || undefined}
                      inert={gone}
                      onFocus={() => {
                        held.current = line.id;
                      }}
                      onBlur={() => {
                        held.current = null;
                      }}
                    >
                      <div>
                        <div className="flex items-start gap-x-3 py-1.5">
                          <div className="grid min-w-0 flex-1 gap-1 pt-0.5 [overflow-wrap:anywhere]">
                            <p id={`wait-${line.id}`} className="m-0 text-sm font-medium">
                              {line.text}
                            </p>
                            {without?.id === line.id && <p className="m-0 text-sm text-ink-2">{without.text}</p>}
                            {line.said && (
                              <details className="text-sm text-ink-2">
                                <summary className="flex w-fit cursor-pointer items-center gap-1 rounded">
                                  <ChevronRight aria-hidden className="rl-chev size-[15px]" />
                                  Your text
                                </summary>
                                <p className="m-0 mt-1 whitespace-pre-wrap">{line.said}</p>
                              </details>
                            )}
                          </div>
                          <EndWait line={line} about={`wait-${line.id}`} onDone={() => done(line)} />
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </Alert>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
