// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Let <runner> find the cause" (docs/plans/review-v2/jenkins-logs.md section 2): with several failed builds the user picks
// one first. With a CI server in Settings, the app then reads the log of that build (JL-3). Without one, or when the read fails, the user
// pastes the end of the log. Each click sends one request (POST /api/tasks/:id/parts/:part/ci).
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { CI_PASTE_MAX, OUTPUT_TAIL } from "../../shared/task";
import { dialogKeys } from "../fix/CloneDialog";
import { ApiError } from "../shell/data";
import { type RedBuild, unlistedText } from "./model";

const FORM = "ci-log-form";

// builds: the failed builds to pick from. unlisted: the failed builds that the list leaves out. One build shows no list. reads: Settings has a CI server, so the read of a single build starts at
// once: the click that opened the dialog asked for it. onSend rejects with the sentence of a refusal. Without log, the app reads the log,
// and signal ends the read. The caller mounts the dialog only while it is open.
export function CiLogDialog(props: {
  runner: string;
  builds: RedBuild[];
  unlisted: number;
  reads: boolean;
  onSend: (build: RedBuild, x: { log: string } | { signal: AbortSignal }) => Promise<unknown>;
  onClose: () => void;
  finalFocus: () => HTMLElement | null;
}) {
  const { runner, builds, reads } = props;
  const many = builds.length > 1;
  const [pick, setPick] = useState<RedBuild | undefined>(many ? undefined : builds[0]);
  const [log, setLog] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [unpicked, setUnpicked] = useState(false);
  const [paste, setPaste] = useState(!reads);
  // Why the app did not read the log.
  const [unread, setUnread] = useState<string | null>(null);
  const [busy, setBusy] = useState(reads && !many);
  // Only a send of a pasted log blocks the close. Each close of the dialog ends a read.
  const locked = busy && paste;
  const stop = useRef<AbortController | null>(null);
  // The button that opened the dialog is disabled during the read. So the close waits for the end of the read, and the focus can go back.
  const closing = useRef(false);
  const close = () => {
    if (locked) return;
    if (!busy) return props.onClose();
    closing.current = true;
    stop.current?.abort();
  };
  const run = async (build: RedBuild) => {
    const end = new AbortController();
    if (!paste) stop.current = end;
    setBusy(true);
    setProblem(null);
    try {
      await props.onSend(build, paste ? { log } : { signal: end.signal });
      props.onClose();
    } catch (err) {
      if (end.signal.aborted) return void (closing.current && requestAnimationFrame(props.onClose));
      setBusy(false);
      if (!(err instanceof ApiError && err.paste)) return setProblem((err as Error).message);
      setUnread(err.message);
      setPaste(true);
      requestAnimationFrame(() => document.getElementById("ci-log")?.focus());
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: one read for the click that opened the dialog.
  useEffect(() => {
    if (reads && !many && builds[0]) void run(builds[0]);
    return () => stop.current?.abort();
  }, []);
  const failed = `failed build${pick?.name ? ` “${pick.name}”` : ""}`;
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col sm:max-w-[640px]"
        onKeyDown={dialogKeys(close)}
        finalFocus={props.finalFocus}
      >
        <DialogHeader>
          <DialogTitle>Let {runner} find the cause</DialogTitle>
          <DialogDescription>
            {paste
              ? many
                ? "Pick a failed build and paste the end of its log."
                : `Paste the end of the log of the ${failed}.`
              : many
                ? "Pick a failed build. The app reads the end of its log from the CI server."
                : `The app reads the end of the log of the ${failed} from the CI server.`}{" "}
            {runner} reads it and tells you what broke the build. It changes no file. You decide what comes next.
          </DialogDescription>
        </DialogHeader>
        <form
          id={FORM}
          className="relative -mx-1 grid min-h-0 flex-1 gap-4 overflow-auto px-1"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!pick) return setUnpicked(true);
            if (paste && !log.trim()) return setProblem("Paste the end of the build log.");
            await run(pick);
          }}
        >
          {many && (
            <BuildPicker
              builds={builds}
              unlisted={props.unlisted}
              pick={pick}
              busy={busy}
              problem={unpicked}
              onPick={(b) => {
                setPick(b);
                setUnpicked(false);
                setProblem(null);
                setUnread(null);
                setPaste(!reads);
              }}
            />
          )}
          {!paste && (
            <p role="status" className="m-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
              {busy && `Reading the log of ${pick?.name || "the failed build"}…`}
            </p>
          )}
          {!paste && problem && <FieldError>{problem}</FieldError>}
          {unread && <FieldError className="[overflow-wrap:anywhere]">{unread}</FieldError>}
          {paste && (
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
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={locked}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} disabled={busy}>
            {paste ? (busy ? "Sending…" : `Send to ${runner}`) : busy ? "Reading…" : "Read the log"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// problem: Send without a pick.
export function BuildPicker(props: {
  builds: RedBuild[];
  unlisted: number;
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
      {props.unlisted > 0 && <p className="m-0 px-1.5 text-sm text-ink-2">{unlistedText(props.unlisted)}</p>}
      {props.problem && <FieldError id="ci-build-problem">Pick a failed build.</FieldError>}
    </FieldSet>
  );
}
