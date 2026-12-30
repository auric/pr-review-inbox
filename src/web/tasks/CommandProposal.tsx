// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The row of a task that waits on blocked kind command (docs/plans/review-v2/fix-setup-checks.md section 7): each command change of
// the repair run, with the old and the new argument list, the time limits, the variables of an env form, the reason of the runner, and
// Approve or Discard with no default. The main button "Continue" of the card submits this form. It stays off until each change has a choice.
import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import type { TaskCommandAskDto } from "../../shared/dto";
import { envForm, limitText } from "../../shared/task";
import { foundText, removalText } from "./commands";
import { type ArgvItem, argvDiff } from "./model";

export const COMMAND_FORM = "task-commands";
export const COMMAND_HOLD = "Pick Approve or Discard for each change first.";
type Choice = "approve" | "discard";
const CHOICES: { choice: Choice; label: string }[] = [
  { choice: "approve", label: "Approve" },
  { choice: "discard", label: "Discard" },
];

// One argument list in monospace, one item per box. A changed item is struck through on the old line and marked on the new line.
export function ArgvLine({ items, side }: { items: readonly ArgvItem[]; side: "old" | "new" }) {
  return (
    <span translate="no" className="flex flex-wrap gap-1 font-mono text-xs">
      {items.map((x, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the items keep their order, and two items can have the same text.
        <ArgvToken key={i} item={x} side={side} />
      ))}
    </span>
  );
}

function ArgvToken({ item, side }: { item: ArgvItem; side: "old" | "new" }) {
  const box = "rounded-[4px] px-1 py-px [overflow-wrap:anywhere]";
  if (!item.change) return <span className={`${box} bg-pane`}>{item.text}</span>;
  return side === "old" ? (
    <del data-argv="removed" className={`${box} bg-destructive/10 text-destructive`}>
      <span className="sr-only">removed: </span>
      {item.text}
    </del>
  ) : (
    <ins data-argv="added" className={`${box} bg-warn/15 font-semibold no-underline`}>
      <span className="sr-only">added: </span>
      {item.text}
    </ins>
  );
}

