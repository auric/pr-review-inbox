// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Let <runner> find the cause" (docs/plans/review-v2/jenkins-logs.md section 2): with several failed builds the user picks
// one first, then pastes the end of its log. The app reads no build server. Only Send sends the log (POST /api/tasks/:id/parts/:part/ci).
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { CI_PASTE_MAX, OUTPUT_TAIL } from "../../shared/task";
import { dialogKeys } from "../fix/CloneDialog";
import type { RedBuild } from "./model";

const FORM = "ci-log-form";

// builds: the failed builds to pick from. One build shows no list. onSend rejects with the sentence of a refusal. The caller mounts the dialog only while it
// is open.
export function CiLogDialog(props: {
  runner: string;
  builds: RedBuild[];
  onSend: (build: RedBuild, log: string) => Promise<unknown>;
  onClose: () => void;
  finalFocus: () => HTMLElement | null;
}) {
  const { runner, builds } = props;
  const many = builds.length > 1;
  const [pick, setPick] = useState<RedBuild | undefined>(many ? undefined : builds[0]);
  const [log, setLog] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [unpicked, setUnpicked] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <DialogContent
        className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col sm:max-w-[640px]"
        onKeyDown={dialogKeys(() => !busy && props.onClose())}
        finalFocus={props.finalFocus}
      >
        <DialogHeader>
          <DialogTitle>Let {runner} find the cause</DialogTitle>
          <DialogDescription>
            {many
              ? "Pick a failed build and paste the end of its log."
              : `Paste the end of the log of the failed build${pick?.name ? ` “${pick.name}”` : ""}.`}{" "}
            {runner} reads it and tells you what broke the build. It changes no file. You decide what comes next.
          </DialogDescription>
        </DialogHeader>
        <form
          id={FORM}
          className="relative -mx-1 grid min-h-0 flex-1 gap-4 overflow-auto px-1"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!pick) return setUnpicked(true);
            if (!log.trim()) return setProblem("Paste the end of the build log.");
            setBusy(true);
            setProblem(null);
            try {
              await props.onSend(pick, log);
              props.onClose();
            } catch (err) {
              setProblem((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {many && (
            <BuildPicker
              builds={builds}
              pick={pick}
              busy={busy}
              problem={unpicked}
              onPick={(b) => {
                setPick(b);
                setUnpicked(false);
                setProblem(null);
              }}
            />
          )}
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

// problem: Send without a pick.
export function BuildPicker(props: {
  builds: RedBuild[];
  pick: RedBuild | undefined;
  busy: boolean;
  problem: boolean;
  onPick: (b: RedBuild) => void;
}) {
  return (
    <FieldSet className="gap-1" aria-describedby={props.problem ? "ci-build-problem" : undefined}>
      <FieldLegend variant="label" className="mb-0">
        Failed build
      </FieldLegend>
      {props.builds.map((b) => (
        <label
          key={`${b.pr} ${b.build}`}
          className="flex min-h-6 cursor-pointer items-center gap-2 rounded-[5px] px-1.5 py-1 hover:bg-hover"
        >
          <input
            type="radio"
            name="ci-build"
            checked={props.pick === b}
            disabled={props.busy}
            className="m-0 size-4 shrink-0 accent-foreground"
            onChange={() => props.onPick(b)}
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">{b.name || "The failed build"}</span>
        </label>
      ))}
      {props.problem && <FieldError id="ci-build-problem">Pick a failed build.</FieldError>}
    </FieldSet>
  );
}
