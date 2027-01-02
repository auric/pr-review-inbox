// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Project instructions per repository: the instruction file from the target branch, files of the user's clone, and extra text.
// Each run reads the sources again and gets them in its prompt. The preview reads them the same way, with no network.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  CLONE_INSTRUCTION_FILES,
  EXTRA_INSTRUCTIONS_MAX,
  type GlobalInstructionsDto,
  type InstructionFileDto,
  type InstructionPreviewDto,
  type InstructionRepoDto,
  type InstructionsInput,
  READ_REPOS_MAX,
  READ_RULES,
  type ReadRepo,
  type ReadRule,
  TARGET_AGENTS_FILES,
} from "../../shared/dto";
import { formatPrTitle, TITLE_FORMAT_MAX, titleFormatError } from "../../shared/pr-title";
import { api } from "../api";
import { CloneDialog } from "../fix/CloneDialog";
import { useMeta } from "../meta";
import { addRead, dropRead, type ReadEdit, RULE_NAME, readChoices, readEmpty, repoKey, ruleRead } from "../pr/read-repos";
import { fullTime } from "../pr/Thread";
import { sizeText } from "../review/tasks";
import { read } from "../shell/data";
import { useRepoSearch, useTaskRepos } from "../tasks/data";
import { RepoField } from "../tasks/RepoField";
import { SaveStatus, TYPING_MS, useSaver } from "./autosave";
import { SuggestedChecks } from "./SuggestedChecks";

const reposKey = ["instructions"] as const;
const globalKey = ["instructions", "global"] as const;
const previewKey = (r: Pick<InstructionRepoDto, "project" | "repo">) => ["instructions", r.project, r.repo, "preview"] as const;
const name = (r: Pick<InstructionRepoDto, "project" | "repo">) => `${r.project}/${r.repo}`;
// UI code holds no product name (tests/ui/names.test.ts), so the file names come from the shared list.
const MAIN = CLONE_INSTRUCTION_FILES[0];
const TARGET_FILES = `${CLONE_INSTRUCTION_FILES[0]} and ${CLONE_INSTRUCTION_FILES[2]}`;
const AGENTS = CLONE_INSTRUCTION_FILES[3];
const TARGET_AGENTS = TARGET_AGENTS_FILES.join(" and ");

