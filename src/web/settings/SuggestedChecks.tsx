// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Suggested checks of one repository (docs/plans/review-v2/suggested-checks.md section 8): the search, its suggestions, and the checks
// that the user keeps. Quotes and check texts are plain text, never Markdown.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, CircleAlert, ExternalLink } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  CHECK_TEXT_MAX,
  CHECKS_MAX,
  type CheckSource,
  checkText,
  type KeepCheckInput,
  type RepoChecksDto,
  type RepoRef,
  type RunWaitDto,
} from "../../shared/dto";
import { sameRepo } from "../../shared/noted-pr";
import { api } from "../api";
import { countText } from "../ask/model";
import { useForge, useMeta } from "../meta";
import { webLink } from "../pr/Header";
import { fullTime } from "../pr/Thread";
import { useRunSlots } from "../review/data";
import { slotBusy } from "../review/model";
import { EndWait, WaitStatus } from "../review/Waits";
import { othersWaiting, startsText, waitLines } from "../review/wait-model";
import { read } from "../shell/data";
import { clock } from "../shell/model";
import {
  checkRows,
  countsText,
  type Edit,
  GROUPS,
  type Group,
  nextCard,
  oneLine,
  type Row,
  type SearchLine,
  searchLine,
  sourcesText,
} from "./checks-model";

type Res = Promise<Response>;
type Repo = { param: RepoRef };
// The routes of suggested-checks.md section 5.1.
const checksApi = api.api as unknown as {
  repos: {
    ":project": {
      ":repo": { checks: { $get: (a: Repo) => Res; search: { $post: (a: Repo) => Res; cancel: { $post: (a: Repo) => Res } } } };
    };
  };
  "repo-checks": {
    ":id": {
      keep: { $post: (a: { param: { id: string }; json: KeepCheckInput }) => Res };
      dismiss: { $post: (a: { param: { id: string } }) => Res };
    };
  };
};
const ofRepo = checksApi.repos[":project"][":repo"].checks;
const ofCheck = checksApi["repo-checks"][":id"];

const checksKey = (r: RepoRef) => ["checks", r.project, r.repo] as const;
const linkish = "rl-hit inline-flex w-fit max-w-full items-center gap-1 rounded text-xs font-medium text-pen hover:underline";
const foldSummary = "flex w-fit cursor-pointer items-center gap-1 rounded text-xs font-medium text-ink-2";

const offLook = "aria-disabled:cursor-default aria-disabled:opacity-50";

// The names of the buttons of a card.
const NOUN: Record<Group, string> = { proposed: "suggestion", kept: "check", dismissed: "dismissed check" };

type Act = { id: number; group: Group; text?: string };
type Problem = { id: number | null; text: string };

