// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Review profiles settings (M4, BRIEF US9): name, note, prompt, Explain, Docs, turn cap, and the run setup, in the order of the review brief.
// Each change saves by itself (autosave.tsx). A field with a problem stays unsaved until the user fixes it.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronRight, CircleAlert, Copy, CopyPlus, Plus, RotateCcw, Sparkles, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldError, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import {
  type Effort,
  type McpConnectorDto,
  type McpPick,
  type McpServerDto,
  type McpToolDto,
  type McpToolSafety,
  type MetaDto,
  MODULE_IDS,
  type ModuleId,
  mcpToolSafety,
  type ProfileInput,
  type ReviewerMode,
  type SettingsDto,
  type SkillDto,
  VERIFIER_OUTCOMES,
  type VerifierOutcome,
  VOLUMES,
  type Volume,
} from "../../shared/dto";
import { verdictChip } from "../../shared/verdicts";
import { api } from "../api";
import { dialogKeys } from "../fix/CloneDialog";
import { useMeta, useSkills } from "../meta";
import { LANGUAGE_LABEL, MODULE_LABEL, MORE_CHECKS, SHOWN_CHECKS, setupText, VOLUME_LINE, VOLUME_NAME } from "../review/model";
import { trackerOf } from "../review/tasks";
import { read, useSettings } from "../shell/data";
import { Hint } from "../shell/Hint";
import { SaveStatus, TYPING_MS, useSaver } from "./autosave";
import { ImproveDialog } from "./ImproveDialog";
import {
  ADD_ID,
  ADVANCED_FIELDS,
  addSkills,
  advancedSummary,
  blockedText,
  type Change,
  COPY_WORDS,
  change,
  copiedText,
  copyTargets,
  type Draft,
  defaultChoice,
  type Edit,
  EFFORT_CHOICES,
  EXPERIMENTAL,
  editedOf,
  type Field,
  fieldWords,
  firstOpen,
  focusAfter,
  LIMITS,
  missingText,
  modelChoice,
  newerOf,
  OUTCOME_NAME,
  openAfter,
  type Part,
  pickView,
  problems,
  profileId,
  profileLabel,
  resetHint,
  rowSummary,
  type ShippedField,
  type Switch,
  sameAsMain,
  sameProfiles,
  selectAll,
  setTools,
  setupSummary,
  shippedBadge,
  shippedStatus,
  skillsPatch,
  switchesOf,
  tickAction,
  toDrafts,
  toggleServer,
  toggleSkill,
  toPayload,
  toProfiles,
  unmarkedListQuestion,
  unmarkedQuestion,
  updatesBadge,
  valueText,
  withVariant,
} from "./profiles";

// The TaskRules.tsx control styles.
const field = "grid min-w-0 gap-[3px] text-xs text-muted-foreground";
const control =
  "h-[30px] w-full min-w-0 rounded-md border border-input bg-pane px-2 text-sm text-foreground aria-invalid:border-destructive focus-visible:outline-offset-0 disabled:opacity-50";
const iconBtn =
  "inline-grid size-[30px] shrink-0 cursor-pointer place-items-center rounded-md border-0 bg-transparent text-ink-2 hover:bg-hover hover:text-foreground disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent";
// One row of the run setup: a label column and the controls. A narrow pane puts the label above.
const setupRow = "grid min-w-0 grid-cols-[8.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 @max-[559px]:grid-cols-1";
const setupLabel = "text-sm leading-[30px] text-ink-2 @max-[559px]:leading-normal";
// A label with the reset of its field after it.
const labelRow = "flex min-w-0 items-center gap-1";
// The pressed item of a ToggleGroup.
const pressed = "aria-pressed:bg-foreground aria-pressed:font-semibold aria-pressed:text-background";
// One choice of a segmented radio group.
const segment =
  "flex cursor-pointer items-center rounded-md px-2.5 py-0.5 text-sm text-ink-2 hover:text-foreground has-checked:bg-sel has-checked:font-semibold has-checked:text-foreground has-disabled:cursor-default has-disabled:opacity-50 has-focus-visible:outline-2 has-focus-visible:outline-ring";
// The reset of an edited field, tinted like the Edited badge. It takes no height in a label line. after: a 24 px wide hit area.
const resetBtn =
  "relative -my-0.5 inline-grid size-4 shrink-0 cursor-pointer place-items-center rounded-full border-0 bg-sel p-0 text-foreground after:absolute after:-inset-x-1 after:-inset-y-0.5 hover:bg-foreground hover:text-background disabled:cursor-default disabled:opacity-50 disabled:hover:bg-sel disabled:hover:text-foreground";

const RESET_ID = "profiles-reset";
const STATUS_ID = "profiles-status";
const FIELD_ORDER: Field[] = ["name", "note", "prompt", "model", "reviewerModel", "advisor", "verifierModel", "maxTurns"];
const EFFORT_NAME: Record<Effort, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const MODES: [ReviewerMode, string, (runner: string) => string][] = [
  ["auto", "Auto", (r) => `${r} uses reviewer agents only for a change of 1,200+ changed lines or 30+ files.`],
  ["always", "Always", (r) => `${r} splits the changed files across reviewer agents and merges their findings.`],
  ["off", "Off", () => "One agent reviews the whole change."],
];
// An alias as a menu item: opus reads as Opus.
const aliasName = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);
// More chips than this show as a count.
const MAX_CHIPS = 12;
// SKILL_INDEX_AFTER of src/server/review/skills.ts.
const INDEX_AFTER = 5;
// skillLines of src/server/review/catalog.ts.
const TICK_HINT = "A ticked skill is read when it applies to the change. Always use reads it first in every run.";
const TICK_FIRST = "skills-tick-first";

// The skills of the runner setup, by ID. undefined: the list is loading or failed.
type SkillList = Map<string, SkillDto> | undefined;
// The MCP servers of the runner setup, by name. undefined: the list is loading or failed.
type ServerList = Map<string, McpServerDto> | undefined;
// The remote connectors of the runner account, by ID. undefined: the list is loading, failed, or was not asked for.
type ConnectorList = Map<string, McpConnectorDto> | undefined;
// prefix: the start of each connector ID, from meta. undefined: meta is loading.
// A failed list: the reason and Check again. null: the list loads or loaded.
type ListFailure = { message: string; checking: boolean; retry: () => void } | null;
type Lists = {
  skills: SkillList;
  skillsFailed: ListFailure;
  servers: ServerList;
  serversFailed: ListFailure;
  connectors: ConnectorList;
  prefix: string | undefined;
};

const byName = <T extends { name: string }>(l: T[]) => new Map(l.map((s) => [s.name, s]));

// Connector plan D6 (docs/plans/review-v2): each listing starts the runner for some seconds. Only an open MCP dialog, a connector pick
// outside the file list, or Check again starts one. Each row brings its tools, so a picked connector starts no second listing.
function useConnectors(enabled: boolean) {
  return useQuery({
    queryKey: ["mcp-connectors"],
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    // A failed listing has no data, so it is stale also with this staleTime.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async () => read<McpConnectorDto[]>(await api.api["mcp-connectors"].$post()),
    select: byName,
  });
}

async function putSettings(input: Parameters<typeof api.api.settings.$put>[0]["json"]) {
  return read<SettingsDto>(await api.api.settings.$put({ json: input }));
}

const failureOf = (q: { isError: boolean; error: Error | null; isFetching: boolean; refetch: () => unknown }): ListFailure =>
  q.isError ? { message: q.error?.message ?? "", checking: q.isFetching, retry: () => void q.refetch() } : null;

function ListFailed({ what, failed }: { what: string; failed: NonNullable<ListFailure> }) {
  return (
    <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
      <p role="alert" className="m-0 mr-auto min-w-0 text-sm text-destructive">
        Could not list the {what}. {failed.message}
      </p>
      <Button
        variant="outline"
        size="xs"
        disabled={failed.checking}
        focusableWhenDisabled
        className="aria-disabled:cursor-default aria-disabled:opacity-50"
        onClick={failed.retry}
      >
        Check again<span className="sr-only"> {what}</span>
      </Button>
    </div>
  );
}

