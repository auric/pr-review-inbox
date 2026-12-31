// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The open-PR confirm (docs/plans/review-v2/spec.md section 6.12): one outward dialog with the branch, the target, the title and the
// description, the reviewers as editable chips, and the file and line counts. Nothing goes out before
// "Push and open PR". Only the PR grant opens a first PR without this dialog (section 6.38). The open of the dialog starts the run that
// writes the PR text from the change (PrTextFields).
// OpenPrsDialog is the same confirm for a part that changes several repositories (spec.md section 6.16.8): one row per repository, the
// submodules first, each with its reviewers and its state. It stays open while the server pushes and opens the PRs, and each failed row
// gets its own "Try again", unless the user must act first (pushNeedsYou).
import { CircleAlert, CircleCheck, CircleDashed, LoaderCircle, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { TaskDto, TaskPartDto, TaskPrDto } from "../../shared/dto";
import { MAX_TASK_REVIEWERS } from "../../shared/dto";
import { plural } from "../../shared/outcome";
import { MAX_PR_DESCRIPTION, MAX_PR_TITLE } from "../../shared/review";
import { pushNeedsYou } from "../../shared/task";
import { takesPr } from "../../shared/task-status";
import { dialogKeys } from "../fix/CloneDialog";
import { CopyButton } from "../lib/CopyButton";
import { failText } from "../shell/model";
import { type PrOwnText, usePrText, useStartPrText, useTaskDiff, useUncommitted } from "./data";
import { loadPrText, markPrTextSent, type PrTextDraft, prSlot, savePrText } from "./drafts";
import {
  alsoPushed,
  alsoText,
  closed,
  listText,
  NO_REVIEW,
  noPrText,
  noReviewText,
  partRows,
  partSkips,
  prName,
  prRowLook,
  prTarget,
  prTitle,
  type RowLook,
  rowSize,
  uncommittedText,
} from "./model";

// spec.md section 6.12, the PR text: the open of the dialog starts the run once per head. Until its text comes, the fields hold the
// template text. A field that the user changed keeps the change. text: what "Push and open" sends. undefined: the template, as for the
// spec part, whose PR keeps its text (spec-pr-path.md section 4.7). row: the PR row of a part with several repositories, which has its
// own run and head (pr-texts-per-repo.md section 2.1).
function usePrDraft(t: TaskDto, part: TaskPartDto, open: boolean, row?: TaskPrDto) {
  const own = part.kind !== "spec";
  const head = row ? row.head : part.head;
  // The server starts the run only for a row that waits for its PR (pr-text.ts startPrText).
  const waits = own && (row ? takesPr(part, row) : part.state === "self_reviewed") && (row ?? part).remotePr === null;
  const q = usePrText(t.id, part.id, head, open && own, row?.taskRepo);
  const start = useStartPrText(t.id, part.id, row?.taskRepo);
  const { mutate } = start;
  useEffect(() => {
    if (open && waits && head) mutate(false);
  }, [open, waits, head, mutate]);
  // The browser keeps the edits. After a new commit they stay in the fields, and the dialog says so (older text of the user).
  const slot = prSlot(part.id, row?.taskRepo);
  const [edits, setEdits] = useState<Partial<PrTextDraft>>(() => loadPrText(t.id, slot) ?? {});
  const drop = () => {
    savePrText(t.id, slot, null);
    setEdits({});
  };
  const write = (change: Pick<PrTextDraft, "title" | "description">) => {
    const next = { ...edits, head: edits.head === undefined ? head : edits.head, sent: false, ...change };
    savePrText(t.id, slot, next);
    setEdits(next);
  };
  const d = q.data?.head === head ? q.data : undefined;
  const proposal = d?.proposal ?? null;
  // The last text of the runner at this head. It stays in the fields while "Write the text again" runs or after that run fails.
  const [last, setLast] = useState<{ head: string; done: Extract<typeof proposal, { state: "done" }> } | null>(null);
  if (d && proposal?.state === "done" && (last?.head !== d.head || last.done.run !== proposal.run))
    setLast({ head: d.head, done: proposal });
  const done = proposal?.state === "done" ? proposal : d && last?.head === d.head ? last.done : null;
  const title = edits.title ?? done?.title ?? d?.title ?? "";
  const description = edits.description ?? done?.description ?? d?.description ?? "";
  const text: PrOwnText | undefined = d && { ...(title.trim() && { title: title.trim() }), description };
  return {
    d,
    proposal,
    // A start that the server refused, such as a full run pool, while no run exists.
    refused: (!proposal || start.variables === true) && start.error ? failText(start.error) : null,
    starting: start.isPending,
    rewriting: start.isPending && start.variables === true,
    // A runner text from an older run stays while the newest run runs or failed.
    fromRunner: done !== null,
    older: done !== null && (proposal?.state !== "done" || (start.isPending && start.variables === true)),
    title,
    description,
    edited: edits.head !== undefined,
    // The user typed before the newest commit of the change.
    behind: edits.head !== undefined && edits.head !== head,
    text,
    setTitle: (title: string) => write({ title }),
    setDescription: (description: string) => write({ description }),
    drop,
    again: () => {
      drop();
      mutate(true);
    },
  };
}
type PrDraft = ReturnType<typeof usePrDraft>;

// The title with its fixed key prefix, the description, and the state of the run. runner: the product name from GET /api/meta. name: the
// repository of one card of several, for the screen reader labels. hintId: the shared note above the cards; absent, the fields show it.
function PrTextFields({
  draft,
  runner,
  disabled,
  name,
  hintId,
}: {
  draft: PrDraft;
  runner: string;
  disabled: boolean;
  name?: string;
  hintId?: string;
}) {
  const id = useId();
  const of = name && <span className="sr-only"> of {name}</span>;
  const { d, proposal } = draft;
  if (!d) return null;
  const failed = draft.refused ?? (proposal?.state === "failed" ? proposal.error : null);
  const running = proposal?.state === "running" || (draft.starting && !proposal) || draft.rewriting;
  const status = running
    ? draft.older
      ? `${runner} writes a new title and description. The fields keep the last text until then…`
      : `${runner} writes the title and the description…`
    : proposal?.state === "done"
      ? `${runner} wrote this text from the change. Check it before you open the PR.`
      : failed
        ? `${runner} did not write the text: ${failed} The fields keep the ${draft.fromRunner ? "last text" : "plan text"}.`
        : "";
  return (
    <div className="grid gap-3">
      <Field className="gap-1.5">
        <FieldLabel htmlFor={`${id}-title`}>Title{of}</FieldLabel>
        <div className="flex min-w-0 items-center gap-2">
          <span id={`${id}-prefix`} translate="no" className="shrink-0 font-mono text-xs text-ink-2">
            {d.before.trimEnd()}
          </span>
          <Input
            id={`${id}-title`}
            aria-describedby={d.after ? `${id}-prefix ${id}-suffix` : `${id}-prefix`}
            value={draft.title}
            // The whole title in the repository format fits MAX_PR_TITLE (pr.ts ownParts).
            maxLength={MAX_PR_TITLE - d.before.length - d.after.length}
            disabled={disabled}
            className="h-8"
            onChange={(e) => draft.setTitle(e.target.value)}
          />
          {d.after && (
            <span id={`${id}-suffix`} translate="no" className="shrink-0 font-mono text-xs text-ink-2">
              {d.after.trimStart()}
            </span>
          )}
        </div>
      </Field>
      <Field className="gap-1.5">
        <FieldLabel htmlFor={`${id}-text`}>Description{of} (Markdown)</FieldLabel>
        <Textarea
          id={`${id}-text`}
          aria-describedby={hintId ?? `${id}-hint`}
          value={draft.description}
          maxLength={MAX_PR_DESCRIPTION}
          rows={8}
          disabled={disabled}
          className="resize-none font-mono text-xs"
          onChange={(e) => draft.setDescription(e.target.value)}
        />
        {!hintId && (
          <FieldDescription id={`${id}-hint`} className="text-xs">
            Below this text, the app adds the plan link or task list, and the links to the other PRs.
          </FieldDescription>
        )}
      </Field>
      {draft.behind && (
        <p role="status" data-pr-text-behind className="m-0 text-xs text-warn">
          This change has new commits since you typed your text. The fields keep your text.
        </p>
      )}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <p
          data-pr-text={proposal?.state ?? (draft.starting ? "running" : failed ? "failed" : "none")}
          aria-live="polite"
          className={cn(
            "m-0 inline-flex min-w-0 flex-1 basis-60 items-start gap-1.5 text-xs",
            failed ? "text-destructive" : "text-ink-2",
            !status && "sr-only",
          )}
        >
          {status.endsWith("…") && <LoaderCircle aria-hidden className="mt-px size-3.5 shrink-0 motion-safe:animate-spin" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{status}</span>
        </p>
        {(proposal || failed) && !disabled && (
          <Button type="button" variant="outline" size="sm" disabled={running} onClick={draft.again}>
            Write the text again{of}
          </Button>
        )}
        {draft.edited && (draft.fromRunner || draft.behind) && !disabled && (
          <Button type="button" variant="outline" size="sm" onClick={draft.drop}>
            {draft.fromRunner ? `Use the text of ${runner}` : "Use the plan text"}
            {of}
          </Button>
        )}
      </div>
    </div>
  );
}

// skip-check.md section 5: the PR text does not name a skipped check, so the user sees it here before the click.
function SkippedNote({ part }: { part: TaskPartDto }) {
  const { names, notRun } = partSkips(part);
  if (!names.length) return null;
  return (
    <p data-skipped-checks className="m-0 text-ink-2 [overflow-wrap:anywhere]">
      Skipped for this part: {listText(names)}.{notRun.length > 0 && ` Did not run: ${listText(notRun)}.`}
    </p>
  );
}

// The changes that no commit holds, with what the next click does with them, or nothing.
export function UncommittedNote({
  task,
  parts,
  next,
}: {
  task: number;
  parts: readonly number[];
  next?: Parameters<typeof uncommittedText>[1];
}) {
  const text = uncommittedText(useUncommitted(task, parts), next);
  return (
    <p role="status" data-uncommitted className={cn("m-0 text-sm text-warn [overflow-wrap:anywhere]", !text && "sr-only")}>
      {text}
    </p>
  );
}

// Under the sentence of a push that a new try cannot repair (shared/task.ts pushNeedsYou).
const NEEDS_YOU = "A new try gives the same result until you fix this. Then open this dialog again.";

export function OpenPrDialog(props: {
  t: TaskDto;
  part: TaskPartDto;
  runner: string;
  open: boolean;
  busy: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (reviewers: string[], text: PrOwnText | undefined) => void;
}) {
  const { t, part } = props;
  const [reviewers, setReviewers] = useState<string[]>(t.reviewers);
  const diff = useTaskDiff(t.id, part.id, part.head, props.open);
  const files = diff.data?.files.length;
  const target = prTarget(t, part);
  const draft = usePrDraft(t, part, props.open);
  const stuck = props.error !== null && pushNeedsYou(props.error, part.branch);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="flex flex-col sm:max-w-[640px]" onKeyDown={dialogKeys(() => props.onOpenChange(false))}>
        <DialogHeader>
          <DialogTitle>
            Push <span translate="no">{part.branch}</span> and open a PR into <span translate="no">{target}</span>?
          </DialogTitle>
          <DialogDescription>The app pushes only this branch, and only now. It never pushes to {target}.</DialogDescription>
        </DialogHeader>
        {/* relative: the sr-only spans inside position against the body, so they cannot make the dialog itself scroll. */}
        <div data-dialog-body className="relative -m-1 grid min-h-0 flex-1 gap-3 overflow-y-auto overscroll-contain p-1 text-sm">
          {draft.d ? (
            <PrTextFields draft={draft} runner={props.runner} disabled={props.busy} />
          ) : (
            <p className="m-0">
              <span className="text-ink-2">Title:</span> {prTitle(t, part)}
            </p>
          )}
          <p className="m-0 text-ink-2">
            {files === undefined ? "" : `${files} ${files === 1 ? "file" : "files"}, `}
            {part.lines === null ? "the line count is not known yet" : `${part.lines} changed lines`}
          </p>
          {partRows(t, part).some((r) => r.noReview) && <p className="m-0 text-ink-2">{NO_REVIEW}</p>}
          <SkippedNote part={part} />
          <UncommittedNote task={t.id} parts={[part.id]} />
          <div className="grid gap-1.5">
            <span id="pr-reviewers" className="text-ink-2">
              Reviewers
            </span>
            <ReviewerChips
              labelledBy="pr-reviewers"
              reviewers={reviewers}
              addLabel="Add a reviewer by user name"
              empty="No reviewer. Add a user name, or open the PR without one."
              onChange={setReviewers}
            />
          </div>
          {props.error && (
            <p role="alert" className="m-0 text-destructive">
              {props.error}
              {stuck && ` ${NEEDS_YOU}`}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              if (!stuck) draft.drop();
              props.onOpenChange(false);
            }}
          >
            {stuck ? "Close" : "Cancel"}
          </Button>
          {!stuck && (
            <Button
              disabled={props.busy}
              onClick={() => {
                markPrTextSent(t.id, prSlot(part.id));
                props.onConfirm(reviewers, draft.text);
              }}
            >
              {props.busy ? "Pushing…" : props.error ? "Try again" : "Push and open PR"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// The reviewer chips of one PR. Without onChange the chips are read only, as for a row whose PR is open.
function ReviewerChips(props: {
  labelledBy: string;
  reviewers: string[];
  addLabel: string;
  empty: string;
  onChange?: (reviewers: string[]) => void;
}) {
  const { reviewers, onChange } = props;
  const [name, setName] = useState("");
  const add = () => {
    const n = name.trim();
    if (n && !reviewers.includes(n) && reviewers.length < MAX_TASK_REVIEWERS) onChange?.([...reviewers, n]);
    setName("");
  };
  return (
    <>
      <ul aria-labelledby={props.labelledBy} className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {reviewers.map((r) => (
          <li
            key={r}
            className={cn("inline-flex items-center gap-1 rounded-[5px] border py-0.5 pl-2 text-xs", onChange ? "pr-0.5" : "pr-2")}
          >
            <span translate="no">{r}</span>
            {onChange && (
              <button
                type="button"
                aria-label={`Remove ${r}`}
                className="inline-grid size-6 cursor-pointer place-items-center rounded-[4px] text-ink-2 hover:bg-hover hover:text-foreground"
                onClick={() => onChange(reviewers.filter((x) => x !== r))}
              >
                <X aria-hidden className="size-3.5" />
              </button>
            )}
          </li>
        ))}
        {!reviewers.length && <li className="text-xs text-muted-foreground">{props.empty}</li>}
      </ul>
      {onChange && (
        <div className="flex gap-2">
          <Input
            aria-label={props.addLabel}
            name="reviewer"
            placeholder="User name…"
            autoComplete="off"
            spellCheck={false}
            value={name}
            className="h-8"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              add();
            }}
          />
          <Button type="button" variant="outline" onClick={add} disabled={!name.trim()}>
            Add
          </Button>
        </div>
      )}
    </>
  );
}

// spec.md AC-PRG290: a PR can open while the user types its text, for example by the PR grant. The stored text then shows here until the
// user drops it, because the PR has another one. busy: an action of the page waits for the server.
export function KeptPrText({ t, forge, busy }: { t: TaskDto; forge: string; busy: boolean }) {
  const [, redraw] = useState(0);
  const kept = t.parts
    .filter((p) => !closed(p))
    .flatMap((p) => [
      { slot: prSlot(p.id), name: "The PR", pr: p.remotePr, failed: !busy },
      ...partRows(t, p).map((r) => ({
        slot: prSlot(p.id, r.taskRepo),
        name: prName(r),
        pr: r.remotePr,
        failed: !busy && r.error !== null,
      })),
    ])
    .flatMap((s) => {
      const text = loadPrText(t.id, s.slot);
      return text ? [{ ...s, text }] : [];
    });
  // "Push and open" sent the text: an open PR has it, and after a failed push it waits in the dialog again.
  useEffect(() => {
    for (const { slot, pr, failed, text } of kept)
      if (text.sent && (pr !== null || failed)) savePrText(t.id, slot, pr === null ? { ...text, sent: false } : null);
  });
  return kept.map(
    ({ slot, name, pr, text }) =>
      pr !== null &&
      !text.sent && (
        <section
          key={slot}
          data-kept-pr-text
          aria-label={`Your text for ${name} #${pr}`}
          className="grid max-w-[72ch] gap-2 rounded-md border bg-card px-3 py-2.5 text-sm"
        >
          <p role="status" className="m-0 [overflow-wrap:anywhere]">
            {name} #{pr} is open, and the app still holds a text that you typed for it. The PR can have another text. To use yours, copy it
            and edit the PR in {forge}.
          </p>
          {text.title !== undefined && <p className="m-0 font-medium [overflow-wrap:anywhere]">{text.title}</p>}
          {text.description !== undefined && (
            <pre className="m-0 max-h-60 overflow-auto font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
              {text.description}
            </pre>
          )}
          <div className="flex flex-wrap gap-2">
            {text.title !== undefined && <CopyButton text={text.title}>Copy the title</CopyButton>}
            {text.description !== undefined && <CopyButton text={text.description}>Copy the description</CopyButton>}
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                savePrText(t.id, slot, null);
                redraw((n) => n + 1);
              }}
            >
              Discard
            </Button>
          </div>
        </section>
      ),
  );
}

// The state of a row: an icon and the words, so the state never shows by color alone.
const LOOK_ICON = { waiting: CircleDashed, running: LoaderCircle, open: CircleCheck, failed: CircleAlert } as const;

function RowState({ look, className }: { look: RowLook; className?: string }) {
  const Icon = LOOK_ICON[look.state];
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-start gap-1.5 text-xs",
        look.state === "failed" ? "text-destructive" : "text-ink-2",
        className,
      )}
    >
      <Icon aria-hidden className={cn("mt-px size-3.5 shrink-0", look.state === "running" && "motion-safe:animate-spin")} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{look.text}</span>
    </span>
  );
}

