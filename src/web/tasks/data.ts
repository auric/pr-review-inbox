// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Server state of the tasks (docs/plans/review-v2/spec.md sections 6.11 and 6.18.6). Keys: ['tasks'], ['task', id],
// ['task', id, 'diff', head], ['task', id, 'run', run], ['task', id, 'branch', prefix], ['task', id, 'pr-text', part, head],
// ['task-settings', project, repo],
// ['branches', project, repo, filter], ['task-profile', project, repo], ['task-repos', access], ['task-repos', access, q].
// live.ts refetches ['tasks'] and ['task', id] with the keys under it when SSE `changed` names the task.
import {
  keepPreviousData,
  type QueryClient,
  queryOptions,
  useMutation,
  useMutationState,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type {
  BlockedDraft,
  BranchCheckDto,
  BranchSearchDto,
  ItemActionInput,
  PartCommentsDto,
  RepoTaskSettingsDto,
  ReviewItemDto,
  RunDetail,
  RunDto,
  SpecDiffDto,
  TaskAllowInput,
  TaskAnswersInput,
  TaskCommandsInput,
  TaskContextDto,
  TaskCopiesDto,
  TaskCreateInput,
  TaskDiffDto,
  TaskDto,
  TaskIssueDto,
  TaskJiraMoveDto,
  TaskPartDto,
  TaskPlanInput,
  TaskProfileDto,
  TaskPrTextDto,
  TaskRepoListDto,
  TaskRowDto,
  TaskTransitionsDto,
  UncommittedDto,
} from "../../shared/dto";
import { MAX_REPLY_THREADS } from "../../shared/review";
import { REPO_LIST_MAX, type TaskCommand, type TaskDoc, type TaskEnd, type TaskSize } from "../../shared/task";
import { api } from "../api";
import { confirmPosts, fetchPlan, retryPost } from "../publish/data";
import { sendItem } from "../review/data";
import { ApiError, read } from "../shell/data";
import { partHeads, partRows, postStop, type ReplyPost, replyPlace, replyText } from "./model";

const id$ = (id: number) => ({ id: String(id) });

export const useTasks = () =>
  useQuery({ queryKey: ["tasks"], queryFn: async () => read<TaskRowDto[]>(await api.api.tasks.$get({ query: { state: "all" } })) });

export const useTask = (id: number | null) =>
  useQuery({
    queryKey: ["task", id],
    enabled: id !== null,
    queryFn: async () => read<TaskDto>(await api.api.tasks[":id"].$get({ param: id$(id ?? 0) })),
  });

export const useTaskDiff = (id: number, part: number, head: string | null, enabled: boolean) =>
  useQuery({
    queryKey: ["task", id, "diff", head],
    enabled: enabled && head !== null,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () =>
      read<TaskDiffDto>(await api.api.tasks[":id"].parts[":part"].diff.$get({ param: { id: String(id), part: String(part) } })),
  });

// "Accept the change" takes the files of the disk, so each mount reads them again.
export const useSpecDiff = (id: number, step: number) =>
  useQuery({
    queryKey: ["task", id, "spec-change", step],
    staleTime: 0,
    retry: false,
    queryFn: async () =>
      read<SpecDiffDto>(await api.api.tasks[":id"]["spec-change"][":step"].$get({ param: { id: String(id), step: String(step) } })),
  });

// The files change without a notice, so each mount reads them again.
const uncommitted = (id: number, part: number) =>
  queryOptions({
    queryKey: ["task", id, "uncommitted", part],
    staleTime: 0,
    queryFn: async () =>
      read<UncommittedDto>(await api.api.tasks[":id"].parts[":part"].uncommitted.$get({ param: { id: String(id), part: String(part) } })),
  });
// The repositories of the parts with changes that no commit holds. A folder that the app cannot read gives none.
export const useUncommitted = (id: number, parts: readonly number[]) => [
  ...new Set(useQueries({ queries: parts.map((p) => uncommitted(id, p)) }).flatMap((q) => q.data?.repos ?? [])),
];

// The server opens the folder that it knows for the repository, so the page sends no path.
export async function openTaskFolder(id: number, part: number, taskRepo: number) {
  const res = await api.api.tasks[":id"].parts[":part"].folders[":taskRepo"].open.$post({
    param: { id: String(id), part: String(part), taskRepo: String(taskRepo) },
  });
  if (!res.ok) await read(res);
}

// Each step can add a copy, so each mount reads the size again.
export const useCopies = (id: number) =>
  useQuery({
    queryKey: ["task", id, "copies"],
    staleTime: 0,
    queryFn: async () => read<TaskCopiesDto>(await api.api.tasks[":id"].copies.$get({ param: id$(id) })),
  });
export function useDeleteCopies(t: Pick<TaskDto, "id" | "version">) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => read<TaskDto>(await api.api.tasks[":id"].copies.$delete({ param: id$(t.id), json: { version: t.version } })),
    onSettled: () => qc.invalidateQueries({ queryKey: ["task", t.id] }),
  });
}

