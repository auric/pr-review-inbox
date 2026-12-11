// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The run limits (docs/plans/review-v2/limits.md decision 3). Settings > App "Run limits" holds the limits that all runs share
// (ux-review S7). Settings, Task defaults keeps the task-only limits. Each valid change saves by itself (autosave.tsx). A field with a
// problem holds only its own value back. The server reads each value when a run starts. No limit can be off. A typed 0 is no valid
// number.
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { SettingsDto, SettingsInput } from "../../shared/dto";
import { type RunLimits as Limits, RUN_LIMIT_KEYS, RUN_LIMITS, type RunLimitKey, typedLimit } from "../../shared/task";
import { api } from "../api";
import { useMeta } from "../meta";
import { read, useSaveSettings } from "../shell/data";
import { SaveStatus, TYPING_MS, useSaver } from "./autosave";

// runner: the short runner name of the meta, such as the name of the CLI.
const FIELDS: Record<RunLimitKey, { label: string; unit: string; help: (runner: string) => string }> = {
  reviewMinutes: {
    label: "Run time limit",
    unit: "minutes",
    help: (r) => `${r} stops a review, Explain, Ask, Fix, interview, or plan run after this time.`,
  },
  interviewRounds: {
    label: "Interview rounds",
    unit: "rounds",
    help: (r) => `${r} can ask questions in this number of rounds before it writes the plan.`,
  },
  testFixTries: {
    label: "Test-fix tries",
    unit: "tries",
    help: (r) => `${r} tries to fix red tests this number of times. Then the task waits for you.`,
  },
  planTurns: { label: "Plan turns", unit: "turns", help: () => "The plan run stops after this number of turns." },
  runsAtOnce: {
    label: "Runs at once",
    unit: "runs",
    help: (r) =>
      `Reviews, Explain, Ask, Fix, and task steps share this number. Builds of 2 or more sub-tasks at once run beside it. A review, Fix, or reply holds its pull request alone. Questions and talks on one pull request run side by side. More runs use your ${r} usage faster.`,
  },
  sessionContextCap: {
    label: "Session context cap",
    unit: "tokens",
    help: (r) => `When the ${r} session of a task part has a larger context, its next run starts a new session.`,
  },
  sessionTurns: {
    label: "Session run turns",
    unit: "turns",
    help: (r) => `One ${r} run of a task part stops after this number of turns. The app continues it once by itself.`,
  },
};

// Reviews, Explain, Ask, Fix, and task steps use these. The other limits apply to task runs only.
export const SHARED_LIMITS: readonly RunLimitKey[] = ["reviewMinutes", "runsAtOnce"];
export const TASK_LIMITS: readonly RunLimitKey[] = RUN_LIMIT_KEYS.filter((k) => !SHARED_LIMITS.includes(k));
// docs/plans/settings-redesign.md section 2.3: these task limits sit in the closed fold "Advanced limits".
const ADVANCED_LIMITS: readonly RunLimitKey[] = ["planTurns", "sessionContextCap", "sessionTurns"];

const toDrafts = (l: Limits) => Object.fromEntries(RUN_LIMIT_KEYS.map((k) => [k, String(l[k])])) as Record<RunLimitKey, string>;