export type PrRowInput = { taskRepo: number; reviewers: string[] } & Partial<PrOwnText>;

// The title and the description of one PR row, from its own run (pr-texts-per-repo.md section 2.1). texts: the text of each row that
// the send reads.
function RowText(props: {
  t: TaskDto;
  part: TaskPartDto;
  row: TaskPrDto;
  name: string;
  runner: string;
  open: boolean;
  disabled: boolean;
  hintId: string;
  texts: { current: Record<number, PrOwnText | undefined> };
}) {
  const { row, texts } = props;
  const draft = usePrDraft(props.t, props.part, props.open && row.remotePr === null, row);
  useEffect(() => {
    texts.current[row.taskRepo] = draft.text;
  });
  if (row.remotePr !== null || !draft.d) return null;
  return <PrTextFields draft={draft} runner={props.runner} disabled={props.disabled} name={props.name} hintId={props.hintId} />;
}

export function OpenPrsDialog(props: {
  t: TaskDto;
  part: TaskPartDto;
  runner: string;
  rows: TaskPrDto[];
  // Every row of the part. A submodule with its PR can have commits that go out with the push of its parent.
  all: TaskPrDto[];
  open: boolean;
  busy: boolean;
  error: string | null;
  // The reviewers that the user picked per repository. A row without a pick has its default reviewers.
  picks: Readonly<Record<number, string[]>>;
  // The newest step ID when the user sent each row in this dialog (model.ts prRowLook).
  sent: Readonly<Record<number, number>>;
  onPick: (taskRepo: number, reviewers: string[]) => void;
  onOpenChange: (open: boolean) => void;
  // Each row carries the title and the description of its own PR.
  onSend: (rows: PrRowInput[]) => void;
}) {
  const { t, rows, sent } = props;
  const hintId = useId();
  const texts = useRef<Record<number, PrOwnText | undefined>>({});
  const reviewersOf = (r: TaskPrDto) => props.picks[r.taskRepo] ?? r.reviewers;
  const inputOf = (r: TaskPrDto): PrRowInput => ({ taskRepo: r.taskRepo, reviewers: reviewersOf(r), ...texts.current[r.taskRepo] });
  const slotOf = (r: TaskPrDto) => prSlot(props.part.id, r.taskRepo);
  const send = (list: TaskPrDto[]) => {
    for (const r of list) markPrTextSent(t.id, slotOf(r));
    props.onSend(list.map(inputOf));
  };
  // The submodule pins of each row come from the part diff (pr.ts movedSubs).
  const diff = useTaskDiff(t.id, props.part.id, props.part.head, props.open);
  const pinsOf = (r: TaskPrDto) => diff.data && (diff.data.subs ?? []).filter((x) => x.parent === r.taskRepo);
  const looks = rows.map((r) => prRowLook(r, t.steps, sent[r.taskRepo] ?? null));
  // Before the first send, the footer button sends every row. After it, each failed row has its own "Try again".
  const unsent = rows.every((r) => r.remotePr === null && sent[r.taskRepo] === undefined);
  const working = rows.some((r, i) => sent[r.taskRepo] !== undefined && (looks[i]?.state === "waiting" || looks[i]?.state === "running"));
  const opened = rows.filter((r) => r.remotePr !== null).length;
  const failures = looks.filter((l) => l.state === "failed").length;
  const failed = failures > 0;
  const what = plural(rows.length, "PR");
  const also = alsoPushed(
    props.all,
    rows.filter((r) => r.remotePr === null),
  );
  // A later PR of a repository has its own branch name (library-again.md section 4).
  const branches = [...new Set(rows.map((r) => r.branch))];
  const note = working
    ? "The app pushes the branches and opens the PRs. You can close this dialog. The work goes on."
    : !unsent && failed && rows.length > 1
      ? `${opened} of ${rows.length} PRs are open.`
      : "";
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="flex flex-col sm:max-w-[720px]" onKeyDown={dialogKeys(() => props.onOpenChange(false))}>
        <DialogHeader>
          <DialogTitle>
            Push <span translate="no">{listText(branches)}</span> and open {what}?
          </DialogTitle>
          <DialogDescription>
            The app pushes only {branches.length > 1 ? "these branches" : "this branch"}, and only now. It never pushes to a base branch.
            Submodules go first, because their parent points at their commit.
            {also.length > 0 && ` The app ${alsoText(also)}${noReviewText(also)}`}
          </DialogDescription>
        </DialogHeader>
        {/* relative: the sr-only spans inside position against the body, so they cannot make the dialog itself scroll. */}
        <div data-dialog-body className="relative -m-1 grid min-h-0 flex-1 gap-3 overflow-y-auto overscroll-contain p-1 text-sm">
          <p id={hintId} className="m-0 text-xs text-ink-2">
            Below each description, the app adds the plan link or task list, and the links to the other PRs.
          </p>
          <SkippedNote part={props.part} />
          {unsent && <UncommittedNote task={t.id} parts={[props.part.id]} />}
          <ol aria-label="Pull requests" className="m-0 grid list-none gap-2 p-0">
            {rows.map((r, i) => {
              const look = looks[i] as RowLook;
              const name = prName(r);
              const stuck = look.state === "failed" && r.error !== null && pushNeedsYou(r.error, r.branch);
              const size = rowSize(r, pinsOf(r));
              const editable =
                r.remotePr === null && look.state !== "running" && !(sent[r.taskRepo] !== undefined && look.state === "waiting");
              return (
                <li key={r.taskRepo} data-pr-row={name} className="grid gap-2 rounded-md border bg-card px-3 py-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                    <div className="grid min-w-0 gap-0.5">
                      <span translate="no" className="font-semibold [overflow-wrap:anywhere]">
                        {name}
                      </span>
                      <span className="text-xs text-ink-2 [overflow-wrap:anywhere]">
                        <span translate="no" className="font-mono">
                          {r.branch} → {r.baseBranch}
                        </span>
                        {size && ` · ${size}`}
                      </span>
                      {r.earlier?.map(
                        (e) =>
                          e.remotePr !== null && (
                            <span key={e.remotePr} className="text-xs text-ink-2">
                              PR #{e.remotePr} merged before.
                            </span>
                          ),
                      )}
                      {/* add-repo.md section 5.4: the commands of the task run in the main repository only. */}
                      {r.role === "added" && <span className="text-xs text-ink-2">No checks ran in this repository.</span>}
                      {r.noReview && <span className="text-xs text-ink-2">{NO_REVIEW}</span>}
                    </div>
                    {look.state !== "failed" && <RowState look={look} />}
                  </div>
                  <RowText
                    t={t}
                    part={props.part}
                    row={r}
                    name={name}
                    runner={props.runner}
                    open={props.open}
                    disabled={props.busy || !editable}
                    hintId={hintId}
                    texts={texts}
                  />
                  <div className="grid gap-1.5">
                    <span id={`pr-reviewers-${r.taskRepo}`} className="text-xs text-ink-2">
                      Reviewers<span className="sr-only"> of {name}</span>
                    </span>
                    <ReviewerChips
                      labelledBy={`pr-reviewers-${r.taskRepo}`}
                      reviewers={reviewersOf(r)}
                      addLabel={`Add a reviewer to ${name}`}
                      empty={editable ? "No reviewer. Add a user name, or open the PR without one." : "No reviewer."}
                      onChange={editable ? (list) => props.onPick(r.taskRepo, list) : undefined}
                    />
                  </div>
                  {look.state === "failed" && (
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <RowState look={stuck ? { ...look, text: `${look.text} ${NEEDS_YOU}` } : look} className="flex-1 basis-60" />
                      {!unsent && !stuck && (
                        <Button
                          variant={failures === 1 ? "default" : "outline"}
                          size="sm"
                          aria-label={`Try again for ${name}`}
                          disabled={props.busy}
                          onClick={() => send([r])}
                        >
                          Try again
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {props.all
            .filter((r) => r.landed)
            .map((r) => (
              <p key={r.taskRepo} className="m-0 text-ink-2">
                {noPrText(r)}
              </p>
            ))}
          <p aria-live="polite" className={cn("m-0 text-ink-2", !note && "sr-only")}>
            {note}
          </p>
          {props.error && (
            <p role="alert" className="m-0 text-destructive">
              {props.error}
            </p>
          )}
        </div>
        <DialogFooter>
          {unsent ? (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  for (const r of rows) savePrText(t.id, slotOf(r), null);
                  props.onOpenChange(false);
                }}
              >
                Cancel
              </Button>
              <Button disabled={props.busy} onClick={() => send(rows)}>
                {props.busy ? "Pushing…" : `Push and open ${what}`}
              </Button>
            </>
          ) : (
            <Button variant={working || failed ? "outline" : "default"} onClick={() => props.onOpenChange(false)}>
              Close
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