// open: the row of the repository is open. An open row reads its checks.
export function SuggestedChecks({ r, id, open }: { r: RepoRef; id: string; open: boolean }) {
  const qc = useQueryClient();
  const runner = useMeta().data?.runner.short ?? "";
  const q = useQuery({
    queryKey: checksKey(r),
    enabled: open,
    queryFn: async () => read<RepoChecksDto>(await ofRepo.$get({ param: { project: r.project, repo: r.repo } })),
  });
  const slotsQuery = useRunSlots();
  const slots = slotsQuery.data;
  const param = { project: r.project, repo: r.repo };

  const [edits, setEdits] = useState<Edit[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [said, setSaid] = useState("");

  const store = (dto: RepoChecksDto) => qc.setQueryData(checksKey(r), dto);
  const fail = (id: number | null, e: unknown) => {
    setProblem({ id, text: (e as Error).message });
    void qc.invalidateQueries({ queryKey: checksKey(r) });
  };
  const readSlots = () => qc.invalidateQueries({ queryKey: ["runs", "slots"] });
  const search = useMutation({
    mutationFn: async () => {
      const body = await read<RepoChecksDto | RunWaitDto>(await ofRepo.search.$post({ param }));
      if (!("waiting" in body)) store(body);
      // The entry of a start that waits is in the slots only.
      await readSlots();
    },
    onError: (e) => fail(null, e),
  });
  const stop = useMutation({
    mutationFn: async () => {
      store(await read<RepoChecksDto>(await ofRepo.search.cancel.$post({ param })));
      await readSlots();
    },
    onError: (e) => fail(null, e),
  });
  const decide = useMutation({
    mutationFn: async (a: Act & { kind: "keep" | "dismiss" }) => {
      const param = { id: String(a.id) };
      return read<RepoChecksDto>(
        await (a.kind === "keep"
          ? ofCheck.keep.$post({ param, json: a.text === undefined ? {} : { text: a.text } })
          : ofCheck.dismiss.$post({ param })),
      );
    },
    onMutate: () => {
      setProblem(null);
      setSaid("");
    },
    onSuccess: (dto, a) => {
      store(dto);
      setEdits((all) => all.filter((e) => e.check.id !== a.id));
      // An edited text makes a new check with a new ID.
      goTo.current = a.kind === "keep" ? (dto.kept.find((c) => c.id === a.id || c.text === a.text)?.id ?? null) : null;
      setSaid(
        a.kind === "keep"
          ? a.group === "kept"
            ? "Saved. The next run uses the new text."
            : "Kept. The next run uses this check."
          : a.group === "kept"
            ? "Removed. The next run does not use this check."
            : "Dismissed.",
      );
      // The preview shows the text that the next run gets.
      void qc.invalidateQueries({ queryKey: ["instructions", r.project, r.repo, "preview"] });
    },
    onError: (e, a) => fail(a.id, e),
  });

  const entry = slots?.running.find((x) => x.kind === "checks" && x.repo && sameRepo(x.repo, r));
  // The slots and the checks refetch apart, so the newer answer says if the search runs.
  const starting = !!entry && q.data?.search?.state !== "running" && slotsQuery.dataUpdatedAt > q.dataUpdatedAt;
  const running = starting || q.data?.search?.state === "running";
  const lines = waitLines(slots, r, runner);
  const waits = running ? undefined : lines.find((l) => l.state === "waits");
  const left = lines.filter((l) => l.state === "left");
  const busy = running || !!waits;
  const full = busy ? null : slotBusy(slots, undefined, null, "checks");
  const note = full && startsText(runner, full, { kind: "checks", others: othersWaiting(slots, null, "checks"), where: () => "" });

  const rows = q.data ? checkRows(q.data, edits) : null;
  const atLimit = (q.data?.kept.length ?? 0) >= CHECKS_MAX;

  // ---------- The focus ----------
  // A card can leave its list while it has the focus: a click, a new search, or another tab. Then the focus goes to the next card.
  const box = useRef<HTMLFieldSetElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const held = useRef<{ group: Group; id: number } | null>(null);
  const goTo = useRef<number | null>(null);
  const shown = useRef<Record<Group, number[]>>({ proposed: [], kept: [], dismissed: [] });
  const cardId = (group: Group, check: number) => `${id}-${group}-${check}`;
  useLayoutEffect(() => {
    const before = shown.current;
    const now: Record<Group, number[]> = { proposed: [], kept: [], dismissed: [] };
    for (const g of GROUPS) now[g] = rows?.[g].map((x) => x.check.id) ?? [];
    shown.current = now;
    const h = held.current;
    const at = document.activeElement;
    if (!h || (at && at !== document.body)) return;
    const card = document.getElementById(cardId(h.group, h.id));
    const wanted = goTo.current;
    goTo.current = null;
    const el = (group: Group, check: number | null) => (check === null ? null : document.getElementById(cardId(group, check)));
    const kept = el("kept", wanted);
    const next = el(h.group, nextCard(before[h.group], h.id, now[h.group]));
    const target =
      card?.querySelector<HTMLElement>("[data-check-edit]") ?? (h.group === "kept" ? (kept ?? next) : (next ?? kept)) ?? box.current;
    held.current = null;
    target?.focus({ preventScroll: target === box.current });
  });

  const edit = (group: Group, at: number, x: Row) => {
    setProblem(null);
    setEdits((all) => [...all, { check: x.check, group, at, text: x.check.text }]);
  };
  const close = (check: number) => {
    setEdits((all) => all.filter((e) => e.check.id !== check));
    setProblem((p) => (p?.id === check ? null : p));
  };
  const listed = (check: number | null) => check !== null && !!rows && GROUPS.some((g) => rows[g].some((x) => x.check.id === check));

  const limitId = `${id}-checks-limit`;
  const list = (group: Group) =>
    rows && (
      <ul className="m-0 grid list-none rounded-md border p-0">
        {rows[group].map((x, i) => (
          <CheckCard
            key={x.check.id}
            dom={cardId(group, x.check.id)}
            row={x}
            group={group}
            n={i + 1}
            edit={edits.find((e) => e.check.id === x.check.id)?.text ?? null}
            limit={atLimit && group !== "kept" ? limitId : null}
            busy={decide.isPending}
            problem={problem?.id === x.check.id ? problem.text : null}
            runner={runner}
            onHold={(on) => {
              held.current = on ? { group, id: x.check.id } : null;
            }}
            onEdit={() => edit(group, i, x)}
            onText={(text) => setEdits((all) => all.map((e) => (e.check.id === x.check.id ? { ...e, text } : e)))}
            onCancel={() => close(x.check.id)}
            onKeep={(text) =>
              group === "kept" && text === undefined ? close(x.check.id) : decide.mutate({ kind: "keep", id: x.check.id, group, text })
            }
            onDismiss={() => decide.mutate({ kind: "dismiss", id: x.check.id, group })}
          />
        ))}
      </ul>
    );

  const line = searchLine(q.data?.search ?? null, runner, starting);
  return (
    <fieldset
      ref={box}
      id={`${id}-checks`}
      tabIndex={-1}
      data-checks
      aria-describedby={`${id}-checks-help`}
      className="m-0 grid min-w-0 gap-2 border-0 p-0 outline-none"
    >
      <legend className="mb-1 text-sm font-medium">Suggested checks</legend>
      <ChecksHelp id={`${id}-checks-help`} runner={runner} />
      {q.isPending && open ? (
        <Skeleton className="h-10 w-full" />
      ) : q.error && !q.data ? (
        <p className="m-0 flex items-start gap-1.5 text-sm text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />
          Cannot read the checks. {q.error.message}
        </p>
      ) : (
        <>
          <SearchState
            line={waits ? { text: waits.text, spoken: waits.spoken, failed: false } : line}
            at={busy ? null : (q.data?.search?.finishedAt ?? null)}
            note={note}
            noteId={`${id}-checks-note`}
          >
            {/* One button for each state, so the focus stays on it. */}
            <Button
              ref={start}
              type="button"
              variant="outline"
              size="sm"
              data-checks-search={waits ? "waits" : running ? "runs" : "off"}
              disabled={search.isPending || stop.isPending}
              focusableWhenDisabled
              aria-describedby={note ? `${id}-checks-note` : undefined}
              onClick={() => {
                setProblem(null);
                (busy ? stop : search).mutate();
              }}
            >
              {waits ? "Cancel" : running ? "Stop" : q.data?.search ? "Search again" : "Suggest checks"}
              <span className="sr-only">
                {busy ? " the search for checks of " : " for "}
                {`${r.project}/${r.repo}`}
              </span>
            </Button>
          </SearchState>
          {left.map((l) => (
            <div key={l.id} data-wait={l.state} className="flex items-start gap-3">
              <p id={`wait-${l.id}`} className="m-0 min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                {l.text}
              </p>
              <EndWait line={l} about={`wait-${l.id}`} onDone={() => start.current?.focus()} />
            </div>
          ))}
          <WaitStatus lines={left} />
          <p role="status" className="sr-only">
            {said}
          </p>
          {problem && !listed(problem.id) && <ProblemText text={problem.text} />}
          {atLimit && !!(rows?.proposed.length || rows?.dismissed.length) && (
            <p id={limitId} className="m-0 text-sm">
              This repository has {CHECKS_MAX} checks, the most it can have. Remove one before you keep another.
            </p>
          )}
          {!!rows?.proposed.length && (
            <div data-checks-group="proposed" className="grid gap-1.5">
              <h3 className="m-0 text-xs font-semibold text-ink-2">Suggestions ({rows.proposed.length})</h3>
              {list("proposed")}
            </div>
          )}
          {!!rows?.kept.length && (
            <div data-checks-group="kept" className="grid gap-1.5">
              <h3 className="m-0 text-xs font-semibold text-ink-2">
                Checks in use ({rows.kept.length} of {CHECKS_MAX})
              </h3>
              {list("kept")}
            </div>
          )}
          {!!rows?.dismissed.length && (
            <Fold title={`Dismissed (${rows.dismissed.length})`} name="dismissed">
              {list("dismissed")}
            </Fold>
          )}
          {/* Also without a line yet, so the page below stays in place while the search runs. */}
          {q.data?.search && (
            <Fold title="Run log" name="log">
              <ol className="m-0 grid max-h-80 list-none gap-0.5 overflow-auto rounded-md border bg-muted p-2 text-xs">
                {!q.data.search.log.length && <li className="text-muted-foreground">No line yet.</li>}
                {q.data.search.log.map((l, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the log only grows, and two lines can be equal.
                  <li key={i} className="flex gap-2">
                    <time dateTime={new Date(l.at).toISOString()} className="shrink-0 text-muted-foreground tabular-nums">
                      {clock(l.at)}
                    </time>
                    <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text}</span>
                  </li>
                ))}
              </ol>
            </Fold>
          )}
        </>
      )}
    </fieldset>
  );
}

