// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Where the repositories of the task are on disk (spec.md section 6.12): a closed fold below "Task setup". The server sends only the
// folders that exist. The old copies are the files that the app moved away before a reset. Only the user deletes them.
import { ChevronRight, FolderOpen, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { TaskDto, TaskFolderDto } from "../../shared/dto";
import { CopyButton } from "../lib/CopyButton";
import { sizeText } from "../review/tasks";
import { openTaskFolder, useCopies, useDeleteCopies } from "./data";
import { ACCESS_TEXT, partLabel } from "./model";
import { ConfirmDialog } from "./SubtaskList";

export function Folders({ t, runner }: { t: Pick<TaskDto, "id" | "key" | "parts" | "version" | "copies">; runner: string }) {
  const parts = t.parts.filter((p) => p.folders?.length);
  const [open, setOpen] = useState(false);
  if (!parts.length && !t.copies) return null;
  const many = t.parts.length > 1;
  return (
    <details data-task-folders onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="inline-flex min-h-6 max-w-full flex-wrap items-center gap-x-1 rounded text-xs font-medium text-ink-2 hover:text-foreground">
        <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0" />
        Folders on this computer
      </summary>
      <div className="mt-1.5 grid gap-2.5 pl-[19px] text-xs text-ink-2">
        {parts.length > 0 && <p className="m-0">These folders belong to the app. Do not commit in them while {runner} works.</p>}
        {parts.map((p) => {
          const label = partLabel(t, p);
          return (
            <div key={p.id} className="grid min-w-0 gap-1.5">
              {many && (
                <p translate="no" className="m-0 font-semibold">
                  {label}
                </p>
              )}
              <ul aria-label={many ? `Folders of ${label}` : "Folders of the task"} className="m-0 grid list-none gap-2 p-0">
                {p.folders?.map((f) => (
                  <FolderRow key={f.taskRepo} task={t.id} part={p.id} f={f} of={`${f.project}/${f.repo}${many ? ` in ${label}` : ""}`} />
                ))}
              </ul>
            </div>
          );
        })}
        {open && t.copies && <Copies t={t} runner={runner} />}
      </div>
    </details>
  );
}

// Exported for tests/web/task-folders.test.tsx: a static render never opens the fold.
export function Copies({ t, runner }: { t: Pick<TaskDto, "id" | "version">; runner: string }) {
  const { data, error } = useCopies(t.id);
  const drop = useDeleteCopies(t);
  const [ask, setAsk] = useState(false);
  const failed = drop.error ?? error;
  const size = data && `${data.files} ${data.files === 1 ? "file" : "files"}, ${sizeText(data.bytes)}`;
  return (
    <section aria-label="Old copies" className="grid min-w-0 gap-0.5">
      <p className="m-0">
        <span className="font-semibold text-foreground">Old copies in the patches folder</span>
        {size ? `: ${size}` : failed ? "" : ": reading the size…"}
      </p>
      <p className="m-0">
        The app saves uncommitted work here before it resets or removes a folder. It never deletes these copies by itself.
      </p>
      {data && (
        <>
          <code translate="no" className="min-w-0 select-all [overflow-wrap:anywhere]">
            {data.path}
          </code>
          <div className="-ml-2 flex flex-wrap items-center gap-x-1">
            <CopyButton text={data.path} label="Copy path of the old copies">
              Copy path
            </CopyButton>
            <Button variant="ghost" size="xs" disabled={drop.isPending} onClick={() => setAsk(true)}>
              <Trash2 aria-hidden data-icon="inline-start" />
              Delete old copies…
            </Button>
          </div>
        </>
      )}
      {failed && (
        <span role="alert" className="min-w-0 text-destructive">
          {failed.message}
        </span>
      )}
      <ConfirmDialog
        confirm={
          ask
            ? {
                title: "Delete the old copies of this task?",
                text: `This deletes ${size} for good. These copies are the only backup of that work, and ${runner} cannot use it later. Messages on this page can still name the deleted files.`,
                confirm: "Delete old copies",
                run: () => drop.mutate(),
              }
            : null
        }
        busy={drop.isPending}
        onClose={() => setAsk(false)}
      />
    </section>
  );
}

// of: the repository, and the part when the task has several, for unique button names.
function FolderRow({ task, part, f, of }: { task: number; part: number; f: TaskFolderDto; of: string }) {
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const open = async () => {
    setSaid(null);
    try {
      await openTaskFolder(task, part, f.taskRepo);
      setSaid({ text: "Opened the folder.", failed: false });
    } catch (e) {
      setSaid({ text: (e as Error).message, failed: true });
    }
  };
  return (
    <li className="grid min-w-0 gap-0.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 [overflow-wrap:anywhere]">
        <span translate="no" className="min-w-0 font-semibold text-foreground">
          {f.project}/{f.repo}
        </span>
        <Badge variant={f.access === "edit" ? "soft" : "quiet"}>{ACCESS_TEXT[f.access]}</Badge>
        <span className="min-w-0">
          {f.branch === null ? (
            "On no branch"
          ) : (
            <>
              Branch <code translate="no">{f.branch}</code>
            </>
          )}
        </span>
      </div>
      <code translate="no" className="min-w-0 select-all [overflow-wrap:anywhere]">
        {f.path}
      </code>
      <div className="-ml-2 flex flex-wrap items-center gap-x-1">
        <CopyButton text={f.path} label={`Copy path of ${of}`}>
          Copy path
        </CopyButton>
        <Button variant="ghost" size="xs" onClick={() => void open()}>
          <FolderOpen aria-hidden data-icon="inline-start" />
          Open folder<span className="sr-only"> of {of}</span>
        </Button>
        {said?.failed && (
          <span role="alert" className="min-w-0 pl-2 text-destructive">
            {said.text}
          </span>
        )}
        <span role="status" className="sr-only">
          {said && !said.failed && said.text}
        </span>
      </div>
    </li>
  );
}
