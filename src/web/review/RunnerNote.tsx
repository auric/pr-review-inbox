// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Plan v3 section 7: a missing runner or a wrong login shows a note where a run starts. The inbox keeps working. The server checks the
// runner at start and before each run (jobs.ts check).
import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { MetaDto } from "../../shared/dto";

export function runnerNote(meta: MetaDto): { short: string; message: string } | null {
  const c = meta.runner.check;
  if (!c || c.ok) return null;
  return c.kind === "auth"
    ? { short: "Review needs the subscription login", message: `${c.message} Run: ${meta.runner.login}` }
    : { short: `${meta.runner.name} is not available`, message: c.message };
}

// The same note as a block, for the Build task form and Settings. what: the runs that need the runner, such as "Task steps".
export function RunnerNote({ meta, what }: { meta: MetaDto | undefined; what: string }) {
  const note = meta ? runnerNote(meta) : null;
  if (!meta || !note) return null;
  const auth = meta.runner.check?.ok === false && meta.runner.check.kind === "auth";
  return (
    <Alert variant="destructive" data-runner-note>
      <CircleAlert aria-hidden />
      <AlertTitle>{auth ? `${what} need the subscription login` : note.short}</AlertTitle>
      <AlertDescription>{note.message}</AlertDescription>
    </Alert>
  );
}