// spec.md section 6.12, the PR text of the open-PR dialog. Reading starts no run. taskRepo: the repository of one PR row
// (pr-texts-per-repo.md section 2.1). Absent: the main repository. head: the head of that repository.
const prTextKey = (id: number, part: number, taskRepo: number | undefined, head: string | null) =>
  ["task", id, "pr-text", part, taskRepo ?? null, head] as const;
export const usePrText = (id: number, part: number, head: string | null, enabled: boolean, taskRepo?: number) =>
  useQuery({
    queryKey: prTextKey(id, part, taskRepo, head),
    enabled: enabled && head !== null,
    queryFn: async () =>
      read<TaskPrTextDto>(
        await api.api.tasks[":id"].parts[":part"].describe.$get({
          param: { id: String(id), part: String(part) },
          query: { taskRepo },
        }),
      ),
  });

// Starts the run of the PR text, once per head. again: a new run after a run that ended. The answer replaces the read.
export function useStartPrText(id: number, part: number, taskRepo?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (again: boolean) =>
      read<TaskPrTextDto>(
        await api.api.tasks[":id"].parts[":part"].describe.$post({
          param: { id: String(id), part: String(part) },
          json: { again, ...(taskRepo !== undefined && { taskRepo }) },
        }),
      ),
    onSuccess: (d) => qc.setQueryData(prTextKey(id, part, taskRepo, d.head), d),
  });
}

// pushback.md section 6.23.12: start or stop the second opinion on the push-backs of a part. The task read shows its state and advice.
export function useAdvice(id: number) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["task", id] });
  const start = useMutation({
    mutationFn: async (part: number) =>
      read<{ run: number }>(await api.api.tasks[":id"].parts[":part"].advice.$post({ param: { id: String(id), part: String(part) } })),
    onSettled: done,
  });
  const stop = useMutation({
    mutationFn: async (run: number) =>
      read<{ cancelling: boolean }>(await api.api.tasks[":id"].runs[":run"].cancel.$post({ param: { id: String(id), run: String(run) } })),
    onSettled: done,
  });
  return { start, stop };
}

// find-commands.md section 2.5: "Find the commands" of a task, its Stop, and "Save the choices". decide returns the note of the
// commands that stay in the task only, else null.
export function useFindCommands(t: Pick<TaskDto, "id" | "version" | "project" | "repo">) {
  const qc = useQueryClient();
  const param = id$(t.id);
  const find = useMutation({
    mutationFn: async () => read<TaskDto>(await api.api.tasks[":id"]["find-commands"].$post({ param, json: { version: t.version } })),
    onSuccess: (dto) => qc.setQueryData(["task", t.id], dto),
    onError: () => qc.invalidateQueries({ queryKey: ["task", t.id] }),
  });
  const stop = useMutation({
    mutationFn: async (run: number) =>
      read<{ cancelling: boolean }>(await api.api.tasks[":id"].runs[":run"].cancel.$post({ param: { ...param, run: String(run) } })),
    onSettled: () => qc.invalidateQueries({ queryKey: ["task", t.id] }),
  });
  const decide = useMutation({
    mutationFn: async (a: { step: number; decisions: TaskCommandsInput["decisions"]; defaults: boolean }) => {
      const json = { version: t.version, decisions: a.decisions, ...(a.defaults && { defaults: true }) };
      const { defaultsNote, ...dto } = await read<TaskDto & { defaultsNote?: string }>(
        await api.api.tasks[":id"].commands[":step"].$post({ param: { ...param, step: String(a.step) }, json }),
      );
      qc.setQueryData(["task", t.id], dto);
      if (a.defaults) await qc.invalidateQueries({ queryKey: ["task-settings", t.project, t.repo] });
      return defaultsNote ?? null;
    },
    onError: () => qc.invalidateQueries({ queryKey: ["task", t.id] }),
  });
  return { find, stop, decide };
}

export const useTaskRun = (id: number, run: number | null) =>
  useQuery({
    queryKey: ["task", id, "run", run],
    enabled: run !== null,
    queryFn: async () =>
      read<RunDetail>(await api.api.tasks[":id"].runs[":run"].$get({ param: { id: String(id), run: String(run ?? 0) } })),
  });

// spec.md section 6.16.3: typing in the base picker waits this long before a read.
export const TYPE_WAIT_MS = 250;

function useDebounced<T>(value: T, ms: number): T {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}

// GET /api/repos/:project/:repo/branches: one page of the branch search. filter: the text of that page, for its no-match sentence.
// The list keeps the previous page while the next one loads.
export function useBranches(project: string, repo: string, text: string, enabled = true) {
  const filter = useDebounced(text, TYPE_WAIT_MS);
  return useQuery({
    queryKey: ["branches", project, repo, filter],
    enabled,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: async () => ({
      ...(await read<BranchSearchDto>(
        await api.api.repos[":project"][":repo"].branches.$get({ param: { project, repo }, query: { filter } }),
      )),
      filter,
    }),
  });
}