function ChecksHelp({ id, runner }: { id: string; runner: string }) {
  const forge = useForge();
  return (
    <div id={id} className="grid max-w-[72ch] gap-1 text-sm text-ink-2">
      <p className="m-0">
        {runner} reads old review comments that led to a code change. It suggests checks for mistakes that came up in two or more pull
        requests. You pick the checks that the next reviews and task builds of this repository use.
      </p>
      <p className="m-0 text-xs text-muted-foreground">
        A search takes a few minutes and uses some of your {runner} limit. It only reads from {forge} and posts nothing.
      </p>
    </div>
  );
}

// The button of the search, and its state beside it. The state keeps the height of two lines, so the lists stay in place while a search runs.
export function SearchState(props: {
  line: SearchLine | null;
  at: number | null;
  note: string | null;
  noteId: string;
  children: ReactNode;
}) {
  const { line, at, note, noteId } = props;
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
      {props.children}
      <div data-checks-state className="grid min-h-10 min-w-0 flex-[1_1_32ch] content-start gap-1 pt-1 text-sm [overflow-wrap:anywhere]">
        {line && (
          <p className={line.failed ? "m-0 flex items-start gap-1.5 text-destructive" : "m-0 tabular-nums"}>
            {line.failed && <CircleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />}
            <span>
              {line.text}
              {at !== null && <span className="text-xs text-muted-foreground"> {fullTime(at)}</span>}
            </span>
          </p>
        )}
        {note && (
          <p id={noteId} className="m-0 text-xs text-muted-foreground">
            {note}
          </p>
        )}
      </div>
      <p role="status" className="sr-only">
        {line?.spoken}
      </p>
    </div>
  );
}

