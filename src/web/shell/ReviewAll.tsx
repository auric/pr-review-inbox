// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The line above the list and the confirm "Review pull requests" (docs/plans/review-v2/review-queue.md sections 5 and 6).
// The click on the confirm is the only start.
import { type KeyboardEvent, useEffect, useId, useReducer, useRef, useState } from "react";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import type { MetaDto, PrRow, RunDto, RunSlotsDto } from "../../shared/dto";
import { plural } from "../../shared/outcome";
import { dialogKeys } from "../fix/CloneDialog";
import { loadLastProfile, reviewHintDismissed, saveLastProfile, useQueueCancel, useQueueReviews, useRunSlots } from "../review/data";
import { briefProfiles } from "../review/model";
import { trackerOf } from "../review/tasks";
import { useSettings } from "./data";
import { failText, prKey } from "./model";
import {
  confirmText,
  firstProfile,
  leftLines,
  MAX_PICKS,
  offerText,
  type Pick,
  type Picks,
  reviewPicks,
  rowMarks,
  usageText,
  waitText,
} from "./review-all";

type Props = { prs: PrRow[]; runs: RunDto[] | undefined; meta: MetaDto };

// The buttons of the line go away with their click.
const toRows = () => document.getElementById("rows")?.focus({ preventScroll: true });

// offer: the views where the line offers the confirm (T1). The waiting and the stopped reviews show in every list.
export function ReviewAll({ offer, ...p }: Props & { offer: boolean }) {
  const slots = useRunSlots().data;
  const cancel = useQueueCancel();
  const [open, setOpen] = useState(false);
  // The element that gets the focus after the confirm. The dialog closes before the line renders its new state, and it moves the focus to
  // the first button inside its target. So the target is the text of the line, which stays when the offer turns into the wait.
  const backTo = useRef("review-all-btn");
  const close = (started?: RunSlotsDto) => {
    backTo.current = !started ? "review-all-btn" : started.queue?.waiting.length ? "review-all" : "rows";
    setOpen(false);
  };
  // A hint that the user dismisses takes its PR out of the count.
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    addEventListener("storage", refresh);
    return () => removeEventListener("storage", refresh);
  }, []);
  const left = leftLines(slots?.queue, p.prs);
  const wait = waitText(slots);
  const canOffer = offer && !!slots && !wait && !left.length && p.meta.profiles.some((x) => !x.explain);
  const text = wait ?? (canOffer ? offerText(reviewPicks(p.prs, slots, reviewHintDismissed)) : null);
  const error = cancel.error && <LineError text={failText(cancel.error, "page")} />;
  const box = "m-3 mb-0 flex w-auto flex-wrap items-center justify-between gap-x-3 gap-y-1.5";
  return (
    // The scroll anchor is always a row, so the rows keep their place when the line comes, changes, or goes.
    <div className="[overflow-anchor:none]">
      {/* A new count or place gives no announcement. */}
      <div role="status" className="sr-only">
        {[...left, wait && "Reviews wait for a free run slot."].filter(Boolean).join(" ")}
      </div>
      {left.length > 0 && (
        <Alert role="note" data-review-left className={box}>
          <div className="grid max-h-40 min-w-0 flex-[1_1_12rem] gap-1 overflow-y-auto [overflow-wrap:anywhere]">
            {left.map((l) => (
              <p key={l} className="m-0">
                {l}
              </p>
            ))}
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate({ left: true }, { onSuccess: toRows })}
          >
            OK
          </Button>
          {!wait && error}
        </Alert>
      )}
      {text && (
        <Alert role="note" data-review-all={wait ? "waits" : "offer"} className={box}>
          <AlertTitle id="review-all" tabIndex={-1} className="min-w-0 flex-[1_1_12rem] rounded-sm">
            {text}
          </AlertTitle>
          {wait ? (
            <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate({}, { onSuccess: toRows })}>
              Cancel all
            </Button>
          ) : (
            <Button id="review-all-btn" size="sm" variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}>
              Review them…
            </Button>
          )}
          {wait && error}
        </Alert>
      )}
      <Dialog open={open} onOpenChange={(on) => !on && close()}>
        <DialogContent
          className="flex flex-col sm:max-w-[620px]"
          onKeyDown={dialogKeys(() => close())}
          finalFocus={() => document.getElementById(backTo.current) ?? document.getElementById("rows") ?? true}
        >
          <Confirm {...p} onClose={close} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

const LineError = ({ text }: { text: string }) => (
  <p role="alert" className="m-0 basis-full text-sm text-destructive">
    {text}
  </p>
);