export function CommandProposalForm(props: {
  ask: TaskCommandAskDto;
  runner: string;
  // project/repo of the commands.
  repo: string;
  // defaults: task-commands.md R8, "Also save it for new tasks of <repo>".
  onSend: (decisions: { n: number; choice: Choice }[], defaults: boolean) => void;
  onHold: (reason: string | null) => void;
  // find-commands.md section 2.7: the dialog "Commands of this task" has its own form ID and submit button.
  formId?: string;
  submitLabel?: string;
}) {
  const { ask, runner, repo, onHold } = props;
  const formId = props.formId ?? COMMAND_FORM;
  const [picks, setPicks] = useState<Record<number, Choice>>({});
  const [defaults, setDefaults] = useState(false);
  const hold = ask.proposals.every((_, i) => picks[i] !== undefined) ? null : COMMAND_HOLD;
  useEffect(() => onHold(hold), [hold, onHold]);
  useEffect(() => () => onHold(null), [onHold]);
  return (
    <form
      id={formId}
      aria-labelledby={`${formId}-title`}
      // In the Task view, the card has the border, and its status says the title.
      className={cn("grid gap-3", props.formId && "rounded-md border bg-card px-4 py-3")}
      onSubmit={(e) => {
        e.preventDefault();
        if (hold === null)
          props.onSend(
            ask.proposals.map((_, i) => ({ n: i, choice: picks[i] as Choice })),
            defaults,
          );
      }}
    >
      <div className="grid gap-0.5">
        <p id={`${formId}-title`} className={props.formId ? "m-0 text-sm font-semibold" : "sr-only"}>
          {foundText(runner, ask.proposals.length)}
        </p>
        <p className="m-0 text-sm text-ink-2">
          The app runs a changed command only after you approve it. Approve or discard each change, then click{" "}
          {props.submitLabel ?? "Continue"}.
        </p>
      </div>
      {ask.proposals.map((p, i) => {
        const id = `${props.formId ?? "task-command"}-${i}`;
        const diff = argvDiff(p.old?.argv ?? [], p.argv);
        const sets = p.remove ? [] : (envForm(p.argv)?.sets ?? []);
        const choice = picks[i];
        return (
          <fieldset
            // biome-ignore lint/suspicious/noArrayIndexKey: n of a decision is the index of the change.
            key={i}
            data-command-proposal={i}
            aria-describedby={p.remove ? undefined : `${id}-info`}
            className="m-0 min-w-0 border-0 border-t p-0 pt-3"
          >
            {/* A floated legend sits inside the box, not on its border. */}
            <legend className="float-left mb-1.5 w-full p-0 text-sm">
              {p.remove ? (
                <span className="font-semibold [overflow-wrap:anywhere]">{removalText(p)}</span>
              ) : (
                <>
                  <span className="font-semibold [overflow-wrap:anywhere]">{p.name}</span>{" "}
                  <span className="text-ink-2">({p.old ? p.kind : `new ${p.kind} command`})</span>
                </>
              )}
            </legend>
            <div className="clear-both grid gap-1.5">
              {!p.remove && (
                <dl id={`${id}-info`} className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-sm">
                  {p.old && (
                    <>
                      <dt className="text-ink-2">Old</dt>
                      <dd className="m-0">
                        <ArgvLine items={diff.old} side="old" />
                      </dd>
                    </>
                  )}
                  <dt className="text-ink-2">New</dt>
                  <dd className="m-0">
                    <ArgvLine items={diff.next} side="new" />
                  </dd>
                  <dt className="text-ink-2">Time limit</dt>
                  <dd className="m-0">
                    {p.old && p.old.timeoutSec !== p.timeoutSec
                      ? `${limitText(p.old.timeoutSec)}, new ${limitText(p.timeoutSec)}`
                      : limitText(p.timeoutSec)}
                  </dd>
                </dl>
              )}
              {sets.map((s) => (
                <p key={s} className="m-0 text-sm [overflow-wrap:anywhere]">
                  Sets{" "}
                  <code translate="no" className="font-mono text-xs font-semibold">
                    {s}
                  </code>{" "}
                  for this command.
                </p>
              ))}
              {p.why && (
                <p className="m-0 text-sm [overflow-wrap:anywhere]">
                  {runner} says: {p.why}
                </p>
              )}
              <p className="m-0 text-xs text-ink-2">
                {p.remove
                  ? "This removes the command from this task only."
                  : p.old
                    ? "This changes the command for this task only."
                    : "This adds the command to this task only."}
              </p>
              {p.stale && (
                <p className="m-0 flex items-start gap-[5px] text-xs font-medium text-warn">
                  <TriangleAlert aria-hidden className="mt-px size-[13px] shrink-0" />
                  The command changed since {runner} proposed it. Discard this change.
                </p>
              )}
              <div role="radiogroup" aria-label={`Your choice for ${p.name}`} className="flex flex-wrap gap-x-4 gap-y-1">
                {CHOICES.map((c) => (
                  <label key={c.choice} className="flex min-h-6 cursor-pointer items-center gap-2 text-sm">
                    <input
                      id={`${id}-${c.choice}`}
                      type="radio"
                      name={id}
                      checked={choice === c.choice}
                      disabled={c.choice === "approve" && p.stale}
                      className="m-0 size-4 accent-foreground"
                      onChange={() => setPicks((x) => ({ ...x, [i]: c.choice }))}
                    />
                    {c.label}
                  </label>
                ))}
              </div>
            </div>
          </fieldset>
        );
      })}
      <label className="flex min-h-6 cursor-pointer items-center gap-2 border-t pt-3 text-sm">
        <input
          type="checkbox"
          checked={defaults}
          className="m-0 size-4 accent-foreground"
          onChange={(e) => setDefaults(e.currentTarget.checked)}
        />
        Also save it for new tasks of {repo}
      </label>
      {hold && (
        <p id={props.formId ? `${props.formId}-hold` : "command-hold"} className="m-0 text-xs text-ink-2">
          {hold}
        </p>
      )}
    </form>
  );
}