// target: the profile that "Edit profile…" opened. n changes on each request, so the same profile can be asked again.
export function ReviewProfiles({ settings, target }: { settings: SettingsDto; target?: { id: string; n: number } | null }) {
  const qc = useQueryClient();
  const skills = useSkills();
  const servers = useQuery({
    queryKey: ["mcp-servers"],
    queryFn: async () => read<McpServerDto[]>(await api.api["mcp-servers"].$get()),
    select: byName,
  });
  const meta = useMeta().data;
  const runner = meta?.runner.short ?? "";
  const [drafts, setDrafts] = useState(() => toDrafts(settings.profiles));
  const files = servers.data;
  const prefix = meta?.runner.connectors.prefix;
  const connectors = useConnectors(
    !!files && !!prefix && drafts.some((d) => d.mcp.some((m) => m.server.startsWith(prefix) && !files.has(m.server))),
  );
  const lists: Lists = {
    skills: skills.data,
    skillsFailed: failureOf(skills),
    servers: files,
    serversFailed: failureOf(servers),
    connectors: connectors.data,
    prefix,
  };
  // The newest drafts. Event handlers set it before the render, so a save in the same handler sends the change.
  const list = useRef(drafts);
  // The key of the one open profile. A closed profile mounts no editor.
  const [open, setOpen] = useState(() => firstOpen(drafts, target?.id));
  // A new target opens its profile in the same render, so the layout effect below finds its name field.
  const [shown, setShown] = useState(target);
  if (target !== shown) {
    setShown(target);
    const d = target && drafts.find((x) => x.id === target.id);
    if (d) setOpen(d.key);
  }
  const [focus, setFocus] = useState<{ id: string; select?: boolean } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const removeFocus = useRef<string | null>(null);
  const [copying, setCopying] = useState<number | null>(null);
  // The status text of the save that a copy started. The next change clears it.
  const [copied, setCopied] = useState<string | null>(null);
  // The key of the draft in the Improve prompt dialog.
  const [improving, setImproving] = useState<number | null>(null);
  // The draft key and the field of the shipped value dialog.
  const [viewing, setViewing] = useState<{ key: number; field: ShippedField } | null>(null);
  const live = useSettings().data ?? settings;
  const shippedOf = (id: string) => live.shippedProfiles.find((p) => p.id === id);

  // The cache holds the newest saved settings, also after a save in another section.
  const current = () => qc.getQueryData<SettingsDto>(["settings"]) ?? settings;
  const onSaved = (dto: SettingsDto) => {
    qc.setQueryData(["settings"], dto);
    // Meta never goes stale by itself. The Review button and the brief read the profiles from it.
    void qc.invalidateQueries({ queryKey: ["meta"] });
    // The server gives the first profile for a brief whose profile is gone.
    void qc.invalidateQueries({ queryKey: ["brief"] });
  };
  const { state, saver } = useSaver(
    () => {
      const saved = current().profiles;
      const payload = toPayload(list.current, saved);
      return sameProfiles(payload, saved) ? null : payload;
    },
    async (profiles: ProfileInput[]) => {
      const s = current();
      onSaved(await putSettings({ baseUrl: s.baseUrl ?? "", caFile: s.caFile ?? "", profiles }));
    },
  );

  // A reload drops a change that waits or is on its way. The browser asks first.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (!saver.busy()) return;
      void saver.flush();
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saver]);

  // Focus moves after the list renders with the change.
  useEffect(() => {
    if (!focus) return;
    const el = document.getElementById(focus.id);
    el?.focus();
    if (focus.select && el instanceof HTMLInputElement) el.select();
    setFocus(null);
  }, [focus]);

  // "Edit profile…" opens the settings at this profile.
  useLayoutEffect(() => {
    if (!target) return;
    const i = list.current.findIndex((d) => d.id === target.id);
    if (i < 0) return;
    document.getElementById(profileId(i, "row"))?.scrollIntoView({ block: "start" });
    document.getElementById(profileId(i, "name"))?.focus({ preventScroll: true });
  }, [target]);

  // delay: 0 for a toggle, a select, or a list change; TYPING_MS for a key in a text field.
  const apply = (c: Change, delay = 0) => {
    const next = change(list.current, c);
    if (next === list.current) return;
    list.current = next;
    setDrafts(next);
    setOpen((o) => openAfter(c, next, o));
    setCopied(null);
    if (c.act === "add" || c.act === "duplicate") setFocus({ id: focusAfter(c, next.length) as string, select: true });
    else if (c.act === "move") setFocus({ id: focusAfter(c, next.length) as string });
    saver.request(delay);
  };

  const askRemove = (i: number) => {
    removeFocus.current = null;
    setRemoving(i);
  };
  const remove = (i: number) => {
    const c: Change = { act: "remove", i };
    removeFocus.current = focusAfter(c, list.current.length - 1);
    setRemoving(null);
    apply(c);
  };

  // One change, so the copy goes out in one request.
  const copy = (i: number) => {
    const n = copyTargets(list.current, i).length;
    const label = profileLabel(list.current[i] as Draft, i);
    setCopying(null);
    apply({ act: "copy", i });
    setCopied(copiedText(label, n));
  };

  // Apply in the Improve prompt dialog: an edit of the prompt, saved at once.
  const applyProposal = (prompt: string) => {
    const i = list.current.findIndex((d) => d.key === improving);
    setImproving(null);
    if (i >= 0) apply({ act: "edit", i, patch: { prompt } });
  };

  const reset = async () => {
    saver.cancel();
    await saver.flush();
    setResetting(true);
    setResetError(null);
    setCopied(null);
    try {
      const s = current();
      const dto = await putSettings({ baseUrl: s.baseUrl ?? "", caFile: s.caFile ?? "", profiles: null });
      onSaved(dto);
      list.current = toDrafts(dto.profiles);
      setDrafts(list.current);
      setOpen(firstOpen(list.current, null));
      setConfirm(false);
      setFocus({ id: RESET_ID });
    } catch (e) {
      setResetError((e as Error).message);
    } finally {
      setResetting(false);
    }
  };

  const cancelReset = () => {
    setConfirm(false);
    setFocus({ id: RESET_ID });
  };

  // An open editor above the header closes too, so the header can leave the view.
  const toggle = (key: number, i: number) => {
    flushSync(() => setOpen((o) => (o === key ? null : key)));
    document.getElementById(profileId(i, "open"))?.scrollIntoView({ block: "nearest" });
  };

  const invalid = drafts.some((d) => Object.keys(problems(d)).length > 0);
  const gone = removing === null ? undefined : drafts[removing];
  const source = copying === null ? undefined : drafts[copying];
  const targets = copying === null ? [] : copyTargets(drafts, copying);
  const improveAt = drafts.findIndex((d) => d.key === improving);
  const viewAt = viewing === null ? -1 : drafts.findIndex((d) => d.key === viewing.key);
  const viewed = drafts[viewAt];
  const viewedShipped = viewed && shippedOf(viewed.id);
  const resetViewed = () => {
    if (!viewing || !viewedShipped) return;
    setViewing(null);
    apply({ act: "reset", i: viewAt, field: viewing.field, shipped: viewedShipped });
  };
  return (
    <section aria-labelledby="h-profiles" className="mt-6 grid max-w-[86ch] gap-3 border-t pt-4">
      {/* The save state stays in view while the list scrolls. -top-[18px] cancels the top padding of the Settings scroll pane. */}
      <div className="sticky -top-[18px] z-[1] -mt-2 grid gap-0.5 border-b bg-pane pt-2 pb-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="h-profiles" tabIndex={-1} className="m-0 scroll-mt-4 text-[15px] font-bold outline-none">
            Review profiles
          </h2>
          <SaveStatus
            id={STATUS_ID}
            state={state}
            problem={invalid ? "A marked field is not saved. Fix it to save it." : null}
            saved={copied ?? "Saved. New runs use these profiles."}
            onRetry={() => saver.request(0)}
          />
        </div>
      </div>
      <p className="m-0 max-w-[72ch] text-sm text-ink-2">
        Each profile tells {runner} what to check and how to run. Explain, Fix, reply drafts, and task steps also run with a profile. The
        review brief lists the profiles in this order. A run keeps the profile name it started with.
      </p>
      <fieldset disabled={resetting} className="min-w-0">
        <ol aria-label="Review profiles" className="m-0 list-none p-0">
          {drafts.map((d, i) => (
            <ProfileRow
              key={d.key}
              d={d}
              i={i}
              count={drafts.length}
              open={d.key === open}
              onToggle={() => toggle(d.key, i)}
              lists={lists}
              onChange={apply}
              onBlur={() => void saver.flush()}
              onRemove={askRemove}
              onCopy={setCopying}
              onImprove={(j) => setImproving(list.current[j]?.key ?? null)}
              shipped={shippedOf(d.id)}
              newer={live.profileEdits[d.id]?.newer ?? []}
              onView={(field) => setViewing({ key: d.key, field })}
            />
          ))}
        </ol>
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          id={ADD_ID}
          variant="outline"
          size="sm"
          disabled={drafts.length >= LIMITS.profiles || resetting}
          onClick={() => apply({ act: "add" })}
        >
          <Plus data-icon="inline-start" />
          Add profile
        </Button>
        <Button
          id={RESET_ID}
          variant="ghost"
          size="sm"
          className="ml-auto text-ink-2"
          aria-expanded={confirm}
          disabled={resetting}
          onClick={() => setConfirm(true)}
        >
          <RotateCcw data-icon="inline-start" />
          Reset to shipped profiles
        </Button>
      </div>
      {confirm && <ResetConfirm pending={resetting} onReset={() => void reset()} onCancel={cancelReset} />}
      {resetError && <FieldError>{resetError}</FieldError>}
      <Dialog open={removing !== null} onOpenChange={(on) => !on && setRemoving(null)}>
        <DialogContent
          className="sm:max-w-[440px]"
          finalFocus={() => (removeFocus.current && document.getElementById(removeFocus.current)) || true}
          onKeyDown={dialogKeys(() => setRemoving(null))}
        >
          {gone && removing !== null && (
            <>
              <DialogHeader>
                <DialogTitle>Remove {profileLabel(gone, removing)}?</DialogTitle>
                <DialogDescription>
                  Finished runs keep their results and the profile name. A review brief that uses this profile switches to the first
                  profile.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setRemoving(null)}>
                  Cancel
                </Button>
                <Button variant="destructive" onClick={() => remove(removing)}>
                  Remove profile
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={copying !== null} onOpenChange={(on) => !on && setCopying(null)}>
        <DialogContent
          className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col sm:max-w-[480px]"
          onKeyDown={dialogKeys(() => setCopying(null))}
        >
          {source && copying !== null && (
            <>
              <DialogHeader>
                <DialogTitle>
                  Copy {COPY_WORDS} of {profileLabel(source, copying)}?
                </DialogTitle>
                <DialogDescription>
                  {targets.length
                    ? `${setupSummary(source, profileLabel(source, copying))} Each profile in the list gets the same choices, with the Always use marks and the tools. This replaces its current choices.`
                    : `The other profiles already have ${COPY_WORDS} of this profile.`}
                </DialogDescription>
              </DialogHeader>
              {targets.length > 0 && (
                <ul
                  aria-label="Profiles that change"
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region needs keyboard focus.
                  tabIndex={0}
                  className="m-0 min-h-0 flex-1 list-disc overflow-auto rounded-sm pl-5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {targets.map((j) => (
                    <li key={drafts[j]?.key}>{profileLabel(drafts[j] as Draft, j)}</li>
                  ))}
                </ul>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={() => setCopying(null)}>
                  {targets.length ? "Cancel" : "Close"}
                </Button>
                {targets.length > 0 && (
                  <Button onClick={() => copy(copying)}>
                    Copy to {targets.length} {targets.length === 1 ? "profile" : "profiles"}
                  </Button>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      <ImproveDialog
        draft={drafts[improveAt] ?? null}
        label={improveAt < 0 ? "" : profileLabel(drafts[improveAt] as Draft, improveAt)}
        onApply={applyProposal}
        onClose={() => setImproving(null)}
      />
      <Dialog open={!!(viewing && viewed && viewedShipped)} onOpenChange={(on) => !on && setViewing(null)}>
        <DialogContent className="sm:max-w-[640px]" onKeyDown={dialogKeys(() => setViewing(null))}>
          {viewing && viewed && viewedShipped && (
            <>
              <DialogHeader>
                <DialogTitle>
                  Shipped {fieldWords(viewing.field)} of {viewedShipped.name}
                </DialogTitle>
                <DialogDescription>
                  A newer shipped version exists. Your edit stays until you reset it. The other fields already get each shipped update.
                </DialogDescription>
              </DialogHeader>
              <ValueBlock title="Shipped version" text={shownValue(viewing.field, viewedShipped)} />
              <ValueBlock title="Your version" text={shownValue(viewing.field, toProfiles([viewed])[0] as ProfileInput)} />
              <DialogFooter>
                <Button variant="outline" onClick={() => setViewing(null)}>
                  Keep my version
                </Button>
                <Button onClick={resetViewed}>
                  <RotateCcw data-icon="inline-start" />
                  Reset to shipped
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ResetConfirm({ pending, onReset, onCancel }: { pending: boolean; onReset: () => void; onCancel: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => cancel.current?.focus(), []);
  return (
    // Esc closes the settings everywhere else. Here it closes only the question.
    <fieldset
      aria-labelledby="profiles-reset-q"
      className="grid min-w-0 gap-2.5 rounded-lg bg-pane-2 p-3"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onCancel();
      }}
    >
      <p id="profiles-reset-q" className="m-0 text-sm">
        Replace all profiles with the shipped profiles? Your own profiles and prompt changes are lost.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" size="sm" disabled={pending} onClick={onReset}>
          {pending ? "Resetting…" : "Reset profiles"}
        </Button>
        <Button ref={cancel} variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}

const shownValue = (f: ShippedField, p: ProfileInput) =>
  valueText(f, p, { module: (m) => MODULE_LABEL[m as ModuleId] ?? m, volume: (v) => VOLUME_NAME[v as Volume] ?? v });

function ValueBlock({ title, text }: { title: string; text: string }) {
  return (
    <div className="grid min-w-0 gap-1">
      <p className="m-0 text-xs font-semibold text-muted-foreground">{title}</p>
      <pre className="m-0 max-h-56 overflow-auto rounded-md bg-pane-2 p-2 font-sans text-sm whitespace-pre-wrap">{text}</pre>
    </div>
  );
}

// settings-redesign.md 3.5: the shipped status at the top of an open profile. The reset of each edited field is next to its control
// (FieldReset). newer: the edited fields with a newer shipped value. Each one opens the shipped value dialog.
function StatusLine({ p, newer }: { p: RowProps; newer: ShippedField[] }) {
  const { i, edited = null } = p;
  return (
    <p
      id={profileId(i, "status")}
      className="col-span-full m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
    >
      <span>{shippedStatus(edited, newer)}</span>
      {newer.map((f) => (
        <Button key={f} variant="link" size="sm" className="h-auto px-0 text-xs" aria-haspopup="dialog" onClick={() => p.onView(f)}>
          See the changes
          {newer.length > 1 ? ` to the ${fieldWords(f)}` : <span className="sr-only"> to the {fieldWords(f)}</span>}
          <span className="sr-only"> of profile {i + 1}</span>
        </Button>
      ))}
    </p>
  );
}

// The reset of one control of a shipped profile. fields: the shipped fields that the control sets, reset in this order.
// focus: a selector of the control. It gets the focus after the reset, because the button goes away. A control without an edit
// keeps an empty slot, so nothing moves when the button shows. A user profile has no reset: it keeps no link to its source.
function FieldReset({ p, fields, focus }: { p: RowProps; fields: ShippedField[]; focus: string }) {
  const { i, shipped, edited } = p;
  if (!shipped || !edited) return null;
  const on = fields.filter((f) => edited.includes(f));
  if (!on.length) return <span aria-hidden className="size-4 shrink-0" />;
  const f = fields[0] as ShippedField;
  return (
    <Hint label={resetHint(shownValue(f, shipped))}>
      <button
        type="button"
        data-reset={f}
        className={resetBtn}
        aria-label={`Reset ${fieldWords(f)} of profile ${i + 1} to the shipped value`}
        onClick={() => {
          for (const field of on) p.onChange({ act: "reset", i, field, shipped });
          requestAnimationFrame(() => document.querySelector<HTMLElement>(focus)?.focus());
        }}
      >
        <RotateCcw aria-hidden className="size-[11px]" strokeWidth={2.5} />
      </button>
    </Hint>
  );
}

// A checkbox with its label and one line of help.
function Toggle(props: {
  id: string;
  label: ReactNode;
  help: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  reset?: ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-px">
      <div className={labelRow}>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            id={props.id}
            aria-describedby={`${props.id}-help`}
            className="size-4 shrink-0 accent-primary"
            checked={props.checked}
            disabled={props.disabled}
            onChange={(e) => props.onChange(e.target.checked)}
          />
          <span>{props.label}</span>
        </label>
        {props.reset}
      </div>
      <span id={`${props.id}-help`} className="pl-6 text-xs text-muted-foreground">
        {props.help}
      </span>
    </div>
  );
}

type RowProps = {
  d: Draft;
  i: number;
  count: number;
  open: boolean;
  onToggle: () => void;
  lists: Lists;
  onChange: (c: Change, delay?: number) => void;
  onBlur: () => void;
  onRemove: (i: number) => void;
  onCopy: (i: number) => void;
  onImprove: (i: number) => void;
  // The current shipped profile of the same ID. undefined: a user profile.
  shipped: ProfileInput | undefined;
  // The edited fields whose shipped value changed after the saved edit.
  newer: string[];
  onView: (field: ShippedField) => void;
  // ProfileRow sets it: the fields that differ from the shipped profile. null: a user profile.
  edited?: ShippedField[] | null;
};

// notFound: the picked skills and MCP servers that the runner setup lacks. gaps: the other picked servers that runs go on without.
function missingOf(d: Draft, { skills, servers, connectors, prefix }: Lists) {
  const views = d.mcp.map((m) => pickView(m.server, servers, connectors, prefix));
  return {
    notFound: [
      ...(skills ? d.skills.filter((id) => !skills.has(id)) : []),
      ...views.filter((v) => v.gap === "not found").map((v) => v.label),
    ],
    gaps: views.filter((v) => v.gap && v.gap !== "not found").map((v) => `${v.label} (${v.gap})`),
  };
}

// settings-redesign.md 3.1: the header stays for every profile. Only the open profile mounts its editor. The header is a button, not
// a summary, because the row buttons sit next to it.
function ProfileRow(rowProps: RowProps) {
  const { d, i, count, open, shipped, onChange } = rowProps;
  const edited = shipped ? editedOf(d, shipped) : null;
  const props: RowProps = { ...rowProps, edited };
  const updates = updatesBadge(newerOf(edited, rowProps.newer));
  const label = profileLabel(d, i);
  const badges = profileId(i, "badges");
  const about = profileId(i, "about");
  return (
    <li id={profileId(i, "row")} className="scroll-mt-16 border-b">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2">
        <button
          type="button"
          id={profileId(i, "open")}
          aria-expanded={open}
          aria-controls={open ? profileId(i, "editor") : undefined}
          aria-describedby={open ? badges : `${badges} ${about}`}
          className="flex min-h-8 min-w-0 flex-1 cursor-pointer scroll-mt-16 items-center gap-1.5 rounded-md border-0 bg-transparent px-1 text-left text-sm font-semibold text-foreground hover:bg-hover"
          onClick={rowProps.onToggle}
        >
          <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0 text-ink-2" />
          <span className="truncate">{label}</span>
          <span className="sr-only"> (profile {i + 1})</span>
        </button>
        <span id={badges} className="flex shrink-0 items-center gap-1">
          {/* The spaces separate the words in the accessible description. A flex box does not show them. */}
          <Badge variant="outline">{d.explain ? "Explain" : "Review"}</Badge> <Badge variant="secondary">{shippedBadge(edited)}</Badge>
          {updates && (
            <>
              {" "}
              <Badge>{updates}</Badge>
            </>
          )}
        </span>
        <span className="flex shrink-0 gap-0.5">
          <Hint label="Move up">
            <button
              type="button"
              id={profileId(i, "up")}
              className={iconBtn}
              aria-label={`Move ${label} up`}
              disabled={i === 0}
              onClick={() => onChange({ act: "move", i, d: -1 })}
            >
              <ArrowUp aria-hidden className="size-[15px]" />
            </button>
          </Hint>
          <Hint label="Move down">
            <button
              type="button"
              id={profileId(i, "down")}
              className={iconBtn}
              aria-label={`Move ${label} down`}
              disabled={i === count - 1}
              onClick={() => onChange({ act: "move", i, d: 1 })}
            >
              <ArrowDown aria-hidden className="size-[15px]" />
            </button>
          </Hint>
          <Hint label="Duplicate">
            <button
              type="button"
              id={profileId(i, "duplicate")}
              className={iconBtn}
              aria-label={`Duplicate ${label}`}
              disabled={count >= LIMITS.profiles}
              onClick={() => onChange({ act: "duplicate", i })}
            >
              <CopyPlus aria-hidden className="size-[15px]" />
            </button>
          </Hint>
          <Hint label="Remove">
            <button
              type="button"
              id={profileId(i, "remove")}
              className={iconBtn}
              aria-label={`Remove ${label}`}
              aria-haspopup="dialog"
              disabled={count <= 1}
              onClick={() => props.onRemove(i)}
            >
              <X aria-hidden className="size-[15px]" />
            </button>
          </Hint>
        </span>
      </div>
      {open ? <ProfileEditor {...props} /> : <ClosedLine {...props} />}
    </li>
  );
}

// The line of a closed profile: the note, the summary, and each problem that the closed editor hides.
function ClosedLine(props: RowProps) {
  const { d, i } = props;
  const defaults = useMeta().data?.runner.defaults ?? null;
  const model = d.model.trim();
  const setup = setupText(
    { model: model || null, effort: d.effort || null, effortDefault: defaults?.effort[model] ?? null, effortNow: false, status: "running" },
    defaults,
  );
  const { notFound, gaps } = missingOf(d, props.lists);
  const missing = missingText(notFound, gaps);
  const note = d.note.trim();
  return (
    <div id={profileId(i, "about")} className="-mt-1 grid min-w-0 gap-0.5 pb-2.5 pl-[25px] text-xs text-muted-foreground">
      {/* The space separates the note and the summary in the accessible description. A grid does not show it. */}
      {note && <p className="m-0 text-ink-2">{note}</p>} <p className="m-0">{rowSummary(d, setup)}</p>
      {Object.keys(problems(d)).length > 0 && warn("A marked field is not saved.")}
      {missing && warn(missing)}
    </div>
  );
}

// settings-redesign.md 3.2: one group of the open profile. The hidden suffix keeps each accessible name unique.
function Group(props: { i: number; id?: string; title: string; help?: ReactNode; children: ReactNode }) {
  return (
    <FieldSet className="col-span-full min-w-0 gap-2.5 pt-1">
      <FieldLegend id={props.id} variant="label" className="mb-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {props.title}
        <span className="sr-only"> of profile {props.i + 1}</span>
      </FieldLegend>
      {props.help && <p className="m-0 -mt-1.5 text-xs text-muted-foreground">{props.help}</p>}
      {props.children}
    </FieldSet>
  );
}

// settings-redesign.md 3.6: a row of the SWITCHES table. The row shows the verdict chip. The full help is in a tooltip and in the
// accessible description.
export function SwitchToggle({ s, p }: { s: Switch; p: Pick<RowProps, "d" | "i" | "onChange"> }) {
  const [v, label, help] = s;
  const { d, i, onChange } = p;
  const id = profileId(i, v);
  const blocked = blockedText(v, d.variants);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <Hint label={help}>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            id={id}
            aria-describedby={blocked ? `${id}-blocked ${id}-help` : `${id}-help`}
            className="size-4 shrink-0 accent-primary"
            checked={d.variants.includes(v)}
            onChange={(e) => onChange({ act: "edit", i, patch: { variants: withVariant(d.variants, v, e.target.checked) } })}
          />
          <span>
            {label}
            <span className="sr-only"> of profile {i + 1}</span>
          </span>
        </label>
      </Hint>
      {/* The help below holds the same words, so the chip stays out of the accessibility tree. */}
      <Badge variant="outline" aria-hidden>
        {verdictChip(v)}
      </Badge>
      <span id={`${id}-help`} className="sr-only">
        {help}
      </span>
      {blocked && (
        <p id={`${id}-blocked`} className="m-0 basis-full pl-6 text-xs text-muted-foreground">
          {blocked}
        </p>
      )}
    </div>
  );
}

function ProfileEditor(props: RowProps) {
  const { d, i, onChange, onBlur } = props;
  const reset = (f: ShippedField, part: Part) => <FieldReset p={props} fields={[f]} focus={`#${profileId(i, part)}`} />;
  const found = problems(d);
  const of = <span className="sr-only"> of profile {i + 1}</span>;
  const edit = (patch: Edit) => onChange({ act: "edit", i, patch });
  const type = (patch: Edit) => onChange({ act: "edit", i, patch }, TYPING_MS);
  const meta = useMeta().data;
  const tracker = (meta && trackerOf(meta))?.name ?? "";
  const invalid = (f: Field) => ({
    "aria-invalid": !!found[f],
    "aria-describedby": found[f] ? profileId(i, `${f}-error`) : undefined,
  });
  const errors = FIELD_ORDER.filter((f) => found[f]);
  const kind = profileId(i, "kind");
  return (
    <div
      id={profileId(i, "editor")}
      className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)] items-end gap-x-3 gap-y-2.5 pb-3.5 pl-[25px] @max-[559px]:grid-cols-1 @max-[559px]:pl-0"
    >
      <StatusLine p={props} newer={newerOf(props.edited ?? null, props.newer)} />
      <div className={field}>
        <span className={labelRow}>
          <label htmlFor={profileId(i, "name")}>Name{of}</label>
          {reset("name", "name")}
        </span>
        <input
          id={profileId(i, "name")}
          className={cn(control, "font-semibold")}
          value={d.name}
          autoComplete="off"
          onChange={(e) => type({ name: e.target.value })}
          onBlur={onBlur}
          {...invalid("name")}
        />
      </div>
      <div className={field}>
        <span className={labelRow}>
          <label htmlFor={profileId(i, "note")}>Note{of}</label>
          {reset("note", "note")}
        </span>
        <input
          id={profileId(i, "note")}
          className={control}
          value={d.note}
          autoComplete="off"
          placeholder="Shown in the review brief…"
          onChange={(e) => type({ note: e.target.value })}
          onBlur={onBlur}
          {...invalid("note")}
        />
      </div>
      <div className={cn(field, "col-span-full")}>
        <span className={labelRow}>
          <span id={kind}>Kind{of}</span>
          <FieldReset p={props} fields={["explain"]} focus={`#${profileId(i, "explain")} [aria-pressed="true"]`} />
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <ToggleGroup
            id={profileId(i, "explain")}
            aria-labelledby={kind}
            aria-describedby={`${kind}-help`}
            variant="outline"
            size="sm"
            spacing={0}
            value={[d.explain ? "explain" : "review"]}
            onValueChange={(v) => v[0] && edit({ explain: v[0] === "explain" })}
          >
            <ToggleGroupItem value="review" className={pressed}>
              Review
            </ToggleGroupItem>
            <ToggleGroupItem value="explain" className={pressed}>
              Explain
            </ToggleGroupItem>
          </ToggleGroup>
          <span id={`${kind}-help`}>Review gives findings. Explain gives a walkthrough and no findings.</span>
        </div>
      </div>
      <Group i={i} title="What to check">
        <div className={field}>
          <span className={labelRow}>
            <label htmlFor={profileId(i, "prompt")}>Prompt{of}</label>
            {reset("prompt", "prompt")}
          </span>
          <textarea
            id={profileId(i, "prompt")}
            className={cn(control, "h-auto max-h-72 min-h-[4.5rem] resize-y py-1.5 leading-normal field-sizing-content")}
            value={d.prompt}
            placeholder="What this profile checks, in plain words…"
            onChange={(e) => type({ prompt: e.target.value })}
            onBlur={onBlur}
            {...invalid("prompt")}
          />
        </div>
        <div className="-mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Button
            id={profileId(i, "improve")}
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            aria-describedby={`${profileId(i, "improve")}-help`}
            onClick={() => {
              onBlur();
              props.onImprove(i);
            }}
          >
            <Sparkles data-icon="inline-start" />
            Improve prompt…<span className="sr-only"> of profile {i + 1}</span>
          </Button>
          <span id={`${profileId(i, "improve")}-help`} className="text-xs text-muted-foreground">
            Proposes a clearer prompt. You see the changes before you apply them.
          </span>
        </div>
        {!d.explain && <ChecksField {...props} />}
      </Group>
      <Group i={i} id={profileId(i, "reads")} title="What the review reads">
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          <Toggle
            id={profileId(i, "docs")}
            label={<>Public documentation{of}</>}
            help="Checks library and API facts in public documentation."
            checked={d.docs}
            onChange={(docs) => edit({ docs })}
            reset={reset("docs", "docs")}
          />
          <Toggle
            id={profileId(i, "family")}
            label={
              <>
                Include the {tracker} parent and sub-tasks{of}
              </>
            }
            help="Adds the parent and the sub-tasks of the fetched issue to the task text."
            checked={d.jiraFamily}
            onChange={(jiraFamily) => edit({ jiraFamily })}
            reset={reset("jiraFamily", "family")}
          />
          <Toggle
            id={profileId(i, "wait")}
            label={
              <>
                Wait for the {tracker} task{of}
              </>
            }
            help="A PR run waits up to 100 s for the text of each task key and tries again after errors. A stored copy counts. Without the text, the run stops. Skip a key that is no task on its chip."
            checked={d.waitJira}
            onChange={(waitJira) => edit({ waitJira })}
            reset={reset("waitJira", "wait")}
          />
        </div>
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          {switchesOf("context").map((s) => (
            <SwitchToggle key={s[0]} s={s} p={props} />
          ))}
        </div>
        <SkillsField {...props} />
        <McpField {...props} />
      </Group>
      <RunSetup {...props} found={found} />
      <div className="col-span-full flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Button
          id={profileId(i, "copy")}
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          aria-describedby={`${profileId(i, "copy")}-help`}
          disabled={props.count <= 1}
          onClick={() => props.onCopy(i)}
        >
          <Copy data-icon="inline-start" />
          Copy tools and switches to other profiles…<span className="sr-only"> from profile {i + 1}</span>
        </Button>
        <span id={`${profileId(i, "copy")}-help`} className="text-xs text-muted-foreground">
          Copies {COPY_WORDS} of this profile.
        </span>
      </div>
      {errors.length > 0 && (
        <div className="col-span-full grid gap-1">
          {errors.map((f) => (
            <p key={f} id={profileId(i, `${f}-error`)} className="m-0 flex items-start gap-[5px] text-xs text-destructive">
              <CircleAlert aria-hidden className="mt-px size-[15px] shrink-0" />
              <span>{found[f]}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

// ux-review S6: the rarely changed controls of a profile. The fold starts closed. Only typing in the open fold makes a field
// invalid, so a closed fold names the problem in its summary instead of opening by itself.
function Advanced(props: RowProps & { found: ReturnType<typeof problems>; children: ReactNode }) {
  const { d, i, found } = props;
  const broken = ADVANCED_FIELDS.some((f) => found[f]);
  return (
    <details id={profileId(i, "advanced")} className="group">
      <summary className="rl-hit inline-flex max-w-full cursor-pointer items-baseline gap-1 rounded text-sm font-medium text-ink-2 hover:text-foreground">
        <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0 self-center" />
        Advanced<span className="sr-only"> of profile {i + 1}</span>
        <span className={cn("min-w-0 truncate text-xs font-normal", broken ? "text-destructive" : "text-muted-foreground")}>
          : {broken ? "a marked field is not saved" : advancedSummary(d)}
        </span>
      </summary>
      <div className="mt-2 grid min-w-0 gap-3 pl-5">{props.children}</div>
    </details>
  );
}

// The opt-in variants without a proven gain. The fold starts closed, and its summary counts the switches that are on.
function Experimental(props: RowProps) {
  const { d, i } = props;
  const on = EXPERIMENTAL.filter(([v]) => d.variants.includes(v)).length;
  return (
    <details id={profileId(i, "experimental")} className="group">
      <summary className="rl-hit inline-flex cursor-pointer items-center gap-1 rounded text-sm font-medium text-ink-2 hover:text-foreground">
        <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0" />
        Experimental{on ? ` (${on} on)` : ""}
        <span className="sr-only"> of profile {i + 1}</span>
      </summary>
      <p className="m-0 mt-1 pl-5 text-xs text-muted-foreground">No switch here has a proven gain. Each chip shows the measured result.</p>
      <div className="mt-2 grid gap-1.5 pl-5">
        {EXPERIMENTAL.map((s) => (
          <SwitchToggle key={s[0]} s={s} p={props} />
        ))}
      </div>
    </details>
  );
}

// docs/plans/review-v2/spec.md sections 1.2 to 1.4: the check sections of the review prompt and the volume of the Drafts list. The
// review brief shows the same choices, in the same groups (settings-redesign.md 3.2).
function ChecksField(props: RowProps) {
  const { d, i, onChange } = props;
  const edit = (patch: Edit) => onChange({ act: "edit", i, patch });
  const of = <span className="sr-only"> of profile {i + 1}</span>;
  const head = profileId(i, "checks");
  const toggle = (id: ModuleId, on: boolean) => edit({ modules: MODULE_IDS.filter((m) => (m === id ? on : d.modules.includes(m))) });
  const box = (m: ModuleId) => (
    <label key={m} className="flex min-h-6 cursor-pointer items-center gap-2 text-sm text-foreground">
      <input
        type="checkbox"
        id={`${head}-${m}`}
        className="size-4 shrink-0 accent-primary"
        checked={d.modules.includes(m)}
        onChange={(e) => toggle(m, e.target.checked)}
      />
      <span>
        {MODULE_LABEL[m]}
        {of}
      </span>
    </label>
  );
  const more = MORE_CHECKS.filter((m) => d.modules.includes(m)).length + (d.languageChecks ? 1 : 0);
  return (
    <fieldset aria-labelledby={head} className="grid min-w-0 gap-2">
      <div className="grid gap-px">
        <div className={labelRow}>
          <p id={head} className="m-0 text-sm font-semibold">
            Checks{of}
          </p>
          <FieldReset p={props} fields={["modules"]} focus={`[aria-labelledby="${head}"] input`} />
        </div>
        <p className="m-0 text-xs text-muted-foreground">Each check adds a checklist to review runs of this profile.</p>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-x-4 gap-y-1">{SHOWN_CHECKS.map(box)}</div>
      <details id={profileId(i, "more-checks")} className="group">
        <summary className="rl-hit inline-flex cursor-pointer items-center gap-1 rounded text-sm font-medium text-ink-2 hover:text-foreground">
          <ChevronRight aria-hidden className="rl-chev size-[15px] shrink-0" />
          More checks{more ? ` (${more} on)` : ""}
          {of}
        </summary>
        <div className="mt-1 grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-x-4 gap-y-1 pl-5">
          {MORE_CHECKS.map(box)}
          <div className={labelRow}>
            <label className="flex min-h-6 cursor-pointer items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                id={profileId(i, "lang")}
                className="size-4 shrink-0 accent-primary"
                checked={d.languageChecks}
                onChange={(e) => edit({ languageChecks: e.target.checked })}
              />
              <span>
                {LANGUAGE_LABEL}
                {of}
              </span>
            </label>
            <FieldReset p={props} fields={["languageChecks"]} focus={`#${profileId(i, "lang")}`} />
          </div>
        </div>
      </details>
      <div className={setupRow}>
        <div className={labelRow}>
          <span id={profileId(i, "volume")} className={setupLabel}>
            Show{of}
          </span>
          <FieldReset p={props} fields={["volume"]} focus={`[aria-labelledby="${profileId(i, "volume")}"] [aria-pressed="true"]`} />
        </div>
        <div className="grid min-w-0 gap-1">
          <ToggleGroup
            aria-labelledby={profileId(i, "volume")}
            aria-describedby={`${profileId(i, "volume")}-help`}
            variant="outline"
            size="sm"
            spacing={0}
            className="flex-wrap"
            value={[d.volume]}
            onValueChange={(v) => v[0] && edit({ volume: v[0] as Volume })}
          >
            {VOLUMES.map((v) => (
              <ToggleGroupItem key={v} value={v} className={pressed}>
                {VOLUME_NAME[v]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <p id={`${profileId(i, "volume")}-help`} className="m-0 text-xs text-muted-foreground">
            {VOLUME_LINE[d.volume]}
          </p>
        </div>
      </div>
    </fieldset>
  );
}

const OUTCOME_HELP: Record<VerifierOutcome, string> = {
  hide: "A refuted finding leaves the list. The run record keeps it.",
  demote: "A refuted finding stays last in its group, with the reason of the check.",
};

const VERIFIER_MODES: [Draft["verifier"]["mode"], string, (runner: string) => string][] = [
  ["on", "On", (r) => `${r} checks each finding in a second step. Low-confidence points go to a fold, and refuted points leave the list.`],
  ["off", "Off", () => "No second step. Each finding shows as Not checked."],
];

// settings-redesign.md 3.2: "How the review runs". Model, effort, and reviewer agents stay in view, because the review brief names them.
function RunSetup(props: RowProps & { found: ReturnType<typeof problems> }) {
  const { d, i, onChange, onBlur, found } = props;
  const meta = useMeta().data?.runner;
  const runner = meta?.name ?? "";
  const edit = (patch: Edit) => onChange({ act: "edit", i, patch });
  const type = (patch: Edit) => onChange({ act: "edit", i, patch }, TYPING_MS);
  const reviewer = (patch: Partial<Draft["reviewer"]>, delay = 0) =>
    onChange({ act: "edit", i, patch: { reviewer: { ...d.reviewer, ...patch } } }, delay);
  const verifier = (patch: Partial<Draft["verifier"]>, delay = 0) =>
    onChange({ act: "edit", i, patch: { verifier: { ...d.verifier, ...patch } } }, delay);
  const of = <span className="sr-only"> of profile {i + 1}</span>;
  const mode = MODES.find(([m]) => m === d.reviewer.mode);
  const check = VERIFIER_MODES.find(([m]) => m === d.verifier.mode);
  const defaults = meta?.defaults;
  // The model and the effort of the main run: the profile value, else the runner default that the server found.
  const mainModel = d.model.trim() || defaults?.model;
  const mainEffort = d.effort || defaults?.effort[d.model.trim()];
  const help = "m-0 text-xs text-muted-foreground";
  return (
    <Group
      i={i}
      id={profileId(i, "setup")}
      title="How the review runs"
      help={
        <>
          Applies to every run of this profile. Default leaves the choice to {runner}. Runs ignore your {runner} settings file.
        </>
      }
    >
      <div className={setupRow}>
        <div className={labelRow}>
          <label htmlFor={profileId(i, "model")} className={setupLabel}>
            Model{of}
          </label>
          <FieldReset p={props} fields={["model"]} focus={`#${profileId(i, "model")}`} />
        </div>
        <ModelPick
          id={profileId(i, "model")}
          textId={profileId(i, "model-id")}
          label={`Model ID of profile ${i + 1}`}
          value={d.model}
          fallback={defaultChoice(defaults?.model)}
          error={found.model ? profileId(i, "model-error") : undefined}
          onPick={(model) => edit({ model })}
          onText={(model) => type({ model })}
          onBlur={onBlur}
        />
      </div>
      <div className={setupRow}>
        <div className={labelRow}>
          <label htmlFor={profileId(i, "effort")} className={setupLabel}>
            Effort{of}
          </label>
          <FieldReset p={props} fields={["effort"]} focus={`#${profileId(i, "effort")}`} />
        </div>
        <div className="grid min-w-0 gap-1">
          <EffortPick
            id={profileId(i, "effort")}
            value={d.effort}
            fallback={defaultChoice(defaults?.effort[d.model.trim()])}
            onPick={(effort) => edit({ effort })}
          />
          <p className={help}>Model and effort of the lead agent that writes the findings.</p>
        </div>
      </div>
      {/* settings-redesign.md 3.4: Explain runs use no reviewer agents and no check step. The stored values stay. */}
      {!d.explain && (
        <div className={setupRow}>
          <div className={labelRow}>
            <span id={profileId(i, "reviewer")} className={setupLabel}>
              Reviewer agents{of}
            </span>
            <FieldReset p={props} fields={["reviewer"]} focus={`input[name="reviewer-mode-${d.key}"]:checked`} />
          </div>
          <div className="grid min-w-0 gap-1.5">
            <div
              role="radiogroup"
              aria-labelledby={profileId(i, "reviewer")}
              aria-describedby={`${profileId(i, "reviewer")}-help`}
              className="flex w-fit flex-wrap gap-0.5 rounded-lg border bg-pane p-0.5"
            >
              {MODES.map(([m, name]) => (
                <label key={m} className={segment}>
                  <input
                    type="radio"
                    name={`reviewer-mode-${d.key}`}
                    value={m}
                    className="sr-only"
                    checked={d.reviewer.mode === m}
                    onChange={() => reviewer({ mode: m })}
                  />
                  {name}
                </label>
              ))}
            </div>
            <p id={`${profileId(i, "reviewer")}-help`} className="m-0 text-xs text-muted-foreground">
              {mode?.[2](meta?.short ?? "")}
            </p>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
              <div className={field}>
                <label htmlFor={profileId(i, "reviewer-model")}>Agent model{of}</label>
                <ModelPick
                  id={profileId(i, "reviewer-model")}
                  textId={profileId(i, "reviewer-model-id")}
                  label={`Agent model ID of profile ${i + 1}`}
                  value={d.reviewer.model}
                  fallback={sameAsMain(mainModel)}
                  disabled={d.reviewer.mode === "off"}
                  error={found.reviewerModel ? profileId(i, "reviewerModel-error") : undefined}
                  onPick={(model) => reviewer({ model })}
                  onText={(model) => reviewer({ model }, TYPING_MS)}
                  onBlur={onBlur}
                />
              </div>
              <div className={field}>
                <label htmlFor={profileId(i, "reviewer-effort")}>Agent effort{of}</label>
                <EffortPick
                  id={profileId(i, "reviewer-effort")}
                  value={d.reviewer.effort}
                  fallback={sameAsMain(mainEffort && ((EFFORT_NAME as Record<string, string>)[mainEffort] ?? mainEffort))}
                  disabled={d.reviewer.mode === "off"}
                  onPick={(effort) => reviewer({ effort })}
                />
              </div>
            </div>
            <p className={help}>Agent model and agent effort apply to the reviewer agents that split a big change.</p>
          </div>
        </div>
      )}
      <FieldSet className="min-w-0 gap-1.5">
        <FieldLegend id={profileId(i, "usage")} variant="label" className="mb-0 text-sm text-ink-2">
          Uses more of your {runner} usage{of}
        </FieldLegend>
        {switchesOf("more-usage").map((s) => (
          <SwitchToggle key={s[0]} s={s} p={props} />
        ))}
      </FieldSet>
      <Advanced {...props}>
        <div className={setupRow}>
          <div className={labelRow}>
            <label htmlFor={profileId(i, "advisor")} className={setupLabel}>
              Advisor{of}
            </label>
            <FieldReset p={props} fields={["advisor"]} focus={`#${profileId(i, "advisor")}`} />
          </div>
          <div className="grid min-w-0 gap-1">
            <ModelPick
              id={profileId(i, "advisor")}
              textId={profileId(i, "advisor-id")}
              label={`Advisor model ID of profile ${i + 1}`}
              value={d.advisor}
              fallback="Off"
              aliases={meta?.advisors}
              error={found.advisor ? profileId(i, "advisor-error") : undefined}
              onPick={(advisor) => edit({ advisor })}
              onText={(advisor) => type({ advisor })}
              onBlur={onBlur}
            />
            <p className={help}>A stronger model gives {meta?.short} advice at hard points. It uses more of your plan.</p>
            {!d.explain && (
              <Toggle
                id={profileId(i, "advisor-reviews")}
                label={<>Also in PR reviews{of}</>}
                help="In our local test of 2026-12-22, reviews without the advisor used 58% less and took less than half the time. They found 45 instead of 49 of 87 known bugs, with 12 of 13 blocker and major bugs in both."
                checked={d.advisorInReviews}
                disabled={!d.advisor.trim()}
                onChange={(advisorInReviews) => edit({ advisorInReviews })}
                reset={<FieldReset p={props} fields={["advisorInReviews"]} focus={`#${profileId(i, "advisor-reviews")}`} />}
              />
            )}
          </div>
        </div>
        {!d.explain && (
          <div className={setupRow}>
            <div className={labelRow}>
              <span id={profileId(i, "verifier")} className={setupLabel}>
                Check step{of}
              </span>
              <FieldReset p={props} fields={["verifier"]} focus={`input[name="verifier-mode-${d.key}"]:checked`} />
            </div>
            <div className="grid min-w-0 gap-1.5">
              <div
                role="radiogroup"
                aria-labelledby={profileId(i, "verifier")}
                aria-describedby={`${profileId(i, "verifier")}-help`}
                className="flex w-fit flex-wrap gap-0.5 rounded-lg border bg-pane p-0.5"
              >
                {VERIFIER_MODES.map(([m, name]) => (
                  <label key={m} className={segment}>
                    <input
                      type="radio"
                      name={`verifier-mode-${d.key}`}
                      value={m}
                      className="sr-only"
                      checked={d.verifier.mode === m}
                      onChange={() => verifier({ mode: m })}
                    />
                    {name}
                  </label>
                ))}
              </div>
              <p id={`${profileId(i, "verifier")}-help`} className="m-0 text-xs text-muted-foreground">
                {check?.[2](meta?.short ?? "")}
              </p>
              <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
                <div className={field}>
                  <label htmlFor={profileId(i, "verifier-model")}>Check model{of}</label>
                  <ModelPick
                    id={profileId(i, "verifier-model")}
                    textId={profileId(i, "verifier-model-id")}
                    label={`Check model ID of profile ${i + 1}`}
                    value={d.verifier.model}
                    fallback={sameAsMain(mainModel)}
                    disabled={d.verifier.mode === "off"}
                    error={found.verifierModel ? profileId(i, "verifierModel-error") : undefined}
                    onPick={(model) => verifier({ model })}
                    onText={(model) => verifier({ model }, TYPING_MS)}
                    onBlur={onBlur}
                  />
                </div>
                <div className={field}>
                  <label htmlFor={profileId(i, "verifier-effort")}>Check effort{of}</label>
                  <EffortPick
                    id={profileId(i, "verifier-effort")}
                    value={d.verifier.effort}
                    fallback="Medium (default)"
                    disabled={d.verifier.mode === "off"}
                    onPick={(effort) => verifier({ effort })}
                  />
                </div>
              </div>
              <p className={help}>Check model and check effort apply to the agent of the check step.</p>
              <div className="grid min-w-0 gap-1">
                <span id={profileId(i, "verifier-outcome")} className="text-sm">
                  Refuted findings{of}
                </span>
                <div
                  role="radiogroup"
                  aria-labelledby={profileId(i, "verifier-outcome")}
                  aria-describedby={`${profileId(i, "verifier-outcome")}-help`}
                  className="flex w-fit flex-wrap gap-0.5 rounded-lg border bg-pane p-0.5"
                >
                  {VERIFIER_OUTCOMES.map((o) => (
                    <label key={o} className={segment}>
                      <input
                        type="radio"
                        name={`verifier-outcome-${d.key}`}
                        value={o}
                        className="sr-only"
                        checked={d.verifier.outcome === o}
                        disabled={d.verifier.mode === "off"}
                        onChange={() => verifier({ outcome: o })}
                      />
                      {OUTCOME_NAME[o]}
                    </label>
                  ))}
                </div>
                <p id={`${profileId(i, "verifier-outcome")}-help`} className={help}>
                  {OUTCOME_HELP[d.verifier.outcome]} Security, concurrency, resource, and behavior findings always stay in the list.
                </p>
              </div>
              {switchesOf("check").map((s) => (
                <SwitchToggle key={s[0]} s={s} p={props} />
              ))}
            </div>
          </div>
        )}
        <div className={cn(field, "w-24")}>
          <span className={labelRow}>
            <label htmlFor={profileId(i, "turns")}>Turn cap{of}</label>
            <FieldReset p={props} fields={["maxTurns"]} focus={`#${profileId(i, "turns")}`} />
          </span>
          <input
            type="number"
            id={profileId(i, "turns")}
            inputMode="numeric"
            min={LIMITS.minTurns}
            max={LIMITS.maxTurns}
            step={1}
            className={cn(control, "tabular-nums")}
            value={d.maxTurns}
            onChange={(e) => type({ maxTurns: e.target.value })}
            onBlur={onBlur}
            aria-invalid={!!found.maxTurns}
            aria-describedby={found.maxTurns ? profileId(i, "maxTurns-error") : undefined}
          />
        </div>
      </Advanced>
      <Experimental {...props} />
    </Group>
  );
}

// A select of the aliases, with a text field for any other model ID.
function ModelPick(props: {
  id: string;
  textId: string;
  label: string;
  value: string;
  // The text of the "no flag" choice. Agent pickers keep the plain text: an agent inherits the model and effort of the main run.
  fallback?: string;
  // The menu aliases. Absent: the runner model aliases.
  aliases?: string[];
  disabled?: boolean;
  error?: string;
  onPick: (model: string) => void;
  onText: (model: string) => void;
  onBlur: () => void;
}) {
  const runner = useMeta().data?.runner;
  const aliases = props.aliases ?? runner?.models ?? [];
  // chose: the user picked "Other model ID…", so the text field stays while it holds an alias or nothing.
  const [chose, setChose] = useState(false);
  const text = useRef<HTMLInputElement>(null);
  const choice = chose ? "other" : modelChoice(props.value, aliases);
  useEffect(() => {
    if (chose) text.current?.focus();
  }, [chose]);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <select
        id={props.id}
        className={cn(control, "w-auto")}
        value={choice}
        disabled={props.disabled}
        onChange={(e) => {
          const v = e.target.value;
          setChose(v === "other");
          if (v !== "other") props.onPick(v);
        }}
      >
        <option value="">{props.fallback ?? "Default"}</option>
        {aliases.map((m) => (
          <option key={m} value={m}>
            {aliasName(m)}
          </option>
        ))}
        <option value="other">Other model ID…</option>
      </select>
      {choice === "other" && (
        <input
          ref={text}
          id={props.textId}
          aria-label={props.label}
          className={cn(control, "w-[16rem] max-w-full font-mono text-[12.5px]")}
          value={props.value}
          disabled={props.disabled}
          maxLength={LIMITS.model}
          spellCheck={false}
          autoComplete="off"
          placeholder={runner?.modelExample}
          aria-invalid={!!props.error}
          aria-describedby={props.error}
          onChange={(e) => props.onText(e.target.value)}
          onBlur={props.onBlur}
        />
      )}
    </span>
  );
}

function EffortPick(props: {
  id: string;
  value: Effort | "";
  fallback?: string;
  disabled?: boolean;
  onPick: (effort: Effort | "") => void;
}) {
  return (
    <select
      id={props.id}
      className={cn(control, "w-auto justify-self-start")}
      value={props.value}
      disabled={props.disabled}
      onChange={(e) => props.onPick(e.target.value as Effort | "")}
    >
      <option value="">{props.fallback ?? "Default"}</option>
      {EFFORT_CHOICES.map((e) => (
        <option key={e} value={e}>
          {EFFORT_NAME[e]}
        </option>
      ))}
    </select>
  );
}

const warn = (text: ReactNode) => (
  <span className="flex items-start gap-[5px] text-destructive">
    <CircleAlert aria-hidden className="mt-px size-[15px] shrink-0" />
    {text}
  </span>
);

// The chips of a field: the first MAX_CHIPS items, then a count.
function Chips({ label, items }: { label: string; items: { key: string; text: ReactNode; missing?: boolean }[] }) {
  if (!items.length) return <span className="text-sm leading-[30px] text-muted-foreground">None</span>;
  const more = items.length - MAX_CHIPS;
  return (
    <ul aria-label={label} className="m-0 flex min-w-0 list-none flex-wrap items-center gap-1.5 p-0 py-[5px]">
      {items.slice(0, MAX_CHIPS).map((it) => (
        <li key={it.key} className="min-w-0">
          <Badge variant={it.missing ? "outline" : "secondary"} className={cn("max-w-full", it.missing && "text-destructive")}>
            {it.missing && <CircleAlert aria-hidden />}
            <span className="truncate">{it.text}</span>
          </Badge>
        </li>
      ))}
      {more > 0 && <li className="text-xs text-muted-foreground">and {more} more</li>}
    </ul>
  );
}

// Runner skills for one profile. The run copies each picked skill into ./skills. A picked skill that the setup lacks shows a warning.
function SkillsField(props: RowProps) {
  const { d, i, lists, onChange } = props;
  const [open, setOpen] = useState(false);
  const meta = useMeta().data;
  const tracker = (meta && trackerOf(meta))?.name ?? "";
  const skills = lists.skills;
  const items = d.skills.map((id) => {
    const missing = !!skills && !skills.has(id);
    return {
      key: id,
      missing,
      text: (
        <>
          {skills?.get(id)?.name ?? id}
          {d.alwaysSkills.includes(id) && " · Always"}
          {missing && <span className="sr-only">, not found</span>}
        </>
      ),
    };
  });
  return (
    <div className={setupRow}>
      <div className={labelRow}>
        <span id={profileId(i, "skills-label")} className={setupLabel}>
          Skills<span className="sr-only"> of profile {i + 1}</span>
        </span>
        <FieldReset p={props} fields={["skills", "alwaysSkills"]} focus={`#${profileId(i, "skills")}`} />
      </div>
      <div className="grid min-w-0 gap-1">
        <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
          <Chips label={`Skills of profile ${i + 1}`} items={items} />
          <Button
            id={profileId(i, "skills")}
            variant="outline"
            size="sm"
            className="my-px"
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            Choose…<span className="sr-only"> skills of profile {i + 1}</span>
          </Button>
        </div>
        {d.skills.length > 0 && (
          <p className="m-0 text-xs text-muted-foreground">
            {TICK_HINT}
            {d.skills.length > INDEX_AFTER && ` With more than ${INDEX_AFTER} skills, the run lists them in skills/INDEX.md.`}
          </p>
        )}
        {tracker && (
          <p className="m-0 text-xs text-muted-foreground">Build a {tracker} task steps get all your skills and the repository's skills.</p>
        )}
      </div>
      <SkillsDialog
        open={open}
        onClose={() => setOpen(false)}
        title={profileLabel(d, i)}
        picked={d.skills}
        always={d.alwaysSkills}
        skills={skills}
        failed={lists.skillsFailed}
        onChange={(next) => onChange({ act: "edit", i, patch: skillsPatch(d, next) })}
        onAlways={(next) => onChange({ act: "edit", i, patch: { alwaysSkills: next } })}
      />
    </div>
  );
}

function SkillsDialog(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  picked: string[];
  skills: SkillList;
  failed: ListFailure;
  onChange: (skills: string[]) => void;
  always: string[];
  onAlways: (always: string[]) => void;
}) {
  const { picked, skills, always } = props;
  const runner = useMeta().data?.runner.name ?? "";
  const [q, setQ] = useState("");
  const close = () => {
    setQ("");
    props.onClose();
  };
  const all = [...(skills?.values() ?? [])];
  const query = q.trim().toLowerCase();
  const shown = query ? all.filter((s) => `${s.name} ${s.id} ${s.description}`.toLowerCase().includes(query)) : all;
  const missing = skills ? picked.filter((id) => !skills.has(id)) : [];
  const full = picked.length >= LIMITS.skills;
  // The Always use box sits outside the row label, so the labels do not nest.
  const box = (id: string, name: ReactNode, help: ReactNode) => (
    <li key={id} className="flex items-start gap-2 rounded-md hover:bg-hover">
      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 px-1.5 py-1 text-sm text-foreground">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-primary"
          checked={picked.includes(id)}
          disabled={full && !picked.includes(id)}
          onChange={(e) => props.onChange(toggleSkill(picked, id, e.target.checked))}
        />
        <span className="grid min-w-0 gap-px">
          <span>{name}</span>
          <span className="text-xs break-words text-muted-foreground">{help}</span>
        </span>
      </label>
      <label
        className={`flex shrink-0 items-center gap-1.5 px-1.5 py-1 text-xs ${picked.includes(id) ? "cursor-pointer text-ink-2" : "cursor-not-allowed text-muted-foreground opacity-60"}`}
      >
        <input
          type="checkbox"
          className="size-3.5 accent-primary disabled:cursor-not-allowed"
          checked={always.includes(id)}
          disabled={!picked.includes(id)}
          aria-label={`Always use ${id}`}
          aria-describedby={picked.includes(id) ? undefined : TICK_FIRST}
          onChange={(e) => props.onAlways(toggleSkill(always, id, e.target.checked))}
        />
        Always use
      </label>
    </li>
  );
  return (
    <Dialog open={props.open} onOpenChange={(on) => !on && close()}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col sm:max-w-[600px]" onKeyDown={dialogKeys(close)}>
        <DialogHeader>
          <DialogTitle>Skills of {props.title}</DialogTitle>
          <DialogDescription>
            The run copies each chosen skill from your {runner} setup and tells the model to read it. Skill scripts do not run. Each change
            saves at once.
          </DialogDescription>
        </DialogHeader>
        <Input
          type="search"
          aria-label="Search skills"
          placeholder="Search skills…"
          autoComplete="off"
          spellCheck={false}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p role="status" className="m-0 mr-auto text-xs text-muted-foreground">
            {picked.length} of {all.length} chosen{query ? `, ${shown.length} shown` : ""}
            {full ? `. A profile takes at most ${LIMITS.skills} skills.` : ""}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={!shown.some((s) => !picked.includes(s.id)) || full}
            onClick={() =>
              props.onChange(
                addSkills(
                  picked,
                  shown.map((s) => s.id),
                ),
              )
            }
          >
            {query ? "Select all shown" : "Select all"}
          </Button>
          <Button variant="outline" size="sm" disabled={!picked.length} onClick={() => props.onChange([])}>
            Clear
          </Button>
        </div>
        <p className="m-0 text-xs text-muted-foreground">{TICK_HINT}</p>
        <span id={TICK_FIRST} hidden>
          Tick the skill first.
        </span>
        <div className="-mx-1 min-h-0 flex-1 overflow-auto px-1">
          {props.failed && <ListFailed what="skills" failed={props.failed} />}
          {!skills && !props.failed && <p className="m-0 text-sm text-muted-foreground">Loading skills…</p>}
          {skills && skills.size === 0 && <p className="m-0 text-sm text-muted-foreground">{runner} has no skills.</p>}
          {skills && skills.size > 0 && !shown.length && <p className="m-0 text-sm text-muted-foreground">No skill matches the search.</p>}
          <ul aria-label="Skills" className="m-0 grid list-none gap-0.5 p-0">
            {missing.map((id) =>
              box(
                id,
                <span className="font-mono text-xs">{id}</span>,
                warn(
                  always.includes(id)
                    ? `Not found in ${runner}. Runs do not start while it is marked Always use.`
                    : `Not found in ${runner}. Runs go on without it.`,
                ),
              ),
            )}
            {shown.map((s) =>
              box(
                s.id,
                <>
                  {s.name} <span className="font-mono text-xs text-muted-foreground">{s.id}</span>
                </>,
                <>
                  {s.source === "plugin" ? `Plugin${s.version ? ` ${s.version}` : ""}` : "User skill"}
                  {s.description && ` · ${s.description}`}
                </>,
              ),
            )}
          </ul>
        </div>
        <DialogFooter>
          <Button onClick={close}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// MCP servers of the runner setup for one profile. A run allows only the ticked tools of each picked server.
function McpField(props: RowProps) {
  const { d, i, lists, onChange } = props;
  const [open, setOpen] = useState(false);
  const service = useMeta().data?.runner.connectors.name;
  const servers = lists.servers;
  const items = d.mcp.map((m) => {
    const { label, gap } = pickView(m.server, servers, lists.connectors, lists.prefix);
    const n = m.tools.length;
    return {
      key: m.server,
      missing: gap !== null,
      text: (
        <>
          {label} ({n ? `${n} ${n === 1 ? "tool" : "tools"}` : "no tool, skipped"}
          {gap && gap !== "not found" && `, ${gap}`}){gap === "not found" && <span className="sr-only">, not found</span>}
        </>
      ),
    };
  });
  return (
    <div className={setupRow}>
      <div className={labelRow}>
        <span id={profileId(i, "mcp-label")} className={setupLabel}>
          MCP servers{service && ` and ${service} connectors`}
          <span className="sr-only"> of profile {i + 1}</span>
        </span>
        <FieldReset p={props} fields={["mcp"]} focus={`#${profileId(i, "mcp")}`} />
      </div>
      <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
        <Chips label={`MCP servers of profile ${i + 1}`} items={items} />
        <Button id={profileId(i, "mcp")} variant="outline" size="sm" className="my-px" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          Choose…<span className="sr-only"> MCP servers of profile {i + 1}</span>
        </Button>
      </div>
      <McpDialog
        open={open}
        onClose={() => setOpen(false)}
        title={profileLabel(d, i)}
        picked={d.mcp}
        servers={servers}
        failed={lists.serversFailed}
        onChange={(mcp) => onChange({ act: "edit", i, patch: { mcp } })}
      />
    </div>
  );
}

function McpDialog(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  picked: McpPick[];
  servers: ServerList;
  failed: ListFailure;
  onChange: (mcp: McpPick[]) => void;
}) {
  const { picked, servers } = props;
  const meta = useMeta().data;
  const runner = meta?.runner.name ?? "";
  // The connector words and the ID prefix. undefined: meta is loading, so the dialog makes no claim on a pick outside the file list.
  const service = meta?.runner.connectors;
  const connectors = useConnectors(props.open && !!service);
  const found = connectors.data;
  const outside = servers && service ? picked.filter((m) => !servers.has(m.server)) : [];
  const missing = outside.filter((m) => !service || !m.server.startsWith(service.prefix));
  // A connector pick that the connector list lacks. It waits while the list loads or after it failed.
  const gone = outside.filter((m) => !!service && m.server.startsWith(service.prefix) && !found?.has(m.server));
  const full = picked.length >= LIMITS.mcp;
  const row = (name: string, server: McpServerDto | undefined, waiting = false) => (
    <McpServerRow
      key={name}
      name={name}
      server={server}
      waiting={waiting}
      service={service}
      pick={picked.find((m) => m.server === name)}
      full={full}
      runner={runner}
      list={picked}
      onChange={props.onChange}
    />
  );
  const checking = connectors.isFetching;
  const titleId = useId();
  const listName = `${service?.name} connectors`;
  return (
    <Dialog open={props.open} onOpenChange={(on) => !on && props.onClose()}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col sm:max-w-[600px]" onKeyDown={dialogKeys(props.onClose)}>
        <DialogHeader>
          <DialogTitle>MCP servers of {props.title}</DialogTitle>
          <DialogDescription>
            The run starts each picked server from your {runner} setup and allows only the ticked tools. Tool results are untrusted data.
            Each change saves at once.
            {full && ` A profile takes at most ${LIMITS.mcp} servers.`}
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 overflow-auto px-1">
          {props.failed && <ListFailed what="MCP servers" failed={props.failed} />}
          {!servers && !props.failed && <p className="m-0 text-sm text-muted-foreground">Loading MCP servers…</p>}
          {servers && servers.size === 0 && (
            <p className="m-0 text-sm text-muted-foreground">Your {runner} config files have no MCP servers.</p>
          )}
          <ul aria-label="MCP servers" className="m-0 grid list-none gap-3 p-0">
            {missing.map((m) => row(m.server, undefined))}
            {[...(servers?.values() ?? [])].map((s) => row(s.name, s))}
          </ul>
          {service && (
            <>
              <Separator className="my-4" />
              <section aria-labelledby={titleId} className="grid gap-3">
                <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
                  <div className="mr-auto grid min-w-0 gap-px">
                    <h3 id={titleId} className="m-0 text-sm font-medium">
                      {listName}
                    </h3>
                    <p className="m-0 text-xs text-muted-foreground">
                      From your {service.name} account. {runner} connects them with your login.
                    </p>
                    <div aria-live="polite" className="mt-1">
                      {checking ? (
                        <p className="m-0 text-sm text-muted-foreground">Loading {listName}…</p>
                      ) : connectors.error ? (
                        <p className="m-0 text-sm">{warn(connectors.error.message)}</p>
                      ) : found && found.size === 0 && !gone.length ? (
                        <p className="m-0 text-sm text-muted-foreground">
                          {runner} lists no {listName}.
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={checking}
                    focusableWhenDisabled
                    className="aria-disabled:cursor-default aria-disabled:opacity-50"
                    onClick={() => void connectors.refetch()}
                  >
                    Check again<span className="sr-only"> {listName}</span>
                  </Button>
                </div>
                <ul aria-label={listName} className="m-0 grid list-none gap-3 p-0 empty:hidden">
                  {gone.map((m) => row(m.server, undefined, !found))}
                  {[...(found?.values() ?? [])].map((c) => row(c.name, c))}
                </ul>
              </section>
            </>
          )}
        </div>
        <DialogFooter>
          <Button onClick={props.onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// server: undefined when the runner setup lacks the picked server. waiting: the connector list of a connector pick is loading or failed.
// service: the connector words of meta.
function McpServerRow(props: {
  name: string;
  server: McpServerDto | McpConnectorDto | undefined;
  waiting: boolean;
  service: MetaDto["runner"]["connectors"] | undefined;
  pick: McpPick | undefined;
  full: boolean;
  runner: string;
  list: McpPick[];
  onChange: (mcp: McpPick[]) => void;
}) {
  const { name, server, pick, list, onChange } = props;
  const connector = server && "tools" in server ? server : undefined;
  const title = server?.label ?? name;
  // A connector that is not connected has no tools, and runs go on without it.
  const ready = !!server && (!connector || connector.status === "connected");
  // A new pick gets the read-only tools when the tool list arrives.
  const fresh = useRef(false);
  // The unmarked tools that wait for one confirm, and the tools that the confirm sets.
  const [asking, setAsking] = useState<{ tools: string[]; set: string[] } | null>(null);
  const tools = useQuery({
    queryKey: ["mcp-tools", name],
    // The connector list brings the tools of each connector.
    enabled: !!pick && !!server && !connector,
    // Each call can start a process. The list stays until the page reloads.
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    queryFn: async () => read<McpToolDto[]>(await api.api["mcp-servers"][":name"].tools.$post({ param: { name } })),
  });
  const toolList = connector ? connector.tools : tools.data;
  useEffect(() => {
    if (!fresh.current || !pick || !toolList) return;
    fresh.current = false;
    const readOnly = toolList.filter((t) => mcpToolSafety(t) === "readOnly").map((t) => t.name);
    onChange(setTools(list, name, readOnly.slice(0, LIMITS.mcpTools)));
  }, [pick, toolList, list, name, onChange]);
  const known = new Set(toolList?.map((t) => t.name));
  const gone = toolList && pick ? pick.tools.filter((t) => !known.has(t)) : [];
  const fullTools = !!pick && pick.tools.length >= LIMITS.mcpTools;
  const tick = (t: string, on: boolean) => pick && onChange(setTools(list, name, toggleSkill(pick.tools, t, on)));
  const all = () => {
    if (!pick || !toolList) return;
    const r = selectAll(
      pick.tools,
      toolList.map((t) => ({ name: t.name, safety: mcpToolSafety(t) })),
    );
    onChange(setTools(list, name, r.tools));
    if (r.unmarked.length) setAsking({ tools: r.unmarked, set: r.withUnmarked });
  };
  // A gone tool shows only while ticked, so it only unticks.
  const tool = (t: string, help: ReactNode, safety: McpToolSafety = "readOnly") => (
    <li key={t}>
      <label className="flex cursor-pointer items-start gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-primary"
          checked={!!pick?.tools.includes(t)}
          disabled={(fullTools || safety === "blocked") && !pick?.tools.includes(t)}
          onChange={(e) => {
            const act = tickAction(safety, e.target.checked);
            if (act === "set") tick(t, e.target.checked);
            else if (act === "confirm") setAsking({ tools: [t], set: toggleSkill(pick?.tools ?? [], t, true) });
          }}
        />
        <span className="grid min-w-0 gap-px">
          <span className="font-mono text-xs">{t}</span>
          <span className="grid gap-px text-xs break-words text-muted-foreground">{help}</span>
        </span>
      </label>
    </li>
  );
  return (
    <li className="grid min-w-0 gap-1.5">
      <label className="flex cursor-pointer items-start gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-primary"
          checked={!!pick}
          disabled={!pick && (props.full || !ready)}
          onChange={(e) => {
            fresh.current = e.target.checked;
            onChange(toggleServer(list, name, e.target.checked));
          }}
        />
        <span className="grid min-w-0 gap-px">
          <span>{title}</span>
          <span className="text-xs break-words text-muted-foreground">
            {connector || props.waiting
              ? `${props.service?.name} connector`
              : !server
                ? warn(`Not found in ${props.runner}. Runs go on without it.`)
                : `${server.transport === "stdio" ? "Local command" : `Remote server (${server.transport})`}${server.plugin ? `, plugin ${server.plugin}` : ""}`}
          </span>
          {connector && !ready && (
            <span className="text-xs break-words">
              {connector.status === "needs-auth"
                ? warn(
                    <span>
                      Sign in first: run /mcp in {props.runner}, or{" "}
                      <code translate="no" className="font-mono">
                        {props.service?.login} "{connector.label}"
                      </code>
                      . Then select Check again.
                    </span>,
                  )
                : warn(`${props.runner} could not connect to this connector.`)}
            </span>
          )}
        </span>
      </label>
      {pick && ready && (
        <fieldset className="grid min-w-0 gap-2 pl-6">
          <legend className="sr-only">Tools of {title}</legend>
          {!connector && tools.isPending && <p className="m-0 text-xs text-muted-foreground">Loading tools…</p>}
          {!connector && tools.error && <p className="m-0 text-xs text-destructive">{tools.error.message}</p>}
          {toolList && toolList.length === 0 && <p className="m-0 text-xs text-muted-foreground">The server has no tools.</p>}
          {toolList && toolList.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="m-0 mr-auto text-xs text-muted-foreground">
                {pick.tools.length
                  ? `${pick.tools.length} of ${toolList.length} tools ticked.`
                  : "No tool is ticked. Runs skip this server."}
              </p>
              <Button variant="outline" size="xs" onClick={all}>
                Select all<span className="sr-only"> tools of {title}</span>
              </Button>
              <Button variant="outline" size="xs" disabled={!pick.tools.length} onClick={() => onChange(setTools(list, name, []))}>
                Clear<span className="sr-only"> tools of {title}</span>
              </Button>
            </div>
          )}
          <ul className="m-0 grid list-none gap-2 p-0">
            {gone.map((t) => tool(t, warn("Not found in the server. Runs go on without it.")))}
            {toolList?.map((t) => {
              const safety = mcpToolSafety(t);
              return tool(
                t.name,
                <>
                  {safety === "blocked" && warn("Blocked: the server marks this tool as able to change data.")}
                  {safety === "unmarked" && warn("May change data. PR Review Inbox cannot check this.")}
                  {t.description && <span>{t.description}</span>}
                </>,
                safety,
              );
            })}
          </ul>
        </fieldset>
      )}
      <Dialog open={asking !== null} onOpenChange={(on) => !on && setAsking(null)}>
        <DialogContent className="sm:max-w-[480px]" onKeyDown={dialogKeys(() => setAsking(null))}>
          {asking !== null && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {asking.tools.length === 1 ? `Allow ${asking.tools[0]}?` : `Allow ${asking.tools.length} unmarked tools?`}
                </DialogTitle>
                <DialogDescription>
                  {asking.tools.length === 1
                    ? unmarkedQuestion(asking.tools[0] as string, title)
                    : unmarkedListQuestion(asking.tools, title)}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setAsking(null)}>
                  {asking.tools.length === 1 ? "Cancel" : "Read-only tools only"}
                </Button>
                <Button
                  onClick={() => {
                    onChange(setTools(list, name, asking.set));
                    setAsking(null);
                  }}
                >
                  Allow in runs
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </li>
  );
}