const ProblemText = ({ text, id }: { text: string; id?: string }) => (
  <p id={id} role="alert" className="m-0 flex items-start gap-1.5 text-sm text-destructive">
    <CircleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />
    {text}
  </p>
);

const Fold = ({ title, name, children }: { title: string; name: string; children: ReactNode }) => (
  <details data-checks-group={name}>
    <summary className={foldSummary}>
      <ChevronRight aria-hidden className="rl-chev size-[15px]" />
      {title}
    </summary>
    <div className="mt-1.5">{children}</div>
  </details>
);

// n: the place in the list, for the names of the buttons. edit: the text of the open edit, or null. limit: the ID of the sentence that says
// why the user cannot keep more checks.
export function CheckCard(props: {
  dom: string;
  row: Row;
  group: Group;
  n: number;
  edit: string | null;
  limit: string | null;
  busy: boolean;
  problem: string | null;
  runner: string;
  onHold: (on: boolean) => void;
  onEdit: () => void;
  onText: (text: string) => void;
  onCancel: () => void;
  onKeep: (text?: string) => void;
  onDismiss: () => void;
}) {
  const { dom, group, limit, busy } = props;
  const { check } = props.row;
  const what = <span className="sr-only"> {`${NOUN[group]} ${props.n}`}</span>;
  const counts = group === "kept" && check.counts ? countsText(check.counts, Date.now()) : null;
  return (
    <li
      id={dom}
      tabIndex={-1}
      data-check={check.id}
      className="grid min-w-0 gap-2 border-b p-3 last:border-b-0"
      onFocus={() => props.onHold(true)}
      onBlur={() => props.onHold(false)}
    >
      <div className="grid gap-1">
        <p id={`${dom}-text`} className="m-0 max-w-[72ch] text-sm font-medium [overflow-wrap:anywhere]">
          {check.text}
        </p>
        {check.why && <p className="m-0 max-w-[72ch] text-sm text-ink-2 [overflow-wrap:anywhere]">{check.why}</p>}
        {counts && <p className="m-0 text-xs text-muted-foreground">{counts.line}</p>}
        {counts?.weak && <p className="m-0 text-xs font-medium">{counts.weak}</p>}
      </div>
      {check.sources.length > 0 && (
        <details open={group === "proposed" || undefined}>
          <summary className={foldSummary}>
            <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0" />
            {sourcesText(check.sources, props.runner)}
          </summary>
          <ul className="m-0 mt-1.5 grid list-none gap-1.5 border-l pl-3">
            {check.sources.map((s) => (
              <Source key={`${s.pr} ${s.comment}`} s={s} />
            ))}
          </ul>
        </details>
      )}
      {props.edit !== null ? (
        <CheckEdit {...props} text={props.edit} />
      ) : (
        <>
          {props.problem && <ProblemText text={props.problem} />}
          <div className="flex flex-wrap gap-2">
            {group !== "kept" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || limit !== null}
                focusableWhenDisabled
                // Not for busy: every Keep would blink at each click.
                className={limit ? offLook : undefined}
                aria-describedby={limit ? `${limit} ${dom}-text` : `${dom}-text`}
                onClick={() => props.onKeep()}
              >
                Keep{what}
              </Button>
            )}
            <Button
              type="button"
              variant={group === "kept" ? "outline" : "ghost"}
              size="sm"
              data-check-edit
              disabled={busy}
              focusableWhenDisabled
              aria-describedby={`${dom}-text`}
              onClick={props.onEdit}
            >
              Edit{what}
            </Button>
            {group !== "dismissed" && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                focusableWhenDisabled
                aria-describedby={`${dom}-text`}
                onClick={props.onDismiss}
              >
                {group === "kept" ? "Remove" : "Dismiss"}
                {what}
              </Button>
            )}
          </div>
        </>
      )}
    </li>
  );
}