// GET /api/tasks/:id/branch (spec.md section 6.16.4): where the planned name exists on the server. prefix null: no valid prefix, so
// no read. checked: the prefix of the current answer, which a typed prefix reaches after the wait.
export function useBranchCheck(id: number, prefix: string | null) {
  const checked = useDebounced(prefix, TYPE_WAIT_MS);
  const q = useQuery({
    queryKey: ["task", id, "branch", checked],
    enabled: checked !== null,
    queryFn: async () => read<BranchCheckDto>(await api.api.tasks[":id"].branch.$get({ param: id$(id), query: { prefix: checked ?? "" } })),
  });
  return { ...q, checked };
}

const repoSettings$ = () => api.api.repos[":project"][":repo"]["task-settings"];

export const useRepoTaskSettings = (project: string, repo: string) =>
  useQuery({
    queryKey: ["task-settings", project, repo],
    queryFn: async () => read<RepoTaskSettingsDto>(await repoSettings$().$get({ param: { project, repo } })),
  });

// PUT /api/tasks/:id/commands (task-commands.md R3): the command list of the task. defaults: R8, "Also save it for new tasks". Returns
// the note of the commands that stay in the task only, else null.
export async function saveOwnCommands(
  qc: QueryClient,
  t: Pick<TaskDto, "id" | "version" | "project" | "repo">,
  commands: TaskCommand[],
  defaults: boolean,
): Promise<string | null> {
  const json = { version: t.version, commands, ...(defaults && { defaults }) };
  const { defaultsNote, ...dto } = await read<TaskDto & { defaultsNote?: string }>(
    await api.api.tasks[":id"].commands.$put({ param: id$(t.id), json }),
  );
  qc.setQueryData(["task", t.id], dto);
  if (defaults) await qc.invalidateQueries({ queryKey: ["task-settings", t.project, t.repo] });
  return defaultsNote ?? null;
}

// GET /api/tasks/profile (spec.md section 6.2): the profile that the Build form preselects for a repository. null: no request.
export const useTaskProfile = (r: { project: string; repo: string } | null) =>
  useQuery({
    queryKey: ["task-profile", r?.project, r?.repo],
    enabled: r !== null,
    queryFn: async () =>
      read<TaskProfileDto>(await api.api.tasks.profile.$get({ query: { project: r?.project ?? "", repo: r?.repo ?? "" } })),
  });

// GET /api/tasks/repos: one forge read of up to REPO_LIST_MAX repositories, only while the Build form or a Settings row is open.
// access "read": the repositories that the token can read, for the linked repositories (linked-repos.md section 7.1).
export const useTaskRepos = (enabled: boolean, access: "write" | "read" = "write") =>
  useQuery({
    queryKey: ["task-repos", access],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => read<TaskRepoListDto>(await api.api.tasks.repos.$get({ query: access === "read" ? { access } : {} })),
  });

// The least text that searches the server past the cap (taskRepoListInput).
export const REPO_SEARCH_MIN = 2;

// GET /api/tasks/repos with q: one forge search after the typing wait, only when the list stopped at REPO_LIST_MAX. setText takes the
// text of the field. repos: the found repositories of the newest search. note: the state of the search, for the field. first: the text of
// the first search. complete: the server gave every match of the newest search.
export function useRepoSearch(cut: boolean, access: "write" | "read" = "write", first = "") {
  const [text, setText] = useState(first);
  const q = useDebounced(text.trim(), TYPE_WAIT_MS);
  const on = cut && q.length >= REPO_SEARCH_MIN;
  const found = useQuery({
    queryKey: ["task-repos", access, q],
    enabled: on,
    staleTime: 5 * 60_000,
    queryFn: async () => read<TaskRepoListDto>(await api.api.tasks.repos.$get({ query: access === "read" ? { access, q } : { q } })),
  });
  // The typed text runs ahead of the search during the wait, so the field says that it searches.
  const searching = cut && text.trim().length >= REPO_SEARCH_MIN && (text.trim() !== q || found.isFetching);
  const note = !cut
    ? null
    : searching
      ? "Searching all repositories…"
      : on && found.error
        ? `Cannot search the repositories. ${found.error.message}`
        : `The list stops at ${REPO_LIST_MAX} repositories. Type ${REPO_SEARCH_MIN} or more characters to search all of them.`;
  return { text, setText, repos: (on && found.data?.repos) || [], complete: on && found.data?.complete === true, searching, note };
}

// POST /api/tasks: 201 with a new task, or 200 with the open task of the same key.
export async function createTask(input: TaskCreateInput): Promise<TaskDto> {
  return read<TaskDto>(await api.api.tasks.$post({ json: input }));
}

// POST /api/tasks/issue (spec.md section 6.17): the summary and the attachments of a key. One tracker read on the user's click.
export async function readIssue(key: string): Promise<TaskIssueDto> {
  return read<TaskIssueDto>(await api.api.tasks.issue.$post({ json: { key } }));
}

// The issue tracker of a task: meta gives its id, and its id names the tracker routes of a task (spec.md section 6.20.12).
export type TrackerId = TaskContextDto["source"];

