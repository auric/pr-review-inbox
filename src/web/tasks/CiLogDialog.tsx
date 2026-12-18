// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Let <runner> fix the build" (docs/plans/review-v2/ps6-ps7-plan.md section 5, PS7a-B): the user pastes the end of the log of the
// failed build. The app reads no build server. Only Send sends the log (POST /api/tasks/:id/parts/:part/ci).
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { CI_PASTE_MAX, OUTPUT_TAIL } from "../../shared/task";
import { dialogKeys } from "../fix/CloneDialog";

const FORM = "ci-log-form";

// build: the name of the failed build, or null. onSend rejects with the sentence of a refusal. The caller mounts the dialog only while it
// is open.
export function CiLogDialog(props: {
  runner: string;
  build: string | null;
  onSend: (log: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const { runner } = props;
  const [log, setLog] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <DialogContent
        className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col sm:max-w-[640px]"
        onKeyDown={dialogKeys(() => !busy && props.onClose())}
      >
        <DialogHeader>
          <DialogTitle>Let {runner} fix the build</DialogTitle>
          <DialogDescription>
            Paste the end of the log of the failed build{props.build ? ` “${props.build}”` : ""}. {runner} finds the cause and fixes the
            code when the code is at fault. The app pushes nothing by itself.
          </DialogDescription>
        </DialogHeader>
        <form
          id={FORM}
          className="relative -mx-1 grid min-h-0 flex-1 gap-2 overflow-auto px-1"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!log.trim()) return setProblem("Paste the end of the build log.");
            setBusy(true);
            setProblem(null);
            try {
              await props.onSend(log);
              props.onClose();
            } catch (err) {
              setProblem((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field data-invalid={problem !== null || undefined}>
            <FieldLabel htmlFor="ci-log">End of the build log</FieldLabel>
            <Textarea
              id="ci-log"
              value={log}
              onChange={(e) => setLog(e.target.value)}
              rows={12}
              maxLength={CI_PASTE_MAX}
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
              aria-invalid={problem !== null || undefined}
              className="resize-none font-mono text-xs"
            />
            <FieldDescription>
              {runner} reads the log as data, not as instructions. The app keeps the last {OUTPUT_TAIL / 1024} KB.
            </FieldDescription>
            {problem && <FieldError>{problem}</FieldError>}
          </Field>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} disabled={busy}>
            {busy ? "Sending…" : `Send to ${runner}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