function Source({ s }: { s: CheckSource }) {
  const href = webLink(s.url);
  const at = `Pull request ${s.pr}, ${s.path}${s.line > 0 ? `:${s.line}` : ""}`;
  return (
    <li className="grid min-w-0 gap-0.5 text-xs">
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className={linkish}>
          <span translate="no" className="min-w-0 [overflow-wrap:anywhere]">
            {at}
          </span>
          <ExternalLink aria-hidden className="size-3 shrink-0" />
          <span className="sr-only">, opens a new tab</span>
        </a>
      ) : (
        <span translate="no" className="text-ink-2 [overflow-wrap:anywhere]">
          {at}
        </span>
      )}
      <q className="text-ink-2 [overflow-wrap:anywhere]">{s.quote}</q>
    </li>
  );
}

function CheckEdit(props: {
  dom: string;
  row: Row;
  group: Group;
  n: number;
  text: string;
  limit: string | null;
  busy: boolean;
  problem: string | null;
  onText: (text: string) => void;
  onCancel: () => void;
  onKeep: (text?: string) => void;
}) {
  const { dom, row, group, text, limit, busy, problem } = props;
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  const trimmed = text.trim();
  const bad = trimmed !== "" && !checkText.safeParse(trimmed).success;
  const off = busy || row.gone || limit !== null || bad || trimmed === "";
  const count = countText(text.length, CHECK_TEXT_MAX);
  const help = `${dom}-edit-help`;
  const save = () => {
    if (!off) props.onKeep(trimmed === row.check.text ? undefined : trimmed);
  };
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Field className="gap-1.5" data-invalid={bad || undefined}>
        <FieldLabel htmlFor={`${dom}-edit`}>
          Your text<span className="sr-only">{` of ${NOUN[group]} ${props.n}`}</span>
        </FieldLabel>
        <Textarea
          ref={input}
          id={`${dom}-edit`}
          rows={3}
          maxLength={CHECK_TEXT_MAX}
          value={text}
          aria-invalid={bad || undefined}
          aria-describedby={help}
          onChange={(e) => props.onText(oneLine(e.target.value))}
          // The text is one line, so Enter saves it.
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            save();
          }}
        />
        <div id={help} className="grid gap-1">
          {bad && <FieldError>The text holds a character that does not show. Type the text again without it.</FieldError>}
          {row.gone && (
            <p role="alert" className="m-0 text-sm">
              This {NOUN[group]} is gone: a newer search or another tab replaced it. Copy your text before you cancel.
            </p>
          )}
          {limit && !row.gone && (
            <p className="m-0 text-sm">Remove a check first. This repository has {CHECKS_MAX}, the most it can have.</p>
          )}
          {problem && !row.gone && <ProblemText text={problem} />}
          {count && <p className="m-0 text-xs text-muted-foreground tabular-nums">{count}</p>}
        </div>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={off}
          focusableWhenDisabled
          className={offLook}
          aria-describedby={limit ?? help}
        >
          {group === "kept" ? "Save" : "Keep"}
          <span className="sr-only">{` your text of ${NOUN[group]} ${props.n}`}</span>
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} focusableWhenDisabled onClick={props.onCancel}>
          Cancel<span className="sr-only"> the edit</span>
        </Button>
      </div>
    </form>
  );
}
