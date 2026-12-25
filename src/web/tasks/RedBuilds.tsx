// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The failed builds of the PRs of a task part (docs/plans/review-v2/jenkins-logs.md section 2). The status of the task names one build,
// and RedList shows each other one with its own state and buttons. The texts and the actions come from model.ts redRow.
import { ExternalLink } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PartCiDto } from "../../shared/dto";
import { ClampText } from "../components/ClampText";
import { BUILD_ICON, webLink } from "../pr/Header";
import type { Action, RedRow } from "./model";

// The log lines that the finding quotes, and the builds of the target branch at the look.
export function RedProof({ ci, name }: { ci: PartCiDto; name: string }) {
  return (
    <>
      {ci.lines.length > 0 && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls.
        <div role="group" aria-label={`Lines of the log of ${name}`} translate="no" className="my-1 border-l-2 border-rule-strong pl-2.5">
          <ClampText text={ci.lines.map((l) => l.trim()).join("\n")} name={`the log lines of ${name}`} className="font-mono text-xs" />
        </div>
      )}
      {ci.target && <p className="m-0 text-sm text-ink-2 [overflow-wrap:anywhere]">{ci.target}</p>}
    </>
  );
}

// error: the refusal of the last click in the row of that build.
export function RedList(props: {
  rows: RedRow[];
  title: string;
  busy: boolean;
  error: { id: string; text: string } | null;
  onAct: (a: Action, id: string) => void;
}) {
  const Icon = BUILD_ICON.failed;
  return (
    <section aria-label={props.title} className="grid gap-2">
      <h3 className="m-0 text-xs font-semibold text-ink-2">{props.title}</h3>
      <ul className="m-0 grid list-none gap-3 p-0">
        {props.rows.map((r) => {
          const id = `${r.pr} ${r.build}`;
          return (
            <li key={id} data-red-build={r.name} className="flex gap-1.5">
              <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="grid min-w-0 gap-1">
                <p className="m-0 text-sm [overflow-wrap:anywhere]">{r.text}</p>
                {r.ci && <RedProof ci={r.ci} name={r.name} />}
                {props.error?.id === id && (
                  <p role="alert" className="m-0 text-sm text-destructive">
                    {props.error.text}
                  </p>
                )}
                {r.acts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    {r.acts.map((a, i) => {
                      const variant = i === 0 ? "outline" : "ghost";
                      const href = a.kind === "go-build" ? webLink(r.url) : null;
                      if (a.kind === "go-build")
                        return (
                          href && (
                            <a
                              key={a.kind}
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={cn(buttonVariants({ variant, size: "sm" }))}
                            >
                              {a.label}
                              <ExternalLink aria-hidden data-icon="inline-end" />
                              <span className="sr-only"> {r.name}, opens a new tab</span>
                            </a>
                          )
                        );
                      return (
                        <Button key={a.kind} variant={variant} size="sm" disabled={props.busy} onClick={() => props.onAct(a, id)}>
                          {a.label}
                          <span className="sr-only"> for {r.name}</span>
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
