// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The sub-task list of the Task view (docs/plans/review-v2/spec.md section 6.20.13): one row per sub-task with one sentence, the person
// who acts, and the tracker status. A click on a row moves the focus, so the status and the primary button follow that part. Each row
// has at most one secondary action and the More item "Move in <tracker>…". model.ts subtaskRows decides the words. A stack plan
// (self-approved-plans.md section 5.1) lists its parts with no tracker status, no tracker item, and no parent row.
// ConfirmDialog is the one confirm of a part action that changes the code host, such as "Move <key> to <base>".
import { Ellipsis, LoaderCircle } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { dialogKeys } from "../fix/CloneDialog";
import type { Action, SubRow } from "./model";

export function SubtaskList(props: {
  rows: SubRow[];
  focused: number | null;
  // The primary action of the shown part. The focused row leaves out the same action, so it shows once.
  primary: Action["kind"] | null;
  // null: a stack plan, whose parts are no sub-tasks.
  tracker: string | null;
  busy: boolean;
  // The parent row: its key, its status, and the hint when every part merged.
  parent: { key: string; status: string | null; hint: string | null };
  onFocus: (part: number) => void;
  onAction: (row: SubRow, a: Action) => void;
  onMove: (issue: { key: string; status: string | null }) => void;
}) {
  const { tracker } = props;
  return (
    <section aria-labelledby="subtask-list" className="grid gap-2">
      <h3 id="subtask-list" className="m-0 text-sm font-semibold">
        {tracker === null ? "Parts" : "Sub-tasks"}
      </h3>
      <ul className="m-0 grid list-none gap-2 p-0">
        {props.rows.map((r) => {
          const focused = r.part !== null && r.part.id === props.focused;
          const move = { key: r.part?.keys[0] ?? r.key, status: r.status };
          return (
            <li
              key={r.id}
              data-subtask={r.key}
              className={cn("grid gap-1 rounded-md border bg-card px-3 py-2.5", focused && "border-foreground/60 bg-sel")}
            >
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                {r.part ? (
                  <button
                    type="button"
                    data-task-item
                    aria-pressed={focused}
                    aria-label={`${r.label}: ${r.summary}. ${focused ? "Shown above." : `Show this ${tracker === null ? "part" : "sub-task"} above.`}`}
                    className="cursor-pointer rounded-[4px] text-left text-sm font-semibold underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => r.part && props.onFocus(r.part.id)}
                  >
                    <span translate="no" className="font-mono">
                      {r.key}
                    </span>
                    {r.label.slice(r.key.length)} <span className="[overflow-wrap:anywhere]">{r.summary}</span>
                  </button>
                ) : (
                  <span className="text-sm font-semibold">
                    <span translate="no" className="font-mono">
                      {r.key}
                    </span>
                    {r.label.slice(r.key.length)} <span className="[overflow-wrap:anywhere]">{r.summary}</span>
                  </span>
                )}
                {focused && <Badge variant="soft">Shown above</Badge>}
              </div>
              <p className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
                <span className="[overflow-wrap:anywhere]">{r.text}</span>
                <span className="text-ink-2">Who acts: {r.actor}</span>
                {tracker !== null && (
                  <span className="text-ink-2">
                    {tracker}: {r.status ?? "not known"}
                  </span>
                )}
              </p>
              {r.hint && <p className="m-0 text-xs text-ink-2">{r.hint}</p>}
              <div className="flex flex-wrap items-center gap-2">
                {[r.action, r.settle].map(
                  (a) =>
                    a &&
                    !(focused && a.kind === props.primary) && (
                      <Button
                        key={a.kind}
                        variant="outline"
                        size="sm"
                        disabled={props.busy}
                        aria-label={`${a.label}: ${r.key}`}
                        onClick={() => props.onAction(r, a)}
                      >
                        {a.label}
                      </Button>
                    ),
                )}
                {tracker !== null && <RowMore label={`More for ${r.key}`} item={`Move in ${tracker}…`} onMove={() => props.onMove(move)} />}
              </div>
            </li>
          );
        })}
        {tracker !== null && (
          <li data-subtask={props.parent.key} className="grid gap-1 rounded-md border border-dashed bg-card px-3 py-2.5">
            <p className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
              <span className="font-semibold">
                Parent{" "}
                <span translate="no" className="font-mono">
                  {props.parent.key}
                </span>
              </span>
              <span className="text-ink-2">
                {tracker}: {props.parent.status ?? "not known"}
              </span>
            </p>
            {props.parent.hint && <p className="m-0 text-sm">{props.parent.hint}</p>}
            <div>
              <RowMore
                label={`More for ${props.parent.key}`}
                item={`Move in ${tracker}…`}
                onMove={() => props.onMove({ key: props.parent.key, status: props.parent.status })}
              />
            </div>
          </li>
        )}
      </ul>
    </section>
  );
}