function Confirm({ prs, runs, meta, onClose }: Props & { onClose: (started?: RunSlotsDto) => void }) {
  const slots = useRunSlots().data;
  const start = useQueueReviews();
  const settings = useSettings().data;
  const { short } = meta.runner;
  // The list stays as it was at the click, so no PR gets a tick that the user did not see. The server checks each PR again.
  const [picks] = useState<Picks>(() => reviewPicks(prs, slots, reviewHintDismissed));
  const all = [...picks.others, ...picks.own];
  const [ticked, setTicked] = useState<ReadonlySet<number>>(() => new Set(all.flatMap((p) => (p.ticked ? [p.pr.id] : []))));
  const [picked, setPicked] = useState(() => firstProfile(meta.profiles, loadLastProfile())?.id);
  const profile = meta.profiles.find((p) => p.id === picked && !p.explain);
  const name = useId();
  const limit = slots?.limit ?? 1;
  const n = ticked.size;
  const full = n >= MAX_PICKS;
  const tick = (ids: number[], on: boolean) =>
    setTicked((old) => {
      const out = new Set(old);
      for (const id of ids) {
        if (!on) out.delete(id);
        else if (out.size < MAX_PICKS) out.add(id);
      }
      return out;
    });
  const submit = () => {
    if (!n || !profile || start.isPending) return;
    const chosen = all.filter((p) => ticked.has(p.pr.id)).map((p) => ({ pr: p.pr.id, rereview: p.rereview }));
    start.mutate(
      { profile: profile.id, prs: chosen },
      {
        onSuccess: (s) => {
          saveLastProfile(profile.id);
          onClose(s);
        },
      },
    );
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.repeat) return;
    e.preventDefault();
    submit();
  };
  const group = (id: string, label: string, list: Pick[]) => {
    const on = list.filter((p) => ticked.has(p.pr.id)).length;
    return (
      list.length > 0 && (
        <section aria-labelledby={`${name}-${id}`}>
          <label className="sticky top-0 z-[1] flex cursor-pointer items-center gap-2.5 border-b bg-pane-2 px-3 py-2 font-semibold">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              checked={on === list.length}
              ref={(el) => {
                if (el) el.indeterminate = on > 0 && on < list.length;
              }}
              // With the limit reached, the group can only lose its ticks.
              onChange={() =>
                tick(
                  list.map((p) => p.pr.id),
                  on < list.length && !(full && on > 0),
                )
              }
            />
            <span id={`${name}-${id}`}>{label}</span>
            <span className="ml-auto text-xs font-medium text-muted-foreground">
              {on} of {list.length}
            </span>
          </label>
          <ul className="m-0 list-none p-0">
            {list.map(({ pr, note }) => {
              const is = ticked.has(pr.id);
              return (
                <li key={pr.id} className="border-b last:border-b-0">
                  <label className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 px-3 py-2 hover:bg-hover">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 shrink-0 accent-primary"
                      checked={is}
                      disabled={!is && full}
                      onChange={(e) => tick([pr.id], e.target.checked)}
                    />
                    <span title={pr.title ?? undefined} className="truncate font-medium">
                      {pr.title ?? "Loading details…"}
                    </span>
                    <span className="col-start-2 flex min-w-0 gap-1.5 text-xs text-muted-foreground">
                      <span translate="no" className="truncate font-mono">
                        {prKey(pr)}
                      </span>
                      <span className="shrink-0">· {note}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      )
    );
  };
  const radios = briefProfiles(meta.profiles, profile);
  const waitsForTask = settings?.profiles.find((p) => p.id === profile?.id)?.waitJira;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter starts from every control of the confirm.
    <div className="flex min-h-0 flex-col gap-4" onKeyDown={onKeyDown}>
      <DialogHeader>
        <DialogTitle>Review pull requests</DialogTitle>
        <DialogDescription>{confirmText(short, meta.forge.name, limit)}</DialogDescription>
      </DialogHeader>
      <div data-picks className="min-h-20 flex-initial overflow-y-auto overscroll-contain rounded-lg border">
        {group("others", "Wait for your review", picks.others)}
        {group("own", "Your pull requests", picks.own)}
      </div>
      {radios.length > 0 ? (
        <FieldSet className="gap-1.5">
          <FieldLegend variant="label" className="mb-0 text-sm font-semibold">
            Profile
          </FieldLegend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {radios.map((p) => (
              <label key={p.id} title={p.note} className="flex min-h-6 cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name={name}
                  value={p.id}
                  checked={p.id === profile?.id}
                  className="m-0 accent-foreground"
                  onChange={() => setPicked(p.id)}
                />
                {p.name}
              </label>
            ))}
          </div>
        </FieldSet>
      ) : (
        <p className="m-0">Profile: {profile?.name}.</p>
      )}
      <div className="grid gap-1 text-ink-2">
        {profile && (
          <p aria-live="polite" data-usage className="m-0">
            {usageText(runs ?? [], profile.id, n, limit)}
          </p>
        )}
        {waitsForTask && (
          <p className="m-0">
            This profile waits for the {trackerOf(meta)?.name ?? "issue"} task. A pull request without its task text gets no review.
          </p>
        )}
        {full && all.length > MAX_PICKS && <p className="m-0">At most {MAX_PICKS} reviews can wait. Start the others later.</p>}
      </div>
      {start.error && <LineError text={failText(start.error, "page")} />}
      <DialogFooter>
        <Button variant="outline" onClick={() => onClose()}>
          Cancel
        </Button>
        <Button
          data-primary
          disabled={!n || !profile || start.isPending}
          focusableWhenDisabled
          aria-keyshortcuts="Control+Enter"
          title="Key: Ctrl+Enter"
          onClick={submit}
        >
          Review {plural(n, "pull request")}
        </Button>
      </DialogFooter>
    </div>
  );
}

// T14 for the rows of the list.
export const useRowMarks = () => rowMarks(useRunSlots().data);
