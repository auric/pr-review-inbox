// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Diff tab (docs/plans/review-v2/spec.md section 6.12): the part diff from the base commit to the part head, with the diff rows
// of the PR view (FileDiff.tsx Rows). A part that moves Edit submodules shows one group per repository, the main repository first.
import { Skeleton } from "@/components/ui/skeleton";
import type { TaskDiffFileDto, TaskPartDto } from "../../shared/dto";
import { Rows } from "../diff/FileDiff";
import { useTaskDiff } from "./data";

const anchor = (path: string) => `diff-sub-${path.replace(/[^A-Za-z0-9_-]/g, "_")}`;

// at: the folder of the repository in the main repository, "" for main. subs: the folders of the submodule groups.
function Files({ files, label, at, subs }: { files: TaskDiffFileDto[]; label: string; at: string; subs: string[] }) {
  if (!files.length) return <p className="m-0 text-sm text-muted-foreground">No file changed.</p>;
  return (
    <ul aria-label={label} className="m-0 grid list-none gap-2 p-0">
      {files.map((f) => {
        const name = (f.path ?? f.oldPath) as string;
        const full = at ? `${at}/${name}` : name;
        return (
          <li key={name}>
            <details className="rounded-md border bg-card">
              <summary className="flex min-h-8 cursor-pointer flex-wrap items-center gap-x-3 px-3 py-1.5 text-sm">
                <code translate="no" className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
                  {name}
                </code>
                {subs.includes(full) && (
                  <button
                    type="button"
                    className="cursor-pointer text-xs underline"
                    onClick={(e) => {
                      e.preventDefault();
                      document.getElementById(anchor(full))?.focus();
                    }}
                  >
                    See the changes in {full}
                  </button>
                )}
                <span className="ml-auto text-xs text-ink-2">{f.binary ? "Binary" : `+${f.added} −${f.removed}`}</span>
              </summary>
              {f.binary ? (
                <p className="m-0 px-3 py-2 text-sm text-muted-foreground">Binary file. The diff has no lines to show.</p>
              ) : (
                <Rows rows={f.rows} label={`Changes in ${name}`} />
              )}
              {f.more > 0 && <p className="m-0 px-3 py-2 text-xs text-muted-foreground">{f.more} more lines are not shown.</p>}
            </details>
          </li>
        );
      })}
    </ul>
  );
}

export function DiffTab({ task, part, repo }: { task: number; part: TaskPartDto | null; repo: string }) {
  const q = useTaskDiff(task, part?.id ?? 0, part?.head ?? null, part !== null);
  if (!part?.head) return <p className="m-0 text-sm text-muted-foreground">The diff shows after the first commit of the build.</p>;
  if (q.isPending)
    return (
      <div role="status" aria-label="Loading the diff" className="grid gap-2">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  if (q.error) return <p className="m-0 text-sm text-destructive">Cannot show the diff. {q.error.message}</p>;
  const subs = q.data.subs ?? [];
  if (!subs.length) return <Files files={q.data.files} label="Changed files" at="" subs={[]} />;
  const paths = subs.map((s) => s.path);
  return (
    <div className="grid gap-4">
      <section aria-labelledby="diff-main" className="grid gap-2">
        <h3 id="diff-main" className="m-0 text-sm font-semibold">
          {repo}
        </h3>
        <Files files={q.data.files} label={`Changed files in ${repo}`} at="" subs={paths} />
      </section>
      {subs.map((s) => (
        <section key={s.path} aria-labelledby={anchor(s.path)} className="grid gap-2">
          <h3 id={anchor(s.path)} tabIndex={-1} className="m-0 text-sm font-semibold">
            {s.project}/{s.repo} <span className="font-normal text-muted-foreground">submodule at {s.path}</span>
          </h3>
          {s.error ? (
            <p className="m-0 text-sm text-destructive">
              Cannot show the diff of {s.path}. {s.error}
            </p>
          ) : (
            <Files files={s.files} label={`Changed files in ${s.project}/${s.repo}`} at={s.path} subs={paths} />
          )}
        </section>
      ))}
    </div>
  );
}