// POST /api/tasks/:id/<tracker>-check (spec.md section 6.20.12): the status read when the Task view opens. The server reads at most
// once per minute, so each open may call it.
export async function checkTracker(qc: QueryClient, id: number, source: TrackerId): Promise<void> {
  const dto = await read<TaskDto>(await api.api.tasks[":id"][`${source}-check`].$post({ param: id$(id) }));
  qc.setQueryData(["task", id], dto);
}

// GET /api/tasks/:id/<tracker>/:key/transitions: the moves that the tracker offers for the key now. A read only.
export async function readTransitions(id: number, source: TrackerId, key: string): Promise<TaskTransitionsDto> {
  return read<TaskTransitionsDto>(await api.api.tasks[":id"][source][":key"].transitions.$get({ param: { id: String(id), key } }));
}

// POST /api/tasks/:id/<tracker>/:key/transitions: the only tracker write. Only the confirm of the move dialog calls it.
export async function moveIssue(qc: QueryClient, id: number, source: TrackerId, key: string, transition: string) {
  const dto = await read<TaskJiraMoveDto>(
    await api.api.tasks[":id"][source][":key"].transitions.$post({ param: { id: String(id), key }, json: { id: transition } }),
  );
  qc.setQueryData(["task", id], dto.task);
  return dto;
}

// PUT /api/tasks/:id/files/:att (spec.md section 6.17): a tick downloads the file once and includes it. The answer holds the task.
export async function putTaskFile(qc: QueryClient, id: number, att: string, include: boolean): Promise<TaskDto> {
  const dto = await read<TaskDto>(await api.api.tasks[":id"].files[":att"].$put({ param: { id: String(id), att }, json: { include } }));
  qc.setQueryData(["task", id], dto);
  return dto;
}

// POST /api/tasks/:id/external/:item (docs/plans/task-builder-v2.md section 11.4): done, waive, or reopen one checklist step.
export async function postExternal(qc: QueryClient, t: TaskDto, item: number, action: "done" | "waive" | "reopen"): Promise<TaskDto> {
  const dto = await read<TaskDto>(
    await api.api.tasks[":id"].external[":item"].$post({
      param: { id: String(t.id), item: String(item) },
      json: { version: t.version, action },
    }),
  );
  qc.setQueryData(["task", t.id], dto);
  return dto;
}

// POST /api/tasks/:id/asks/:ask (docs/plans/task-builder-v2.md section 11.3): change one assumption of the runner. A change sends Tell
// <runner> with the new answer.
export async function postAsk(
  qc: QueryClient,
  t: TaskDto,
  ask: number,
  input: { action: "change"; option?: number; text?: string },
): Promise<TaskDto> {
  const dto = await read<TaskDto>(
    await api.api.tasks[":id"].asks[":ask"].$post({
      param: { id: String(t.id), ask: String(ask) },
      json: { version: t.version, ...input },
    }),
  );
  qc.setQueryData(["task", t.id], dto);
  return dto;
}

