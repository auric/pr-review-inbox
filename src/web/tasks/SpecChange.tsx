// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The changed text of a plan change in the card (spec.md AC-B20), with the diff rows of the PR view. The text comes from the AI and the
// repository, so it shows as plain text.
import { Skeleton } from "@/components/ui/skeleton";
import type { TaskDiffFileDto } from "../../shared/dto";
import { plural } from "../../shared/outcome";
import { Rows } from "../diff/FileDiff";
import { cn } from "../lib/utils";
import { useSpecDiff } from "./data";

// Above this height, the files share one box with its own scroll, so the buttons of the card stay in reach. A paragraph of a plan is one
// long line, so the height counts a row for each 80 characters.
const SHORT_ROWS = 24;
const height = (f: TaskDiffFileDto) => f.rows.reduce((n, r) => n + Math.max(1, Math.ceil(r.text.length / 80)), 0);

export function SpecChange({ task, step, paths, runner }: { task: number; step: number; paths: string[]; runner: string }) {
  const q = useSpecDiff(task, step);
  return <SpecChangeBody paths={paths} runner={runner} files={q.data?.files} error={q.error?.message ?? null} />;
}

// files undefined and error null: the read runs.
export function SpecChangeBody(props: { paths: string[]; runner: string; files?: TaskDiffFileDto[]; error: string | null }) {
  const { paths, files, error } = props;
  const of = (path: string) => files?.find((f) => f.path === path) ?? files?.find((f) => f.oldPath === path);
  const lines = files?.reduce((n, f) => n + f.added + f.removed, 0) ?? 0;
  const long = (files?.reduce((n, f) => n + height(f), 0) ?? 0) > SHORT_ROWS;
  return (
    <div className="grid min-w-0 gap-2">
      <p className="m-0 text-sm">
        {props.runner} changed {plural(paths.length, "plan file")}
        {lines > 0 && `, ${plural(lines, "line")}`}.{long && " Scroll in the box to read all of it."}
      </p>
      {error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          The app cannot show the changed text. {error} You can still answer.
        </p>
      )}
      <ul
        aria-label="Changed plan files"
        // The keyboard scrolls this box.
        tabIndex={long ? 0 : undefined}
        className={cn("m-0 grid min-w-0 list-none gap-2 p-0", long && "max-h-[45vh] overflow-y-auto rounded-md border p-2")}
      >
        {paths.map((path) => (
          <li key={path} className="min-w-0 rounded-md border bg-card">
            <FileChange path={path} f={of(path)} state={error ? "error" : files ? "read" : "loading"} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function FileChange({ path, f, state }: { path: string; f: TaskDiffFileDto | undefined; state: "error" | "read" | "loading" }) {
  const moved = f && f.path !== null && f.path !== path;
  const what = !f || moved ? null : f.path === null ? "Deleted" : f.oldPath === null ? "New file" : null;
  const note = moved
    ? `This file is now ${f.path}.`
    : !f && state === "read"
      ? "The app cannot show the change to this file."
      : f?.binary
        ? "Binary file. The diff has no lines to show."
        : null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 px-3 py-1.5">
        <code translate="no" className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
          {path}
        </code>
        {f && !moved && !f.binary && (
          <span className="ml-auto text-xs text-ink-2">
            {what && `${what}, `}+{f.added} −{f.removed}
          </span>
        )}
      </div>
      {state === "loading" && (
        <div role="status" aria-label="Loading the change" className="grid gap-2 px-3 pb-3">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      {note && <p className="m-0 px-3 pb-2 text-sm text-ink-2">{note}</p>}
      {f && !moved && !f.binary && f.rows.length > 0 && <Rows wrap rows={f.rows} label={`Changes in ${path}`} />}
      {f && !moved && f.more > 0 && <p className="m-0 px-3 py-2 text-xs text-muted-foreground">{f.more} more lines are not shown.</p>}
    </>
  );
}
