// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The linked repositories of a PR (docs/plans/review-v2/linked-repos.md section 8): one line per entry with the branch that its runs
// read. The picker sets a branch for this PR, and "Use the rule" or "Use the note" clears it. The notes query gives the open PR of a note. Only a set branch reads the forge, with one branch search.
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, CircleAlert, FolderGit2 } from "lucide-react";
import { type KeyboardEvent, type RefObject, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { PrDetail, PrReadRepoDto, PrRow } from "../../shared/dto";
import { api } from "../api";
import { useMeta } from "../meta";
import { read } from "../shell/data";
import { Hint } from "../shell/Hint";
import { useBranches } from "../tasks/data";
import { branchesError, branchNote } from "../tasks/model";
import { useNotes } from "./Notes";
import { notedPr, RULE_NAME, readAt, repoKey, ruleText } from "./read-repos";

export function ReadRepos({ pr, read: list }: { pr: PrRow; read: PrReadRepoDto[] }) {
  const runner = useMeta().data?.runner.short ?? "";
  const notes = useNotes(pr.id).data ?? [];
  if (!list.length) return null;
  return (
    <ul aria-label={`Repositories ${runner} may read`} className="m-0 grid list-none gap-0.5 p-0 text-sm text-ink-2">
      {list.map((r) => (
        <ReadLine key={repoKey(r)} pr={pr} r={r} noted={notedPr(notes, r)} />
      ))}
    </ul>
  );
}

function ReadLine({ pr, r, noted }: { pr: PrRow; r: PrReadRepoDto; noted: number | null }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const key = repoKey(r);
  const at = readAt(r, noted);
  const use = noted === null ? "Use the rule" : "Use the note";
  const id = `read-${key}`.replace(/[^A-Za-z0-9_-]/g, "_");
  const put = async (branch: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const next = await read<PrReadRepoDto[]>(
        await api.api.prs[":id"]["read-ref"].$put({ param: { id: String(pr.id) }, json: { project: r.project, repo: r.repo, branch } }),
      );
      qc.setQueryData<PrDetail>(["pr", pr.id], (d) => (d ? { ...d, read: next } : d));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const pick = async (branch: string) => {
    if (busy) return;
    if (branch === r.override || (await put(branch))) setOpen(false);
  };
  const clear = async () => {
    // The button goes with the override, so the focus moves to the picker.
    if (!busy && (await put(null))) trigger.current?.focus();
  };

  return (
    <li data-read-repo={key} className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <FolderGit2 aria-hidden className="size-[15px] shrink-0 text-muted-foreground" />
      <code translate="no" className="font-mono text-xs text-ink-2 [overflow-wrap:anywhere]">
        {key}
      </code>
      {/* A flex box drops the spaces from the layout, but the text keeps them. */} <span className="text-muted-foreground">at:</span>{" "}
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          setError(null);
        }}
      >
        <PopoverTrigger
          ref={trigger}
          aria-label={`Branch of ${key}: ${at.text}`}
          className="rl-hit inline-flex min-w-0 cursor-pointer items-center gap-1 rounded underline decoration-rule-strong decoration-dotted underline-offset-3 hover:text-pen hover:decoration-current hover:decoration-solid"
        >
          <span translate={at.branch ? "no" : undefined} className={cn(at.branch && "font-mono text-xs text-foreground")}>
            {at.text}
          </span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0" />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]" initialFocus={search}>
          <BranchSearch id={id} r={r} noted={noted} input={search} busy={busy} error={error} onPick={(b) => void pick(b)} />
        </PopoverContent>
      </Popover>
      {at.pr !== null && (
        <>
          {" "}
          <span className="text-muted-foreground">(from your note)</span>
        </>
      )}
      {at.branch && (
        <>
          {" "}
          <span className="text-muted-foreground">(picked for this pull request)</span>{" "}
          <Hint label={`${use}: ${noted === null ? RULE_NAME[r.rule] : `PR #${noted}`}`}>
            <Button variant="ghost" size="xs" aria-label={`${use} for ${key}`} onClick={() => void clear()}>
              {use}
            </Button>
          </Hint>
        </>
      )}
      {error && !open && (
        <span role="alert" className="inline-flex items-start gap-1 text-xs text-destructive">
          <CircleAlert aria-hidden className="mt-px size-[13px] shrink-0" />
          {error}
        </span>
      )}
    </li>
  );
}

// The branch search of one linked repository, one page of 25 (GET /api/repos/:project/:repo/branches). It mounts with the popover,
// so the forge read starts only on open. The input keeps the focus, and aria-activedescendant names the option.
function BranchSearch(props: {
  id: string;
  r: PrReadRepoDto;
  noted: number | null;
  input: RefObject<HTMLInputElement | null>;
  busy: boolean;
  error: string | null;
  onPick: (branch: string) => void;
}) {
  const { id, r } = props;
  const key = repoKey(r);
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const q = useBranches(r.project, r.repo, text);
  const items = q.data?.branches ?? [];
  const at = Math.min(active, Math.max(0, items.length - 1));
  const optId = (i: number) => `${id}-option-${i}`;
  const note = q.data ? branchNote(q.data, q.data.filter) : q.isPending ? "Reading the branches…" : null;
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) setActive((at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const b = items[at];
      if (b) props.onPick(b.name);
    }
  };
  return (
    <>
      <PopoverHeader>
        <PopoverTitle>
          Branch of <span translate="no">{key}</span> for this pull request
        </PopoverTitle>
        <PopoverDescription>
          Runs of this pull request read the head of the branch you pick. Without a pick,{" "}
          {props.noted === null ? `the rule applies: ${ruleText(r.rule)}` : `they read PR #${props.noted}, which your note names`}.
        </PopoverDescription>
      </PopoverHeader>
      <Input
        ref={props.input}
        id={`${id}-search`}
        name="readBranch"
        role="combobox"
        aria-label={`Search the branches of ${key}`}
        aria-expanded={items.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={items[at] ? optId(at) : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="Search branches…"
        className="h-8 font-mono placeholder:font-sans"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={keys}
      />
      {items.length > 0 && (
        <div id={`${id}-list`} role="listbox" aria-label="Branches" className="-mx-1 grid max-h-60 overflow-auto">
          {items.map((b, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the arrow keys and Enter of the combobox pick an option.
            <div
              key={b.name}
              id={optId(i)}
              role="option"
              tabIndex={-1}
              aria-selected={i === at}
              className={cn("flex min-h-7 cursor-pointer items-center gap-2 rounded-md px-2 text-sm", i === at && "bg-sel")}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setActive(i)}
              onClick={() => props.onPick(b.name)}
            >
              <Check aria-hidden className={cn("size-3.5 shrink-0", b.name !== r.override && "invisible")} />
              <span translate="no" className="min-w-0 truncate font-mono text-[12.5px]">
                {b.name}
              </span>
              {b.isDefault && <span className="shrink-0 text-xs text-muted-foreground">(default)</span>}
              {b.name === r.override && <span className="sr-only">, picked now</span>}
            </div>
          ))}
        </div>
      )}
      {note && <p className="m-0 text-xs text-muted-foreground">{note}</p>}
      {q.error && (
        <p role="alert" className="m-0 text-xs text-destructive">
          {branchesError(q.error.message, r.project, r.repo)}
        </p>
      )}
      {props.busy && <p className="m-0 text-xs text-muted-foreground">Saving…</p>}
      {props.error && (
        <p role="alert" className="m-0 flex items-start gap-1 text-xs text-destructive">
          <CircleAlert aria-hidden className="mt-px size-[13px] shrink-0" />
          {props.error}
        </p>
      )}
    </>
  );
}