// shared: the Settings > App section with the shared limits. Else the task-only limits and the usage resume switch, as one part of
// Settings > Tasks. Each instance saves only its own keys, so a stale draft never overwrites a save of the other instance.
export function RunLimits({ settings, shared = false }: { settings: SettingsDto; shared?: boolean }) {
  const keys = shared ? SHARED_LIMITS : TASK_LIMITS;
  const titleId = shared ? "h-limits" : "limits-title";
  const qc = useQueryClient();
  const runner = useMeta().data?.runner.short ?? "";
  const [drafts, setDrafts] = useState(() => toDrafts(settings.runLimits));
  const limitOf = (k: RunLimitKey) => typedLimit(k, drafts[k]);
  const current = () => qc.getQueryData<SettingsDto>(["settings"]) ?? settings;
  const { state, saver } = useSaver(
    (): SettingsInput | null => {
      const s = current();
      const changed: Partial<Limits> = {};
      for (const k of keys) {
        const n = limitOf(k);
        if (n !== null && n !== s.runLimits[k]) changed[k] = n;
      }
      return Object.keys(changed).length ? { baseUrl: s.baseUrl ?? "", caFile: s.caFile ?? "", runLimits: changed } : null;
    },
    async (input: SettingsInput) => {
      qc.setQueryData(["settings"], await read<SettingsDto>(await api.api.settings.$put({ json: input })));
      // A new "Runs at once" frees or fills the run pool at once (spec.md section 6.26, AC-B191).
      void qc.invalidateQueries({ queryKey: ["runs", "slots"] });
    },
  );
  const bad = keys.some((k) => limitOf(k) === null);
  const folded = shared ? [] : ADVANCED_LIMITS;
  const foldBad = folded.some((k) => limitOf(k) === null);
  // ps5-plan.md section 4.3, AC-B372: the usage resume saves at once, apart from the limits above.
  const usage = useSaveSettings();
  const field = (k: RunLimitKey) => {
    const f = FIELDS[k];
    const { def, min, max } = RUN_LIMITS[k];
    const invalid = limitOf(k) === null;
    const id = `limit-${k}`;
    return (
      <Field key={k} data-invalid={invalid || undefined}>
        <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
        <div className="flex items-center gap-2">
          <Input
            id={id}
            name={k}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            step={1}
            className="h-[30px] w-24"
            aria-invalid={invalid || undefined}
            aria-describedby={`${id}-help${invalid ? ` ${id}-error` : ""}`}
            value={drafts[k]}
            onChange={(e) => {
              setDrafts((d) => ({ ...d, [k]: e.target.value }));
              saver.request(TYPING_MS);
            }}
            onBlur={() => void saver.flush()}
          />
          <span className="text-sm text-ink-2">{f.unit}</span>
        </div>
        <FieldDescription id={`${id}-help`}>
          {f.help(runner)} Default {def}. From {min} to {max}.
        </FieldDescription>
        {invalid && (
          <FieldError id={`${id}-error`}>
            Type a whole number from {min} to {max}.
          </FieldError>
        )}
      </Field>
    );
  };

  return (
    <Wrap shared={shared}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {shared ? (
          <h2 id={titleId} tabIndex={-1} className="m-0 scroll-mt-4 text-[15px] font-bold outline-none">
            Run limits
          </h2>
        ) : (
          <h3 id={titleId} className="m-0 text-sm font-semibold">
            Task run limits
          </h3>
        )}
        <SaveStatus
          id={shared ? "shared-limits-status" : "limits-status"}
          state={state}
          problem={bad ? "A marked limit is not saved. Fix it to save it." : null}
          saved="Saved. New runs use these limits."
          onRetry={() => saver.request(0)}
        />
      </div>
      {shared && <p className="m-0 -mt-2 text-xs text-muted-foreground">Reviews, Explain, Ask, Fix, and task steps share these limits.</p>}
      <FieldGroup role="group" aria-labelledby={titleId} className="gap-4">
        {keys.filter((k) => !folded.includes(k)).map(field)}
        {folded.length > 0 && (
          <details data-advanced-limits className="group">
            <summary className="rl-hit inline-flex max-w-full cursor-pointer items-baseline gap-1 rounded text-sm font-medium text-ink-2 hover:text-foreground">
              <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0 self-center" />
              Advanced limits
              {foldBad && <span className="min-w-0 truncate text-xs font-normal text-destructive">: a marked limit is not saved</span>}
            </summary>
            <div className="mt-3 grid gap-4 pl-5">{folded.map(field)}</div>
          </details>
        )}
        {!shared && (
          <Field orientation="horizontal">
            <Switch
              id="usage-resume"
              aria-describedby="usage-resume-help"
              checked={settings.usageResume}
              disabled={usage.isPending}
              onCheckedChange={(usageResume) =>
                usage.mutate({ baseUrl: settings.baseUrl ?? "", caFile: settings.caFile ?? "", usageResume })
              }
            />
            <FieldContent>
              <FieldLabel htmlFor="usage-resume">Resume by itself after a usage limit</FieldLabel>
              <FieldDescription id="usage-resume-help">
                Off by default. When on, a part waits for the reset time that {runner} reports, then goes on once. A second limit waits for
                your click.
              </FieldDescription>
              {usage.error && !(usage.error instanceof TypeError) && <FieldError>{usage.error.message}</FieldError>}
            </FieldContent>
          </Field>
        )}
      </FieldGroup>
    </Wrap>
  );
}

function Wrap({ shared, children }: { shared: boolean; children: ReactNode }) {
  return shared ? (
    <section aria-labelledby="h-limits" className="mt-6 grid max-w-[560px] gap-3 border-t pt-4">
      {children}
    </section>
  ) : (
    <div className="grid gap-3 border-t pt-4">{children}</div>
  );
}
