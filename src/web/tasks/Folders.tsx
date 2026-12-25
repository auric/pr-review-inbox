// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Where the repositories of the task are on disk (spec.md section 6.12): a closed fold below "Task setup". The server sends only the
// folders that exist.
import { ChevronRight, FolderOpen } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { TaskDto, TaskFolderDto } from "../../shared/dto";
import { CopyButton } from "../lib/CopyButton";
import { openTaskFolder } from "./data";
import { ACCESS_TEXT, partLabel } from "./model";

export function Folders({ t, runner }: { t: Pick<TaskDto, "id" | "key" | "parts">; runner: string }) {
  const parts = t.parts.filter((p) => p.folders?.length);
  if (!parts.length) return null;
  const many = t.parts.length > 1;
  return (
    <details data-task-folders>
      <summary className="inline-flex min-h-6 max-w-full flex-wrap items-center gap-x-1 rounded text-xs font-medium text-ink-2 hover:text-foreground">
        <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0" />
        Folders on this computer
      </summary>
      <div className="mt-1.5 grid gap-2.5 pl-[19px] text-xs text-ink-2">
        <p className="m-0">These folders belong to the app. Do not commit in them while {runner} works.</p>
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
      </div>
    </details>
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
