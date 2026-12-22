// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The sort of the comments of one PR in the Task view (docs/plans/review-v2/task-comments.md section 3.3): the running reply run with its
// time, Log, and Stop, or the error of a failed one with Log. Also a running talk about a verdict whose row does not show (verdict-talk.md
// section 4.1). The state comes from the server, so it stays after a reload.
import { CircleStop, ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PartCommentsDto } from "../../shared/dto";
import { plural } from "../../shared/outcome";
import { useCancelRun } from "../review/data";
import { Elapsed } from "../review/RunLine";
import { commentPr } from "./model";

const row = "flex flex-wrap items-center gap-x-2 gap-y-1 text-sm";

function LogButton(props: { label: string | undefined; onClick: () => void }) {
  return (
    <Button variant="outline" size="xs" aria-label={props.label} onClick={props.onClick}>
      <ScrollText aria-hidden data-icon="inline-start" />
      Log
    </Button>
  );
}

// A running run in one line. label: the names of its buttons.
function Running(props: {
  run: number;
  text: string;
  startedAt: number;
  label: (name: string) => string | undefined;
  onLog: (run: number) => void;
  onStop: () => void;
}) {
  const { run, label } = props;
  const cancel = useCancelRun();
  // The end of the run removes the line, so a sent Stop stays off until then.
  const stopping = cancel.variables === run && !cancel.isError && !cancel.isIdle;
  return (
    <>
      <p role="status" className="m-0 min-w-0 [overflow-wrap:anywhere]">
        {props.text}
      </p>
      <span aria-hidden>·</span>
      <span className="tabular-nums">
        <Elapsed from={props.startedAt} />
      </span>
      <LogButton label={label("Log")} onClick={() => props.onLog(run)} />
      <Button
        variant="outline"
        size="xs"
        aria-label={label("Stop")}
        disabled={stopping}
        onClick={() => {
          cancel.mutate(run);
          props.onStop();
        }}
      >
        <CircleStop aria-hidden data-icon="inline-start" />
        Stop
      </Button>
      {cancel.isError && (
        <p role="alert" className="m-0 text-destructive">
          {cancel.error.message}
        </p>
      )}
    </>
  );
}

export function TalkLine(props: {
  talk: PartCommentsDto["talks"][number];
  runner: string;
  onLog: (run: number) => void;
  onStop: () => void;
}) {
  const { run, thread, place, startedAt } = props.talk;
  return (
    <div data-talk-line={thread} className={`${row} text-ink-2`}>
      <Running
        run={run}
        text={`${props.runner} answers your message about the comment at ${place}`}
        startedAt={startedAt}
        label={(name) => `${name}, talk about ${place}`}
        onLog={props.onLog}
        onStop={props.onStop}
      />
    </div>
  );
}

// named: the part has several PRs, so the text and the buttons name this one. onStop: the button leaves, so the focus has to move.
export function SortLine(props: { of: PartCommentsDto; named: boolean; runner: string; onLog: (run: number) => void; onStop: () => void }) {
  const { sort } = props.of;
  if (!sort) return null;
  const pr = commentPr(props.of);
  const label = (name: string) => (props.named ? `${name}, sort of ${pr}` : undefined);
  if (sort.state === "failed")
    return (
      <div data-sort={props.of.pr} className={`${row} text-destructive`}>
        <p role="alert" className="m-0 min-w-0 [overflow-wrap:anywhere]">
          The sort of the comments{props.named ? ` of ${pr}` : ""} stopped{sort.error ? `: ${sort.error}` : "."}
        </p>
        <LogButton label={label("Log")} onClick={() => props.onLog(sort.run)} />
      </div>
    );
  return (
    <div data-sort={props.of.pr} className={`${row} text-ink-2`}>
      <Running
        run={sort.run}
        text={`${props.runner} sorts ${plural(sort.threads, "comment")}${props.named ? ` of ${pr}` : ""}`}
        startedAt={sort.startedAt}
        label={label}
        onLog={props.onLog}
        onStop={props.onStop}
      />
    </div>
  );
}