export function ProjectInstructions() {
  const q = useQuery({ queryKey: reposKey, queryFn: async () => read<InstructionRepoDto[]>(await api.api.instructions.$get()) });
  const list = q.data ?? [];
  const runner = useMeta().data?.runner.short ?? "";
  return (
    <section aria-labelledby="h-instructions" className="mt-6 grid max-w-[86ch] gap-3 border-t pt-4">
      <h2 id="h-instructions" tabIndex={-1} className="m-0 scroll-mt-4 text-[15px] font-bold outline-none">
        Instructions and linked repositories
      </h2>
      <p className="m-0 max-w-[72ch] text-sm text-ink-2">
        Per repository: the instruction files that each run reads, and the other repositories that {runner} may read. Each run reads these
        sources again and gets them in its prompt. They never change the safety rules: runs stay read-only and post nothing. {MAIN} files of
        the pull request head do not load as instructions.
      </p>
      <GlobalSwitch />
      {q.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : q.error ? (
        <p className="m-0 flex items-start gap-1.5 text-sm text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />
          Cannot read the project instructions. {q.error.message}
        </p>
      ) : list.length ? (
        <ul className="m-0 grid list-none rounded-md border p-0">
          {list.map((r) => (
            <RepoRow key={name(r)} r={r} known={list} />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">
          No repository yet. A repository shows here after the inbox loads one of its pull requests or a task uses it.
        </p>
      )}
    </section>
  );
}

// Two switches for every repository: the global file and the feedback memories. The app config stores them.
function GlobalSwitch() {
  const qc = useQueryClient();
  const runner = useMeta().data?.runner.short ?? "";
  const q = useQuery({ queryKey: globalKey, queryFn: async () => read<GlobalInstructionsDto>(await api.api.instructions.global.$get()) });
  const [problem, setProblem] = useState<string | null>(null);
  const set = async (json: { on?: boolean; memories?: boolean }) => {
    setProblem(null);
    try {
      qc.setQueryData(globalKey, await read<GlobalInstructionsDto>(await api.api.instructions.global.$put({ json })));
      // Every preview reads the global file and the memories.
      void qc.invalidateQueries({ queryKey: reposKey });
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  if (q.isPending) return <Skeleton className="h-10 w-full" />;
  if (q.error)
    return (
      <p className="m-0 flex items-start gap-1.5 text-sm text-destructive">
        <CircleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />
        Cannot read the global switch. {q.error.message}
      </p>
    );
  return (
    <>
      <Field orientation="horizontal" data-instructions-global>
        <Switch id="instr-global" aria-describedby="instr-global-help" checked={q.data.on} onCheckedChange={(on) => void set({ on })} />
        <div className="grid gap-px">
          <FieldLabel htmlFor="instr-global">Use your global {MAIN}</FieldLabel>
          <FieldDescription id="instr-global-help">
            For all repositories. Runs read{" "}
            <code translate="no" className="font-mono text-xs [overflow-wrap:anywhere]">
              {q.data.path}
            </code>{" "}
            and its imports before the other sources.
          </FieldDescription>
        </div>
      </Field>
      <Field orientation="horizontal" data-instructions-memories>
        <Switch
          id="instr-memories"
          aria-describedby="instr-memories-help"
          checked={q.data.memories}
          onCheckedChange={(memories) => void set({ memories })}
        />
        <div className="grid gap-px">
          <FieldLabel htmlFor="instr-memories">Use your feedback memories</FieldLabel>
          <FieldDescription id="instr-memories-help">
            For repositories with a clone folder. Runs read the memories of type feedback that {runner} keeps for the clone, after the other
            sources. Other memories stay out.
          </FieldDescription>
        </div>
      </Field>
      {problem && (
        <p role="alert" className="m-0 flex items-start gap-1.5 text-xs text-destructive">
          <CircleAlert aria-hidden className="mt-px size-[13px] shrink-0" />
          Cannot save the switch. {problem}
        </p>
      )}
    </>
  );
}

// known: every row. Their repositories are the repositories of the stored PRs and of the tasks (SQL.repos of fix-routes.ts).
function RepoRow({ r, known }: { r: InstructionRepoDto; known: InstructionRepoDto[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  // "Set a clone folder…": the clone routes take any stored PR of the repository, so the newest PR r.pr serves. A save removes the
  // button, so the focus goes into the clone files.
  const [cloning, setCloning] = useState(false);
  const cloned = useRef(false);
  const [s, setS] = useState<InstructionsInput>(r.settings);
  const latest = useRef(s);
  const saved = useRef(r.settings);
  // A DOM ID from the repository key. Project keys and slugs hold no space.
  const id = `instr-${r.project}-${r.repo}`.replace(/[^A-Za-z0-9_-]/g, "_");
  const param = { project: r.project, repo: r.repo };
  const { state, saver } = useSaver(
    () => (JSON.stringify(latest.current) === JSON.stringify(saved.current) ? null : latest.current),
    async (input: InstructionsInput) => {
      saved.current = await read<InstructionsInput>(await api.api.repos[":project"][":repo"].instructions.$put({ param, json: input }));
      void qc.invalidateQueries({ queryKey: reposKey });
      void qc.invalidateQueries({ queryKey: previewKey(r) });
    },
  );
  const change = (patch: Partial<InstructionsInput>, delay = 0) => {
    latest.current = { ...latest.current, ...patch };
    setS(latest.current);
    saver.request(delay);
  };
  const preview = useQuery({
    queryKey: previewKey(r),
    enabled: open,
    queryFn: async () => read<InstructionPreviewDto>(await api.api.repos[":project"][":repo"].instructions.preview.$get({ param })),
  });
  const p = preview.data;
  // Ticked files that the clone does not have now.
  const missing = r.clone && p ? s.local.filter((f) => !p.found.includes(f)) : [];
  // The detected files, and ticked files that are gone.
  const shown = CLONE_INSTRUCTION_FILES.filter((f) => p?.found.includes(f) || s.local.includes(f));
  const summary = [
    p?.files.some((f) => f.source === "global") && "global file",
    s.target && "target branch",
    s.local.length > 0 && `${s.local.length} clone ${s.local.length > 1 ? "files" : "file"}`,
    s.extra.trim() && "your text",
    p?.files.some((f) => f.source === "checks") && "your checks",
    p?.files.some((f) => f.source === "memory") && "feedback memories",
    r.read.length > 0 && `reads ${r.read.length} other ${r.read.length > 1 ? "repositories" : "repository"}`,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <li data-instructions={name(r)} className="border-b last:border-b-0">
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2">
          <span translate="no" className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">
            {name(r)}
          </span>
          <span className="text-xs text-muted-foreground">{summary || "No instructions"}</span>
        </summary>
        <div className="grid gap-3 px-3 pb-3">
          <SaveStatus
            id={`${id}-status`}
            state={state}
            problem={null}
            saved="Saved. The next run uses it."
            onRetry={() => saver.request(0)}
          />
          <Field orientation="horizontal">
            <Switch
              id={`${id}-target`}
              aria-describedby={`${id}-target-help`}
              checked={s.target}
              onCheckedChange={(target) => change({ target })}
            />
            <div className="grid gap-px">
              <FieldLabel htmlFor={`${id}-target`}>Committed {MAIN} from the target branch</FieldLabel>
              <FieldDescription id={`${id}-target-help`}>
                The run reads {TARGET_FILES} at the target branch head, never from the pull request head. When neither file exists, the run
                reads {TARGET_AGENTS}. For each folder of a changed file, the run also reads its {MAIN}, or else its AGENTS.md.
              </FieldDescription>
            </div>
          </Field>
          <fieldset id={`${id}-local`} tabIndex={-1} className="m-0 grid gap-1.5 border-0 p-0 outline-none">
            <legend className="mb-1 text-sm font-medium">Local files from your clone</legend>
            {r.clone ? (
              <>
                <code translate="no" className="font-mono text-xs text-ink-2 [overflow-wrap:anywhere]">
                  {r.clone}
                </code>
                {!p ? (
                  <Skeleton className="h-5 w-48" />
                ) : shown.length ? (
                  shown.map((f) => (
                    <label key={f} className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-primary"
                        checked={s.local.includes(f)}
                        onChange={(e) => change({ local: e.target.checked ? [...s.local, f] : s.local.filter((x) => x !== f) })}
                      />
                      <span translate="no" className="font-mono">
                        {f}
                      </span>
                    </label>
                  ))
                ) : (
                  <p className="m-0 text-sm text-muted-foreground">
                    The clone has none of these files: {CLONE_INSTRUCTION_FILES.join(", ")}.
                  </p>
                )}
                {p && <CloneHints p={p} local={s.local} />}
                {missing.length > 0 && (
                  <p data-instructions-missing className="m-0 flex items-start gap-1.5 text-xs text-destructive">
                    <CircleAlert aria-hidden className="mt-px size-[13px] shrink-0" />
                    The clone does not have {missing.join(", ")}. Runs leave it out.
                  </p>
                )}
              </>
            ) : r.pr !== null ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    cloned.current = false;
                    setCloning(true);
                  }}
                >
                  Set a clone folder…<span className="sr-only"> of {name(r)}</span>
                </Button>
                <span className="text-sm text-muted-foreground">Then tick the files that each run reads.</span>
              </div>
            ) : (
              <p className="m-0 text-sm text-muted-foreground">
                Set a clone folder after a pull request of this repository shows in the inbox.
              </p>
            )}
          </fieldset>
          {r.pr !== null && (
            <CloneDialog
              pr={r.pr}
              repo={name(r)}
              path={r.clone}
              open={cloning}
              onClose={() => setCloning(false)}
              onSaved={async () => {
                cloned.current = true;
                void qc.invalidateQueries({ queryKey: previewKey(r) });
                // The dialog closes after the list shows the folder, so the focus cannot return to the removed button.
                await qc.invalidateQueries({ queryKey: reposKey });
                setCloning(false);
              }}
              // Base UI focuses the first tabbable element in the fieldset: a clone file box, else the fieldset itself.
              finalFocus={() => (cloned.current && document.getElementById(`${id}-local`)) || true}
            />
          )}
          <Field>
            <FieldLabel htmlFor={`${id}-extra`}>Extra text (optional)</FieldLabel>
            <Textarea
              id={`${id}-extra`}
              rows={3}
              maxLength={EXTRA_INSTRUCTIONS_MAX}
              value={s.extra}
              onChange={(e) => change({ extra: e.target.value }, TYPING_MS)}
              onBlur={() => void saver.flush()}
            />
          </Field>
          <SuggestedChecks r={r} id={id} open={open} />
          <TitleFormat r={r} id={id} />
          <Preview p={p} error={preview.error} />
          <ReadRepos r={r} known={known} id={id} open={open} />
        </div>
      </details>
    </li>
  );
}

// The PR title format of task PRs. An invalid format shows its error and does not save. Empty: the detected form applies.
export function TitleFormat({ r, id }: { r: InstructionRepoDto; id: string }) {
  const qc = useQueryClient();
  const [format, setFormat] = useState(r.titleFormat);
  const latest = useRef(format);
  const saved = useRef(r.titleFormat);
  const param = { project: r.project, repo: r.repo };
  const { state, saver } = useSaver(
    () => {
      const f = latest.current.trim();
      return f === saved.current || (f !== "" && titleFormatError(f) !== null) ? null : f;
    },
    async (f: string) => {
      const res = await read<{ format: string }>(
        await api.api.repos[":project"][":repo"]["title-format"].$put({ param, json: { format: f } }),
      );
      saved.current = res.format;
      void qc.invalidateQueries({ queryKey: reposKey });
    },
  );
  const trimmed = format.trim();
  const error = trimmed ? titleFormatError(trimmed) : null;
  const used = trimmed && !error ? trimmed : r.titleDetected;
  const sample = (part: string) => formatPrTitle(used, { key: "ABC-42", part, title: "Add the export button" });
  return (
    <Field data-title-format>
      <FieldLabel htmlFor={`${id}-title-format`}>PR title format of task PRs</FieldLabel>
      <Input
        id={`${id}-title-format`}
        translate="no"
        className="h-8 font-mono"
        value={format}
        maxLength={TITLE_FORMAT_MAX}
        placeholder={r.titleDetected}
        aria-invalid={error !== null}
        aria-describedby={`${id}-title-format-help ${id}-title-format-status`}
        onChange={(e) => {
          latest.current = e.target.value;
          setFormat(e.target.value);
          saver.request(TYPING_MS);
        }}
        onBlur={() => void saver.flush()}
      />
      {error ? (
        <FieldError id={`${id}-title-format-help`}>{error}</FieldError>
      ) : (
        <FieldDescription id={`${id}-title-format-help`}>
          Use {"{key}"}, {"{title}"}, and optional {"{part}"}. Empty: the app uses <code translate="no">{r.titleDetected}</code>, from
          recent PR titles or the default. Example:{" "}
          <span translate="no" className="font-mono">
            {sample("")}
          </span>
          , part 2:{" "}
          <span translate="no" className="font-mono">
            {sample("part 2 of 3")}
          </span>
        </FieldDescription>
      )}
      <SaveStatus
        id={`${id}-title-format-status`}
        state={state}
        problem={null}
        saved="Saved. The next task PR uses it."
        onRetry={() => saver.request(0)}
      />
    </Field>
  );
}

const ruleSelect =
  "h-[30px] max-w-full min-w-0 rounded-md border border-input bg-pane px-2 text-sm text-foreground focus-visible:outline-offset-0";

// docs/plans/review-v2/linked-repos.md section 7.1, with the rule of each entry (section 8). Each change sends the whole list in one
// PUT, one request at a time, applied to the newest stored list. The list shows the stored entries plus the changes that wait. A refused
// change drops out, and its sentence shows under the field.
function ReadRepos({ r, known, id, open }: { r: InstructionRepoDto; known: InstructionRepoDto[]; id: string; open: boolean }) {
  const qc = useQueryClient();
  const runner = useMeta().data?.runner.short ?? "";
  const listed = useTaskRepos(open, "read");
  const search = useRepoSearch(listed.data?.complete === false, "read");
  const [waiting, setWaiting] = useState<ReadEdit[]>([]);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chain = useRef(Promise.resolve());
  const self = name(r);
  const list = waiting.reduce((l, e) => e(l), r.read);
  const full = list.length >= READ_REPOS_MAX;
  const choices = readChoices(known, [...(listed.data?.repos ?? []), ...search.repos], self, list);
  const note = listed.isPending
    ? "Reading the repositories…"
    : listed.error
      ? `Cannot list the repositories. ${listed.error.message}`
      : search.note;
  const edit = (e: ReadEdit) => {
    setError(null);
    setSaved(false);
    setWaiting((w) => [...w, e]);
    chain.current = chain.current.then(async () => {
      const stored = qc.getQueryData<InstructionRepoDto[]>(reposKey)?.find((x) => name(x) === self)?.read ?? r.read;
      try {
        const next = await read<ReadRepo[]>(
          await api.api.repos[":project"][":repo"]["read-repos"].$put({
            param: { project: r.project, repo: r.repo },
            json: { repos: e(stored) },
          }),
        );
        qc.setQueryData<InstructionRepoDto[]>(reposKey, (rows) => rows?.map((x) => (name(x) === self ? { ...x, read: next } : x)));
        // PrDetail.read (key ["pr", id]) shows the list. The diff and history keys under ["pr"] do not.
        void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "pr" && q.queryKey.length === 2 });
        setSaved(true);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setWaiting((w) => w.filter((x) => x !== e));
      }
    });
  };
  const help = `${id}-read-help`;
  const hint = full ? `${id}-read-full` : error ? `${id}-read-error` : undefined;

  return (
    <fieldset data-read-repos aria-describedby={help} className="m-0 grid min-w-0 grid-cols-1 gap-1.5 border-0 p-0">
      <legend className="mb-1 text-sm font-medium">Repositories {runner} may read</legend>
      <p id={help} className="m-0 max-w-[72ch] text-xs text-muted-foreground">
        Runs of pull requests in <span translate="no">{self}</span> get a read copy of each repository here. A copy is the head of the
        branch that its rule picks, else of the default branch. An open pull request that your note waits for comes before the rule. The
        pull request view can pick another branch for one pull request. {runner} never changes a copy and never reads your local clones.
      </p>
      {list.length ? (
        <ul className="m-0 grid list-none grid-cols-1 gap-1 p-0">
          {list.map((x) => {
            const key = repoKey(x);
            return (
              <li key={key} data-read-repo={key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span translate="no" className="min-w-[12ch] flex-1 font-mono text-[12.5px] [overflow-wrap:anywhere]">
                  {key}
                </span>
                <select
                  aria-label={`Branch rule of ${key}`}
                  className={ruleSelect}
                  value={x.rule}
                  onChange={(e) => edit(ruleRead(key, e.target.value as ReadRule))}
                >
                  {READ_RULES.map((rule) => (
                    <option key={rule} value={rule}>
                      {RULE_NAME[rule]}
                    </option>
                  ))}
                </select>
                <Button variant="ghost" size="sm" aria-label={`Remove ${key}`} onClick={() => edit(dropRead(key))}>
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">
          No repository. Runs read only <span translate="no">{self}</span>.
        </p>
      )}
      <Field className="gap-1.5" data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={`${id}-read-add`}>Add a repository</FieldLabel>
        <div className="w-full max-w-[44ch]">
          <RepoField
            id={`${id}-read-add`}
            value=""
            choices={choices}
            note={note}
            disabled={full}
            describedBy={hint}
            onText={search.setText}
            empty={readEmpty(search.text, self, list) ?? (search.searching ? "" : undefined)}
            onPick={(key) => {
              const c = choices.find((x) => x.key === key);
              if (c) edit(addRead(c));
            }}
          />
        </div>
        {full && (
          <FieldDescription id={`${id}-read-full`}>The list holds {READ_REPOS_MAX} repositories. Remove one first.</FieldDescription>
        )}
        {error && (
          <p id={`${id}-read-error`} role="alert" className="m-0 flex items-start gap-1.5 text-xs text-destructive">
            <CircleAlert aria-hidden className="mt-px size-[13px] shrink-0" />
            {error}
          </p>
        )}
      </Field>
      <SaveStatus
        id={`${id}-read-status`}
        state={waiting.length ? { kind: "saving" } : saved ? { kind: "saved" } : { kind: "idle" }}
        problem={null}
        saved="Saved. The next run uses it."
        onRetry={() => {}}
      />
    </fieldset>
  );
}

// Clone files that the target branch does not have and that the user did not tick.
export function CloneHints({ p, local }: { p: InstructionPreviewDto; local: readonly string[] }) {
  const hints = [MAIN, AGENTS].filter((f) => p.target === "read" && p.found.includes(f) && !local.includes(f) && !p.onTarget.includes(f));
  return hints.map((f) => (
    <p key={f} data-instructions-hint className="m-0 text-xs text-muted-foreground">
      <span translate="no" className="font-mono">
        {f}
      </span>{" "}
      is in your clone but not on the target branch. Tick it to load it in runs.
    </p>
  ));
}

const sourceName = (f: InstructionFileDto) =>
  f.scope !== undefined
    ? `Changed folder ${f.scope}`
    : {
        global: "Global",
        target: "Target branch",
        clone: "Clone",
        settings: "Your text",
        memory: "Feedback memory",
        checks: "Your checks",
      }[f.source];

export function Preview({ p, error }: { p: InstructionPreviewDto | undefined; error: Error | null }) {
  if (error)
    return (
      <p className="m-0 flex items-start gap-1.5 text-sm text-destructive">
        <CircleAlert aria-hidden className="mt-0.5 size-[15px] shrink-0" />
        Cannot read the preview. {error.message}
      </p>
    );
  if (!p) return <Skeleton className="h-10 w-full" />;
  return (
    <div data-instructions-preview className="grid gap-1.5">
      <p className="m-0 text-sm text-ink-2">
        A run gets{" "}
        {p.files.length
          ? `${sizeText(p.bytes)} from ${p.files.length} ${p.files.length > 1 ? "sources" : "source"}`
          : "no project instructions"}
        . <span className="text-muted-foreground">Read at {fullTime(p.readAt)}.</span>
      </p>
      {p.target === "no-cache" && (
        <p className="m-0 text-xs text-muted-foreground">The target branch {MAIN} shows after the first run fetches the repository.</p>
      )}
      {p.files.length > 0 && (
        <ul data-instructions-files className="m-0 grid list-none gap-0.5 p-0 text-xs">
          {p.files.map((f) => (
            <li key={`${f.source}:${f.scope ?? ""}:${f.path}`} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-muted-foreground">{sourceName(f)}</span>
              {f.path && (
                <code translate="no" className="font-mono [overflow-wrap:anywhere]">
                  {f.path}
                </code>
              )}
              <span className="text-muted-foreground">{sizeText(f.bytes)}</span>
              {f.importedBy && (
                <span className="text-muted-foreground">
                  imported by{" "}
                  <code translate="no" className="font-mono [overflow-wrap:anywhere]">
                    {f.importedBy}
                  </code>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {p.notLoaded.map((g) => (
        <p key={g} className="m-0 flex items-start gap-1.5 text-xs text-destructive">
          <CircleAlert aria-hidden className="mt-px size-[13px] shrink-0" />
          Not loaded: {g}
        </p>
      ))}
      {p.text && (
        <details>
          <summary className="cursor-pointer text-sm font-medium text-pen">Show the text</summary>
          <pre className="m-0 mt-1.5 max-h-80 overflow-auto rounded-md border bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
            {p.text}
          </pre>
        </details>
      )}
    </div>
  );
}