// A 409 of a task mutation holds the current task (TaskConflict). The view takes it, so the next click sends the new version.
export type TaskAction =
  | { kind: "answers"; input: Omit<TaskAnswersInput, "version"> }
  | { kind: "plan"; input: Omit<TaskPlanInput, "version"> }
  // taskRepo: a repository of the task other than the main one (spec.md section 6.16.3).
  | { kind: "base"; branch: string; taskRepo?: number }
  // spec.md section 6.16.5: Add or Skip of a proposed repository.
  | { kind: "repo"; taskRepo: number; add: boolean }
  | { kind: "docs"; doc: TaskDoc; text: string }
  | { kind: "size"; size: TaskSize }
  | { kind: "stop" | "reopen" }
  // task-stops.md section 3.2: Finish and Abandon.
  | { kind: "close"; as: TaskEnd }
  // ps4-plan.md section 4: leave gives back the reason before a follow-up in ready, disarm cancels an armed usage resume, and part ends
  // the hold of that part. ps5-plan.md D2 and D3: without is "Go on without these fixes", and setup with part is "Run setup again".
  // fix-setup-checks.md section 5.3: repair with part is the repair button "Let <runner> find a fix". The server refuses part together
  // with any other option (400). checks is "Run the checks again" of a red check reason: no fix run starts.
  | { kind: "resume"; option?: "leave" | "disarm" | "without" | "setup" | "repair" | "checks"; part?: number }
  // ps4-plan.md section 4: Hold, Skip, and Start again of one part.
  | { kind: "hold" | "skip" | "restart"; part: number }
  // skip-check.md section 7: "Skip for this part" of a red check with the step of the reason, and its Undo with skip false.
  | { kind: "skip-check"; part: number; command: string; skip: boolean; step?: number }
  // ps5-plan.md D1: "Change the limit" sets the line limit of the task.
  | { kind: "limit"; lineBudget: number }
  // The note of the next runner steps. An empty text removes the note.
  | { kind: "note"; note: string }
  | { kind: "change"; step: number; accept: boolean }
  // spec.md section 6.12: text holds the title and the description of the dialog. Absent: the template text.
  | { kind: "pr"; part: number; reviewers: string[]; text?: PrOwnText }
  // spec.md section 6.16.8: "Push and open N PRs" and the retry of some rows (202), and "Point <parent> at the merged commit". Each row
  // carries the text of its own PR (pr-texts-per-repo.md section 2.1).
  | { kind: "prs"; part: number; rows: ({ taskRepo: number; reviewers: string[] } & Partial<PrOwnText>)[] }
  | { kind: "pointer"; taskPr: number; newest?: true; leave?: string }
  | { kind: "fix"; part: number; points?: number[] }
  // spec.md section 6.21.4: the choice for each command that the step asks to allow (202).
  | { kind: "allow"; step: number; decisions: TaskAllowInput["decisions"]; shellWarning?: true }
  // add-repo.md section 5.3: the answer to the repository request of the step (202). add null: "Go on without it". base absent: the
  // server picks it.
  | { kind: "repo-ask"; step: number; add: { project: string; repo: string; base?: string } | null }
  // fix-setup-checks.md section 7: Approve or Discard for each command change of the repair step (202 after an Approve).
  // task-commands.md R8: defaults is "Also save it for new tasks of <repo>".
  | { kind: "commands"; step: number; decisions: TaskCommandsInput["decisions"]; defaults?: true }
  // spec.md section 6.18.6: a send of the Tell box, "Update from <base>", and "Undo the update". part: the focused part of a task
  // with sub-tasks (spec.md section 6.20.12); absent takes the part of the current state.
  | { kind: "instruct"; text: string; part?: number }
  // their-commits: "Get their commits" (get-commits.md).
  | { kind: "update" | "undo" | "their-commits"; part: number }
  // spec.md section 6.18.5: the base check before the PR dialog.
  | { kind: "base-check" }
  // spec.md section 6.20.12: "Ask the runner again" of the plan screen, the part routes, and "Read the tracker again".
  | { kind: "plan-again"; text: string; add?: true }
  | { kind: "push"; part: number }
  // spec-pr-path.md SP-6: move confirms the move of the PR of code part 1 from the spec branch.
  | { kind: "drop"; part: number; move?: true }
  | { kind: "move"; part: number; push?: true }
  | { kind: "start"; part: number }
  | { kind: "tracker-read"; source: TrackerId }
  // spec.md section 6.38: "Stop opening PRs by itself".
  | { kind: "end-grant" }
  // ps6-ps7-plan.md section 3: the threads of the Fix groups of the sorted PR comments.
  | { kind: "comments"; part: number; prs: { pr: number; threads: number[] }[] }
  // jenkins-logs.md section 5: the pasted end of the log of a failed build of a PR, and the fix of its finding. Without log, the app
  // reads it from the CI server, and signal ends that read (JL-3).
  | { kind: "ci"; part: number; pr: number; build: string | null; log?: string; signal?: AbortSignal }
  | { kind: "ci-fix"; part: number; step: number };

// The title without the key prefix and the description without the app lines (spec.md section 6.12).
export type PrOwnText = { title?: string; description: string };

// Each step of a task moves its version, and the page reads the new one a moment later. So a refused save goes again with the new
// version, but only while the server still has the note that the user saw.
async function saveNote(t: TaskDto, note: string): Promise<TaskDto> {
  const { ":id": tasks } = api.api.tasks;
  const param = id$(t.id);
  let { version } = t;
  for (let left = 2; ; left--)
    try {
      return await read<TaskDto>(await tasks.note.$put({ param, json: { version, note } }));
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || !left) throw e;
      const now = await read<TaskDto>(await tasks.$get({ param }));
      if (now.version === version || now.note !== t.note) throw e;
      version = now.version;
    }
}

// spec.md section 6.38, AC-PRG20. A running step moves the version often, and the stop holds for each version, so a refused stop goes again
// with the new one.
async function endGrant(t: TaskDto): Promise<TaskDto> {
  const tasks = api.api.tasks[":id"];
  const param = id$(t.id);
  let { version } = t;
  for (let left = 3; ; left--)
    try {
      return await read<TaskDto>(await tasks["auto-open"].$delete({ param, json: { version } }));
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || !left) throw e;
      ({ version } = await read<TaskDto>(await tasks.$get({ param })));
    }
}