function RowMore(props: { label: string; item: string; onMove: () => void }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label={props.label} />}>
        More
        <Ellipsis aria-hidden data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={props.onMove}>{props.item}</DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// One confirm before a part action that changes the code host. confirm: the label of its primary button.
// list: the replies that a post sends. at: the PR and the thread. text: the text as it posts. note: what else the post does.
// listName: the name of another list, such as the commits that a pointer move leaves out.
export type ConfirmReply = { at: string; text: string; note: string | null };
// note: a line that the page reads after the dialog opens.
// wait: the dialog stays open while its request runs, and it shows this line. run then closes the dialog.
export type Confirm = {
  title: string;
  text: string;
  confirm: string;
  run: () => void;
  list?: ConfirmReply[];
  listName?: string;
  note?: ReactNode;
  wait?: string;
};

export function ConfirmDialog(props: {
  confirm: Confirm | null;
  busy: boolean;
  onClose: () => void;
  finalFocus?: () => HTMLElement | true;
}) {
  const c = props.confirm;
  // busy changes after the click event, so a fast second click still finds the button on.
  const sent = useRef<Confirm | null>(null);
  const waits = props.busy && c?.wait !== undefined;
  // The request goes on after a close, so the dialog stays until its answer.
  const close = () => !waits && props.onClose();
  return (
    <Dialog open={c !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-[460px]" showCloseButton={!waits} onKeyDown={dialogKeys(close)} finalFocus={props.finalFocus}>
        <DialogHeader>
          <DialogTitle>{c?.title}</DialogTitle>
          <DialogDescription className="whitespace-pre-line">{c?.text}</DialogDescription>
        </DialogHeader>
        {c?.note}
        {c?.list && c.list.length > 0 && (
          <ul aria-label={c.listName ?? "Replies"} className="m-0 grid max-h-[50vh] list-none gap-1.5 overflow-auto p-0 text-sm">
            {c.list.map((x, i) => (
              // Two threads can have the same place and text.
              // biome-ignore lint/suspicious/noArrayIndexKey: a static list of one dialog
              <li key={i} className="grid gap-0.5 rounded-md border bg-card px-2 py-1 [overflow-wrap:anywhere]">
                <span translate="no" className="text-xs font-semibold text-ink-2">
                  {x.at}
                </span>
                {x.text && <span className="whitespace-pre-wrap">{x.text}</span>}
                {x.note && <span className="text-xs text-muted-foreground">{x.note}</span>}
              </li>
            ))}
          </ul>
        )}
        {c?.wait && (
          <p role="status" className={cn("m-0 text-sm text-ink-2", !waits && "sr-only")}>
            {waits && c.wait}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={waits} onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={props.busy}
            focusableWhenDisabled
            className="aria-disabled:cursor-default aria-disabled:opacity-50"
            onClick={() => {
              if (!c || sent.current === c) return;
              sent.current = c;
              c.run();
              if (!c.wait) props.onClose();
            }}
          >
            {waits && <LoaderCircle aria-hidden data-icon="inline-start" className="motion-safe:animate-spin" />}
            {c?.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
