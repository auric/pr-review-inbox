// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Tasks view of the list pane (docs/plans/review-v2/spec.md section 6.12): "Build a task" with a key, a repository of the stored PRs,
// of the tasks, or of the forge list (the base branch starts at the last pick or the default branch, spec.md section 6.16.3), then one
// row per task with "<KEY> <title> · <repo>" and the status in the meta line.
import { CircleAlert, Menu, Plus } from "lucide-react";
import { memo, type ReactNode, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { type MetaDto, type ProfileDto, TASK_KEY, type TaskCreateInput, type TaskIssueDto, type TaskRowDto } from "../../shared/dto";
import { subtasksCutText, subtasksFirst, subtasksKept, taskNoteOver, taskProfileId } from "../../shared/task";
import { useMeta } from "../meta";
import { RunnerNote } from "../review/RunnerNote";
import { trackerOf } from "../review/tasks";
import { useMinute } from "../shell/ListPane";
import { ago, type ProjectRepos } from "../shell/model";
import { askText, boxId, FilePicker, NoAttachments, usePolicy } from "./Attachments";
import { readIssue, useRepoSearch, useTaskProfile, useTaskRepos } from "./data";
import { EMPTY_FORM, type FormDraft, loadForm, saveForm } from "./drafts";
import {
  fileChoices,
  firstPicks,
  noteHelp,
  repoChoices,
  rowStatus,
  subtaskCount,
  taskGroups,
  WORKFLOW_CHOICES,
  workflowHelp,
} from "./model";
import { RepoField } from "./RepoField";

const kbd = "border border-rule-strong bg-transparent font-mono text-xs text-ink-2";
const groupHead = "m-0 flex items-center gap-2 border-b bg-pane-2 px-4 pt-[9px] pb-1.5 text-xs font-semibold text-ink-2";

export function TaskList(props: {
  rows: TaskRowDto[] | undefined;
  selected: number | null;
  focused: boolean;
  repos: ProjectRepos[];
  // The tracker name from meta, such as the name of the issue tracker.
  tracker: string;
  // The short name of the CLI from meta.
  runner: string;
  // The profiles from meta. The Build form picks the profile of the task from them.
  profiles: ProfileDto[];
  banner: ReactNode;
  line: ReactNode;
  onSelect: (id: number) => void;
  onOpen: (id: number) => void;
  onCreate: (input: TaskCreateInput) => Promise<void>;
  // Opens the setting of the tracker.
  onTracker: () => void;
  onMenu: () => void;
  onFocus: () => void;
}) {
  const now = useMinute();
  const groups = taskGroups(props.rows ?? []);
  const count = props.rows?.filter((r) => r.state !== "done" && r.state !== "failed").length ?? 0;
  return (
    <section
      aria-labelledby="view-name"
      onFocus={props.onFocus}
      className={cn(
        // The header row may shrink below its content, so a tall Build form scrolls in the header and never runs past the pane.
        "rl-pane rl-list grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,auto)_auto_minmax(0,1fr)_auto] border-r bg-pane-2",
        props.focused && "pane-edge",
      )}
    >
      <header className="grid grid-cols-[minmax(0,1fr)] gap-2.5 overflow-y-auto overscroll-contain border-b px-4 pt-3.5 pb-3">
        <div className="flex items-baseline gap-2">
          <button
            type="button"
            className="rl-m-only size-[30px] cursor-pointer items-center justify-center self-center rounded-md text-ink-2 hover:bg-hover"
            aria-label="Open views"
            onClick={props.onMenu}
          >
            <Menu aria-hidden className="size-[15px]" />
          </button>
          <h2 id="view-name" className="m-0 min-w-0 truncate text-[16px] font-bold tracking-[-0.01em]">
            Tasks
          </h2>
          <span className="text-sm text-muted-foreground">
            {props.rows ? count : ""}
            <span className="sr-only"> open tasks</span>
          </span>
        </div>
        <NewTask
          repos={props.repos}
          used={props.rows ?? []}
          tracker={props.tracker}
          runner={props.runner}
          profiles={props.profiles}
          onCreate={props.onCreate}
          onTracker={props.onTracker}
        />
      </header>
      <div>{props.banner}</div>
      <div className="relative overflow-auto overscroll-contain" id="rows" tabIndex={-1}>
        {props.line}
        {!props.rows ? (
          <div role="status" aria-busy="true" aria-label="Loading tasks">
            {[0, 1, 2].map((i) => (
              <div key={i} className="grid gap-2 border-b px-4 py-3">
                <Skeleton className="h-3 w-2/5" />
                <Skeleton className="h-3.5 w-4/5" />
              </div>
            ))}
          </div>
        ) : groups.length ? (
          groups.map((g) => (
            <section key={g.id} aria-labelledby={`tg-${g.id}`}>
              <h3 id={`tg-${g.id}`} className={cn(groupHead, "sticky top-0 z-[1]")}>
                {g.label}
                <span className="font-medium text-muted-foreground">{g.rows.length}</span>
              </h3>
              <ul className="m-0 list-none p-0">
                {g.rows.map((r) => (
                  <Row key={r.id} r={r} now={now} selected={r.id === props.selected} onSelect={props.onSelect} onOpen={props.onOpen} />
                ))}
              </ul>
            </section>
          ))
        ) : (
          <p className="m-0 px-4 py-8 text-ink-2">No task yet. Type a {props.tracker} key above.</p>
        )}
      </div>
      <footer className="rl-wide-only flex flex-wrap gap-x-3 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <Kbd className={kbd}>j</Kbd>
          <Kbd className={kbd}>k</Kbd> move
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd className={kbd}>Enter</Kbd> open
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd className={kbd}>?</Kbd> all keys
        </span>
      </footer>
    </section>
  );
}

// spec.md section 6.17: two steps. "Read the task" reads the summary and the attachments of the key (one tracker read on the click).
// Then the boxes pick the files that the runner gets, and "Build this task" creates the task. A new key goes back to the first step.
// The server reads the task from the tracker, so the Build form names a missing setup before the user fills it in.
export function TrackerNote({ meta, onSettings }: { meta: MetaDto | undefined; onSettings: () => void }) {
  const tracker = meta ? trackerOf(meta) : null;
  if (!tracker || tracker.configured) return null;
  return (
    <Alert data-tracker-note>
      <CircleAlert aria-hidden />
      <AlertTitle>{tracker.name} is not set up</AlertTitle>
      <AlertDescription>
        <p className="m-0">The app reads the task from {tracker.name}, so nothing can start yet.</p>
        <Button type="button" size="sm" variant="outline" onClick={onSettings}>
          Set up {tracker.name}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function NewTask(props: {
  repos: ProjectRepos[];
  // The tasks: their repositories are choices too, with or without a stored PR.
  used: TaskRowDto[];
  tracker: string;
  runner: string;
  profiles: ProfileDto[];
  onCreate: (input: TaskCreateInput) => Promise<void>;
  onTracker: () => void;
}) {
  // The browser keeps the typed fields (drafts.ts). A form that a stored draft opens takes no focus.
  const [stored] = useState(loadForm);
  const [open, setOpen] = useState(stored !== null);
  const [clicked, setClicked] = useState(false);
  const [{ key, repo, note, workflow, profile: picked }, setForm] = useState(stored ?? EMPTY_FORM);
  const write = (change: Partial<FormDraft>) => {
    const next = { key, repo, note, workflow, profile: picked, ...change };
    saveForm(next);
    setForm(next);
  };
  const meta = useMeta().data;
  const listed = useTaskRepos(open);
  const search = useRepoSearch(listed.data?.complete === false);
  // The picked key stays a choice after a server search ends. A project key and a slug hold no slash.
  const at = repo.indexOf("/");
  const all = repoChoices(
    [
      ...props.repos.flatMap((g) => g.repos.map((r) => ({ project: g.project, repo: r.repo }))),
      ...props.used,
      ...(at > 0 ? [{ project: repo.slice(0, at), repo: repo.slice(at + 1) }] : []),
    ],
    [...(listed.data?.repos ?? []), ...search.repos],
  );
  const noteOver = taskNoteOver(note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issue, setIssue] = useState<TaskIssueDto | null>(null);
  const [picks, setPicks] = useState<ReadonlySet<string>>(new Set());
  // spec.md sections 6.20.1 and 6.20.3: the mode of a key with sub-tasks, and the read of each open sub-task with its ticked files.
  const [mode, setMode] = useState<"subtasks" | "one">("subtasks");
  const [subs, setSubs] = useState<Record<string, TaskIssueDto | string>>({});
  const [subPicks, setSubPicks] = useState<Record<string, ReadonlySet<string>>>({});
  const policy = usePolicy(props.runner, props.tracker);
  // No preselection: a fast click must not build the task in a repository that the user did not pick.
  const chosen = all.find((r) => r.key === repo);
  const listNote = listed.isPending
    ? "Reading the other repositories…"
    : listed.error
      ? `Cannot list the other repositories. ${listed.error.message}`
      : search.note;
  // spec.md section 6.2: an Explain profile gives no code, so the picker leaves it out.
  const choices = props.profiles.filter((p) => !p.explain);
  const pre = useTaskProfile(open ? (chosen ?? null) : null).data?.profile;
  // picked: the profile that the user picked for the chosen repository. Empty: the preselection of the server.
  const profile = choices.find((p) => p.id === picked)?.id ?? pre ?? taskProfileId(props.profiles, null);
  if (!open)
    return (
      <Button
        variant="outline"
        size="sm"
        className="justify-self-start"
        onClick={() => {
          setClicked(true);
          setOpen(true);
        }}
      >
        <Plus aria-hidden data-icon="inline-start" />
        Build a {props.tracker} task
      </Button>
    );
  const k = key.trim().toUpperCase();
  const read = issue?.key === k ? issue : null;
  const rows = read ? fileChoices(read.attachments, []) : [];
  // The server reads the sub-tasks of subtasksKept. A done one keeps its key, summary, and status only.
  const subList = read?.subtasks ?? [];
  const openSubs = subtasksKept(subList).filter((s) => s.category !== "done");
  const cut = read ? subtasksCutText(read.key, subList) : null;
  const withSubs = subList.length > 0 && mode === "subtasks";
  // One tracker read per open sub-task, on the click that shows the sub-task mode.
  const loadSubs = (i: TaskIssueDto) => {
    for (const s of subtasksKept(i.subtasks).filter((x) => x.category !== "done")) {
      if (subs[s.key] !== undefined) continue;
      readIssue(s.key)
        .then((d) => {
          setSubs((x) => ({ ...x, [s.key]: d }));
          setSubPicks((x) => ({ ...x, [s.key]: new Set(firstPicks(fileChoices(d.attachments, []), policy.asking)) }));
        })
        .catch((e: Error) => setSubs((x) => ({ ...x, [s.key]: e.message })));
    }
  };
  const tickSub = (key: string, ids: string[], on: boolean) =>
    setSubPicks((p) => {
      const n = new Set(p[key] ?? []);
      for (const id of ids) {
        if (on) n.add(id);
        else n.delete(id);
      }
      return { ...p, [key]: n };
    });
  const tick = (ids: string[], on: boolean) =>
    setPicks((p) => {
      const n = new Set(p);
      for (const id of ids) {
        if (on) n.add(id);
        else n.delete(id);
      }
      return n;
    });
  const close = () => {
    setOpen(false);
    setIssue(null);
    setError(null);
    saveForm(null);
    setForm(EMPTY_FORM);
  };
  return (
    <form
      aria-label={`Build a ${props.tracker} task`}
      className="grid gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!TASK_KEY.test(k)) return setError(`Type a key such as ABC-12.`);
        if (noteOver) return document.getElementById("new-task-note")?.focus();
        if (!chosen) {
          setError("Pick a repository.");
          return document.getElementById("new-task-repo")?.focus();
        }
        setBusy(true);
        setError(null);
        try {
          if (!read) {
            const i = await readIssue(k);
            setIssue(i);
            setPicks(new Set(firstPicks(fileChoices(i.attachments, []), policy.asking)));
            setSubs({});
            setSubPicks({});
            // spec.md section 6.20.1 (design.md Q64): the sub-task mode starts selected when one sub-task is not done.
            const first = subtasksFirst(i.subtasks);
            setMode(first ? "subtasks" : "one");
            if (first) loadSubs(i);
            return;
          }
          await props.onCreate({
            project: chosen.project,
            repo: chosen.repo,
            key: k,
            files: rows.flatMap((r) => (picks.has(r.id) ? [r.id] : [])),
            profile,
            ...(workflow && { workflow }),
            ...(note.trim() && { note: note.trim() }),
            ...(subList.length > 0 && { subtasks: withSubs }),
            ...(withSubs && {
              subtaskFiles: openSubs.flatMap((s) => {
                const d = subs[s.key];
                return d === undefined || typeof d === "string" ? [] : [{ key: s.key, files: [...(subPicks[s.key] ?? [])] }];
              }),
            }),
          });
          close();
          // The next task often has the same repository. The browser stores nothing of it.
          setForm({ ...EMPTY_FORM, repo, profile: picked });
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <RunnerNote meta={meta} what="Task steps" />
      <TrackerNote meta={meta} onSettings={props.onTracker} />
      <div className="grid gap-1 text-sm">
        <label htmlFor="new-task-key" className="text-ink-2">
          {props.tracker} key
        </label>
        <Input
          id="new-task-key"
          autoFocus={clicked}
          required
          name="key"
          placeholder="ABC-12…"
          autoComplete="off"
          spellCheck={false}
          value={key}
          className="h-8"
          onChange={(e) => write({ key: e.target.value })}
        />
      </div>
      <div className="grid gap-1 text-sm">
        <label htmlFor="new-task-repo" className="text-ink-2">
          Main repository
        </label>
        <RepoField
          id="new-task-repo"
          value={chosen?.key ?? ""}
          choices={all}
          note={listNote}
          onText={search.setText}
          empty={search.searching ? "" : undefined}
          // The profile preselection follows the repository.
          onPick={(r) => write({ repo: r, ...(r !== repo && { profile: "" }) })}
        />
      </div>
      <div className="grid gap-1 text-sm">
        <label htmlFor="new-task-profile" className="text-ink-2">
          Profile
        </label>
        <select
          id="new-task-profile"
          name="profile"
          aria-describedby="new-task-profile-help"
          className="h-8 rounded-md border border-input bg-pane px-2 text-sm"
          value={profile}
          // The preselection waits for the repository.
          disabled={!chosen}
          onChange={(e) => write({ profile: e.target.value })}
        >
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <p id="new-task-profile-help" className="m-0 text-xs text-muted-foreground">
          Every step uses its model and MCP tools. Build a {props.tracker} task steps get all your skills and the repository's skills.
        </p>
      </div>
      <div className="grid gap-1 text-sm">
        <label htmlFor="new-task-workflow" className="text-ink-2">
          Workflow
        </label>
        <select
          id="new-task-workflow"
          name="workflow"
          aria-describedby="new-task-workflow-help"
          className="h-8 rounded-md border border-input bg-pane px-2 text-sm"
          value={workflow}
          onChange={(e) => write({ workflow: e.target.value })}
        >
          {WORKFLOW_CHOICES.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <p id="new-task-workflow-help" className="m-0 text-xs text-muted-foreground">
          {workflowHelp(workflow, props.runner)}
        </p>
      </div>
      <Field className="gap-1">
        <FieldLabel htmlFor="new-task-note" className="text-sm font-normal text-ink-2">
          Note for {props.runner} (optional)
        </FieldLabel>
        <Textarea
          id="new-task-note"
          name="note"
          rows={2}
          spellCheck
          value={note}
          aria-invalid={!!noteOver || undefined}
          aria-describedby="new-task-note-help"
          className="field-sizing-fixed resize-y bg-pane text-sm leading-normal"
          onChange={(e) => write({ note: e.target.value })}
        />
        <FieldDescription id="new-task-note-help" className="text-xs">
          {noteHelp(props.runner, props.tracker)} You can change the note on the task screen later.
        </FieldDescription>
        {noteOver && (
          <p role="alert" className="m-0 text-sm text-destructive">
            {noteOver}
          </p>
        )}
      </Field>
      <p aria-live="polite" className="sr-only">
        {read ? `${read.key}: ${rows.length === 1 ? "1 attachment" : `${rows.length} attachments`}.` : ""}
      </p>
      {read && (
        <div className="grid gap-2">
          <p className="m-0 text-sm">
            <span className="text-ink-2">Task: </span>
            <span className="font-medium [overflow-wrap:anywhere]">{read.summary}</span>
          </p>
          {rows.length ? (
            <FilePicker
              id="new-task-file"
              rows={rows}
              checked={picks}
              disabled={busy}
              note={`${props.runner} reads the ticked files in each step. The task screen can change them later.`}
              onToggle={(r, on) =>
                on ? policy.ask(askText(props.runner, [r], boxId("new-task-file", r)), () => tick([r.id], true)) : tick([r.id], false)
              }
              onAll={() => {
                const todo = rows.filter((r) => r.why === null && !picks.has(r.id));
                // "Include all" goes away when every box is ticked, so the focus goes to the first new box.
                const first = boxId("new-task-file", todo[0] ?? { id: "" });
                policy.ask(askText(props.runner, todo, first), () => {
                  tick(
                    todo.map((r) => r.id),
                    true,
                  );
                  requestAnimationFrame(() => document.getElementById(first)?.focus());
                });
              }}
            />
          ) : (
            <NoAttachments runner={props.runner} />
          )}
          {subList.length > 0 && (
            <fieldset className="m-0 grid gap-1 border-0 p-0">
              <legend className="mb-1 p-0 text-sm">{subtaskCount(read.key, subList)}</legend>
              {cut && <p className="m-0 text-xs text-ink-2">{cut}</p>}
              {(["subtasks", "one"] as const).map((m) => (
                <label key={m} className="flex min-h-6 cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="new-task-mode"
                    value={m}
                    checked={mode === m}
                    disabled={busy}
                    className="m-0 size-4 accent-foreground"
                    onChange={() => {
                      setMode(m);
                      if (m === "subtasks") loadSubs(read);
                    }}
                  />
                  {m === "subtasks" ? "Build the sub-tasks, one PR each" : `Build ${read.key} as one task`}
                </label>
              ))}
            </fieldset>
          )}
          {withSubs &&
            openSubs.map((s) => {
              const d = subs[s.key];
              const subRows = d === undefined || typeof d === "string" ? [] : fileChoices(d.attachments, []);
              const id = `new-task-file-${s.key}`;
              const checked = subPicks[s.key] ?? new Set<string>();
              return (
                <section key={s.key} aria-label={`Files of ${s.key}`} className="grid gap-1 border-l-2 pl-2.5">
                  <p className="m-0 text-sm">
                    <span translate="no" className="font-mono text-ink-2">
                      {s.key}
                    </span>{" "}
                    <span className="[overflow-wrap:anywhere]">{s.summary}</span>
                  </p>
                  {d === undefined ? (
                    <p role="status" className="m-0 text-xs text-ink-2">
                      Reading the files of {s.key}…
                    </p>
                  ) : typeof d === "string" ? (
                    <p role="alert" className="m-0 text-xs text-destructive">
                      Cannot read the files of {s.key}. {d} The app uses the file setting for it.
                    </p>
                  ) : subRows.length ? (
                    <FilePicker
                      id={id}
                      rows={subRows}
                      checked={checked}
                      disabled={busy}
                      note={`${props.runner} reads them for the plan and for the PR of ${s.key}.`}
                      onToggle={(r, on) =>
                        on
                          ? policy.ask(askText(props.runner, [r], boxId(id, r)), () => tickSub(s.key, [r.id], true))
                          : tickSub(s.key, [r.id], false)
                      }
                      onAll={() => {
                        const todo = subRows.filter((r) => r.why === null && !checked.has(r.id));
                        const first = boxId(id, todo[0] ?? { id: "" });
                        policy.ask(askText(props.runner, todo, first), () => {
                          tickSub(
                            s.key,
                            todo.map((r) => r.id),
                            true,
                          );
                          requestAnimationFrame(() => document.getElementById(first)?.focus());
                        });
                      }}
                    />
                  ) : (
                    <p className="m-0 text-xs text-ink-2">No files.</p>
                  )}
                </section>
              );
            })}
        </div>
      )}
      {error && (
        <p role="alert" className="m-0 flex items-start gap-1.5 text-sm text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          {error}
        </p>
      )}
      <div className="sticky -bottom-3 z-[1] -mb-3 flex gap-2 bg-pane-2 pt-1 pb-3">
        <Button type="submit" size="sm" disabled={busy}>
          {read ? (busy ? "Starting…" : "Build this task") : busy ? "Reading…" : "Read the task"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={close}>
          Cancel
        </Button>
      </div>
      {policy.dialog}
    </form>
  );
}

const Row = memo(function Row(props: {
  r: TaskRowDto;
  now: number;
  selected: boolean;
  onSelect: (id: number) => void;
  onOpen: (id: number) => void;
}) {
  const { r } = props;
  const s = rowStatus(r);
  return (
    <li>
      <button
        type="button"
        id={`row-${r.id}`}
        data-row
        aria-current={props.selected ? "true" : undefined}
        className={cn(
          "grid w-full cursor-pointer gap-[3px] border-0 border-b bg-transparent px-4 py-(--row-y) text-left hover:bg-hover focus-visible:outline-offset-[-2px]",
          props.selected && "bg-sel hover:bg-sel",
        )}
        onClick={() => props.onSelect(r.id)}
        onDoubleClick={() => props.onOpen(r.id)}
      >
        <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span translate="no" className="shrink-0 font-mono text-ink-2">
            {r.key}
          </span>
          <span translate="no" className="min-w-0 truncate font-mono">
            {r.project}/{r.repo}
          </span>
          <time dateTime={new Date(r.updatedAt).toISOString()} className="ml-auto shrink-0 whitespace-nowrap">
            {ago(r.updatedAt, props.now)}
          </time>
        </span>
        <span title={r.title} className="min-w-0 truncate font-semibold">
          {r.title}
        </span>
        <span className={cn("flex min-w-0 items-center gap-1.5 text-sm text-ink-2", s.needsYou && "font-semibold text-turn")}>
          {s.needsYou && <CircleAlert aria-hidden className="size-[15px] shrink-0" />}
          <span className="truncate">{s.text}</span>
        </span>
      </button>
    </li>
  );
});