export async function send(t: TaskDto, a: TaskAction): Promise<TaskDto> {
  const param = id$(t.id);
  const version = t.version;
  const tasks = api.api.tasks[":id"];
  switch (a.kind) {
    case "answers":
      return read(await tasks.answers.$post({ param, json: { version, ...a.input } }));
    case "plan":
      return read(await tasks.plan.$post({ param, json: { version, ...a.input } }));
    // 200, or 202 when the plan runs again on the new base. Both hold the task.
    case "base":
      return read(
        await tasks.base.$put({ param, json: { version, branch: a.branch, ...(a.taskRepo !== undefined && { taskRepo: a.taskRepo }) } }),
      );
    // 202 after Add (the plan runs again), 200 after Skip.
    case "repo":
      return read(
        await tasks.repos[":taskRepo"].$post({ param: { ...param, taskRepo: String(a.taskRepo) }, json: { version, add: a.add } }),
      );
    case "docs":
      return read(await tasks.docs.$put({ param, json: { version, doc: a.doc, text: a.text } }));
    case "size":
      return read(await tasks.size.$post({ param, json: { version, size: a.size } }));
    case "stop":
      return read(await tasks.stop.$post({ param, json: { version } }));
    case "resume":
      return read(
        await tasks.resume.$post({
          param,
          json: { version, ...(a.option && { option: a.option }), ...(a.part !== undefined && { part: a.part }) },
        }),
      );
    case "hold":
      return read(await tasks.parts[":part"].hold.$post({ param: { ...param, part: String(a.part) }, json: { version } }));
    case "skip":
      return read(await tasks.parts[":part"].skip.$post({ param: { ...param, part: String(a.part) }, json: { version } }));
    case "skip-check":
      return read(
        await tasks.parts[":part"]["skip-check"].$post({
          param: { ...param, part: String(a.part) },
          json: { version, command: a.command, skip: a.skip, ...(a.step !== undefined && { step: a.step }) },
        }),
      );
    case "restart":
      return read(await tasks.parts[":part"].restart.$post({ param: { ...param, part: String(a.part) }, json: { version } }));
    // task-stops.md section 3.5: Abandon stops the work on the server and waits for its end, at most 30 s.
    case "close":
      return read(await tasks.close.$post({ param, json: { version, as: a.as } }));
    case "reopen":
      return read(await tasks.reopen.$post({ param, json: { version } }));
    case "limit":
      return read(await tasks.limit.$post({ param, json: { version, lineBudget: a.lineBudget } }));
    case "note":
      return saveNote(t, a.note);
    case "end-grant":
      return endGrant(t);
    case "change":
      return read(
        await tasks["spec-change"][":step"].$post({ param: { ...param, step: String(a.step) }, json: { version, accept: a.accept } }),
      );
    case "pr":
      return read(
        await tasks.parts[":part"].pr.$post({
          param: { ...param, part: String(a.part) },
          json: { version, reviewers: a.reviewers, ...a.text },
        }),
      );
    case "prs":
      return read(await tasks.parts[":part"].prs.$post({ param: { ...param, part: String(a.part) }, json: { version, rows: a.rows } }));
    case "pointer":
      return read(
        await tasks.prs[":taskPr"].pointer.$post({
          param: { ...param, taskPr: String(a.taskPr) },
          json: { version, ...(a.newest && { newest: a.newest }), ...(a.leave !== undefined && { leave: a.leave }) },
        }),
      );
    case "fix":
      return read(
        await tasks.parts[":part"].fix.$post({
          param: { ...param, part: String(a.part) },
          json: { version, ...(a.points && { points: a.points }) },
        }),
      );
    case "allow":
      return read(
        await tasks.allow.$post({
          param,
          json: { version, step: a.step, decisions: a.decisions, ...(a.shellWarning && { shellWarning: a.shellWarning }) },
        }),
      );
    case "repo-ask":
      return read(
        await tasks["repo-ask"].$post({
          param,
          json: a.add ? { version, step: a.step, choice: "add", ...a.add } : { version, step: a.step, choice: "refuse" },
        }),
      );
    case "commands":
      return read(
        await tasks.commands[":step"].$post({
          param: { ...param, step: String(a.step) },
          json: { version, decisions: a.decisions, ...(a.defaults && { defaults: a.defaults }) },
        }),
      );
    case "instruct":
      return read(
        await tasks.instructions.$post({ param, json: { version, text: a.text, ...(a.part !== undefined && { part: a.part }) } }),
      );
    case "update":
      return read(await tasks.parts[":part"].update.$post({ param: { ...param, part: String(a.part) }, json: { version } }));
    case "undo":
      return read(await tasks.parts[":part"].update.undo.$post({ param: { ...param, part: String(a.part) }, json: { version } }));
    case "their-commits":
      return read(await tasks.parts[":part"]["their-commits"].$post({ param: { ...param, part: String(a.part) }, json: { version } }));
    case "base-check":
      return read(await tasks["base-check"].$post({ param }));
    case "plan-again":
      return read(await tasks["plan-again"].$post({ param, json: { version, text: a.text, ...(a.add && { add: true as const }) } }));
    case "push":
      return read(await tasks.parts[":part"].push.$post({ param: { ...param, part: String(a.part) }, json: { version } }));
    case "drop":
      return read(
        await tasks.parts[":part"].drop.$post({
          param: { ...param, part: String(a.part) },
          json: { version, ...(a.move && { move: a.move }) },
        }),
      );
    case "move":
      return read(
        await tasks.parts[":part"].move.$post({
          param: { ...param, part: String(a.part) },
          json: { version, ...(a.push && { push: a.push }) },
        }),
      );
    case "start":
      return read(await tasks.parts[":part"].start.$post({ param: { ...param, part: String(a.part) }, json: { version, override: true } }));
    case "tracker-read":
      return read(await tasks[`${a.source}-read`].$post({ param, json: { version } }));
    case "comments":
      return read(await tasks.parts[":part"].comments.$post({ param: { ...param, part: String(a.part) }, json: { version, prs: a.prs } }));
    case "ci":
      return read(
        await tasks.parts[":part"].ci.$post(
          {
            param: { ...param, part: String(a.part) },
            json: { version, pr: a.pr, build: a.build, ...(a.log !== undefined && { log: a.log }) },
          },
          { ...(a.signal && { init: { signal: a.signal } }) },
        ),
      );
    case "ci-fix":
      return read(await tasks.parts[":part"].ci.fix.$post({ param: { ...param, part: String(a.part) }, json: { version, step: a.step } }));
  }
}

// Every task mutation. A success and a 409 with the current task both refresh the cached task.
export function useTaskAction(t: TaskDto | undefined, kept?: { mutationKey: readonly unknown[]; gcTime: number }) {
  const qc = useQueryClient();
  return useMutation({
    ...kept,
    mutationFn: async (a: TaskAction) => {
      if (!t) throw new ApiError(409, "The task is not loaded yet.");
      return send(t, a);
    },
    onSuccess: (dto) => {
      qc.setQueryData(["task", dto.id], dto);
      qc.invalidateQueries({ queryKey: ["tasks"] });
    },
    onError: () => {
      if (t) qc.invalidateQueries({ queryKey: ["task", t.id] });
    },
  });
}

// The answer to a request of a step: repo-ask (add-repo.md section 5.3), or step-answer for an allow request and a command proposal. An
// add can take minutes, and the user can open another task meanwhile. So the running send and its error live in the mutation cache and
// not in the view, until the next send or an edit of the form.
export function useKeptAnswer(t: TaskDto, name: "repo-ask" | "step-answer") {
  const cache = useQueryClient().getMutationCache();
  const mutationKey = [name, t.id];
  const { mutate } = useTaskAction(t, { mutationKey, gcTime: Number.POSITIVE_INFINITY });
  const last = useMutationState({ filters: { mutationKey, exact: true } }).at(-1);
  const clear = () => {
    for (const m of cache.findAll({ mutationKey, exact: true })) cache.remove(m);
  };
  return {
    pending: last?.status === "pending",
    sent: last?.variables as TaskAction | undefined,
    error: last?.error ?? null,
    clear,
    send: (...a: Parameters<typeof mutate>) => {
      clear();
      mutate(...a);
    },
  };
}

// spec.md section 6.35: Undo of Close in the toast. t: the task from the cache at click time, because the toast outlives the view.
export async function reopenTask(qc: QueryClient, t: TaskDto): Promise<TaskDto> {
  try {
    const dto = await send(t, { kind: "reopen" });
    qc.setQueryData(["task", dto.id], dto);
    qc.invalidateQueries({ queryKey: ["tasks"] });
    return dto;
  } catch (e) {
    qc.invalidateQueries({ queryKey: ["task", t.id] });
    throw e;
  }
}

// ---------- PR comments of a task PR (ps6-ps7-plan.md section 1 items 3 and 7) ----------

const pr$ = (pr: number) => ({ param: { id: String(pr) } });
// "Sort the comments": the reply run of the PR for the threads that wait for a sort (POST /api/prs/:id/reply-run). bulk: the run keeps
// the drafts of the user. A run takes at most MAX_REPLY_THREADS threads.
export const sortComments = async (pr: number, threads: readonly number[]) =>
  read<RunDto>(
    await api.api.prs[":id"]["reply-run"].$post({ ...pr$(pr), json: { threads: threads.slice(0, MAX_REPLY_THREADS), bulk: true } }),
  );
// Item actions on one draft in order, each with the revision that the last one left. A refusal throws, and the later ones do not run.
type StepOf<A> = A extends unknown ? Omit<A, "revision"> : never;
export async function actOnDraft(it: ReviewItemDto, steps: readonly StepOf<ItemActionInput>[]): Promise<ReviewItemDto> {
  let now = it;
  for (const step of steps) {
    const r = await sendItem(it.id, { ...step, revision: now.revision } as ItemActionInput);
    if ("conflict" in r) throw new Error(r.conflict.error);
    now = r.item;
  }
  return now;
}
// verdict-talk.md section 4.2: "Change the plan and fix" takes the waiting verdict rev of draft it with its plan change. Undo drops the change
// and keeps the verdict. Each one rejects with the 409 sentence.
export const takePlanChange = async (t: Pick<TaskDto, "id" | "version">, it: ReviewItemDto, rev: ReviewItemDto) =>
  read<TaskDto>(
    await api.api.tasks[":id"]["plan-changes"].$post({
      param: id$(t.id),
      json: { version: t.version, item: rev.id, revision: rev.revision, draft: it.revision },
    }),
  );
export const undoPlanChange = async (t: Pick<TaskDto, "id" | "version">, change: number) =>
  read<TaskDto>(
    await api.api.tasks[":id"]["plan-changes"][":ask"].$delete({
      param: { id: String(t.id), ask: String(change) },
      json: { version: t.version },
    }),
  );
// A draft for an older message answers the newest one first. The message must be the one on the page.
export const toNewest = (x: ReplyPost["x"]) => (x.state === "again" ? [{ action: "reply-to-newest" as const, seen: x.last }] : []);

// Why the post plan leaves an accepted reply out (publish/outbox.ts blockedDrafts).
function blockedText(b: BlockedDraft | undefined): string {
  switch (b?.reason) {
    case "unpushed":
      return `The server does not show the commit ${b.commit} yet. Post the reply again later.`;
    case "commit-gone":
      return `The commit ${b.commit} is not on the branch any more.`;
    case "out-of-date":
      return "The comment changed.";
    case "resolved-since":
      return "The thread is resolved.";
    default:
      return "The reply changed.";
  }
}

// docs/plans/review-v2/task-comments.md section 3.5. The confirm is the acceptance: accept each listed reply with its shown revision, push,
// then post only the listed replies, each on its own PR. An accept closes the thread for a send of another tab, so the read after it sees
// every send that came first. A change before the push throws, and nothing is pushed or posted. A failed push throws too (build-record.md
// section 15.3). After the push, a reply that changed stays, and the others post. The outbox takes one revision once, so a new click never
// posts a reply twice. task, part, and list: as the confirm showed them. named: the part has several PRs. mark: the setting for the AI
// mark, for the text of the confirm. Returns the text of what did not post, or null.
export async function postReplies(o: {
  task: TaskDto;
  part: TaskPartDto;
  list: readonly ReplyPost[];
  named: boolean;
  mark: boolean;
  push: boolean;
}): Promise<string | null> {
  const { list } = o;
  const at = (p: ReplyPost) => replyPlace(p, o.named);
  const stop = (why: string) => new Error(`${why} Nothing was ${o.push ? "pushed or posted" : "posted"}. Check the replies again.`);
  const get = async () => {
    const task = await read<TaskDto>(await api.api.tasks[":id"].$get({ param: id$(o.task.id) }));
    return { task, part: task.parts.find((x) => x.id === o.part.id) };
  };
  const cur = await get();
  if (o.push && (!cur.part || partHeads(cur.task, cur.part) !== partHeads(o.task, o.part)))
    throw stop(`The commits of ${o.part.branch} changed.`);
  for (const p of list) {
    const why = postStop(p, cur.part, [p.of.head], null);
    if (why) throw stop(`${at(p)}: ${why}`);
  }
  const revisions = new Map<ReplyPost, number>();
  for (const p of list) {
    if (p.x.post) continue;
    const steps = [...toNewest(p.x), ...(p.x.draft.status === "accepted" ? [] : [{ action: "accept" as const }])];
    const it = await actOnDraft(p.x.draft, steps).catch((e: Error) => {
      throw stop(`${at(p)}: ${e.message}`);
    });
    revisions.set(p, it.revision);
  }
  if (o.push)
    try {
      await send(cur.task, { kind: "push", part: o.part.id });
    } catch (e) {
      throw new Error(`${(e as Error).message} No reply was posted.`);
    }
  const now = (await get()).part;
  const pushed = (c: PartCommentsDto) =>
    partRows(o.task, o.part).find((r) => r.project === c.project && r.repo === c.repo)?.head ?? o.part.head;
  const out: string[] = [];
  const not: string[] = [];
  const keep = (p: ReplyPost, why: string) => not.push(`${at(p)}: ${why}`);
  for (const [pr, all] of Map.groupBy(list, (p) => p.of.pr)) {
    const ps = all.filter((p) => {
      const why = postStop(p, now, o.push ? [p.of.head, pushed(p.of)] : [p.of.head], revisions.get(p) ?? null);
      if (why) keep(p, why);
      return !why;
    });
    for (const p of ps)
      if (p.x.post)
        await retryPost(p.x.post.id).then(
          () => out.push(at(p)),
          (e: Error) => keep(p, e.message),
        );
    const drafts = ps.filter((p) => !p.x.post);
    if (!drafts.length) continue;
    let ready: ReplyPost[] = [];
    try {
      const plan = await fetchPlan(pr, true);
      ready = drafts.filter((p) => {
        const { id } = p.x.draft;
        const post = plan.posts.find((x) => x.items.some((i) => i.id === id && i.revision === revisions.get(p)));
        const same = post?.body === replyText(p, o.mark);
        if (!same) keep(p, blockedText(plan.blocked?.find((b) => b.item === id)));
        return same;
      });
      if (ready.length)
        await confirmPosts(
          pr,
          ready.map((p) => ({ id: p.x.draft.id, revision: revisions.get(p) as number })),
          true,
        );
      out.push(...ready.map(at));
    } catch (e) {
      for (const p of ready.length ? ready : drafts) keep(p, (e as Error).message);
    }
  }
  if (!not.length) return null;
  return `${out.length} of ${list.length} replies went out${out.length ? `: ${out.join("; ")}` : ""}. ${not.join(" ")}`;
}
