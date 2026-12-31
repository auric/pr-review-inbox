// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Review server state through TanStack Query. Keys: ['brief', pr], ['runs'], ['runs', 'pr', pr], ['runs', 'slots'], ['run', id],
// ['raw', id], ['pr', pr, 'reply-drafts']. live.ts invalidates ['runs'] with its sub-keys and ['run', id] when SSE `changed` names
// the run, and ['pr', pr] and ['runs', 'pr', pr] when it names the PR.
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import type {
  AskDto,
  BriefDto,
  BriefInput,
  ItemActionInput,
  ItemConflict,
  QueueCancelInput,
  ReviewItemDto,
  ReviewQueueInput,
  RunConflict,
  RunDetail,
  RunDto,
  RunSetup,
  RunSlotsDto,
  RunWaitDto,
  SettingsDto,
  SlotRunDto,
} from "../../shared/dto";
import { api } from "../api";
import { ApiError, read } from "../shell/data";

const param = (id: number) => ({ param: { id: String(id) } });

export const useBrief = (pr: number) =>
  useQuery({ queryKey: ["brief", pr], queryFn: async () => read<BriefDto>(await api.api.prs[":id"].brief.$get(param(pr))) });

// A plain function, so a save from an unmounted composer still ends and updates the cache.
export async function putBrief(qc: QueryClient, pr: number, input: BriefInput) {
  const dto = await read<BriefDto>(await api.api.prs[":id"].brief.$put({ ...param(pr), json: input }));
  qc.setQueryData(["brief", pr], dto);
  return dto;
}

// Decision D2 (plan pr-view-v4): the profile of the last review start on any PR, per browser. It only sets the preselection of
// a brief that is not stored yet, so a blocked or absent storage gives null and keeps nothing.
const LAST_PROFILE = "rl:last-profile";
export function loadLastProfile(): string | null {
  try {
    return localStorage.getItem(LAST_PROFILE);
  } catch {
    return null;
  }
}
export function saveLastProfile(id: string) {
  try {
    localStorage.setItem(LAST_PROFILE, id);
  } catch {}
}

// review-queue.md section 6: "Dismiss for this pull request" on the review hint, per browser. Without storage it lasts until the PR closes.
const hintKey = (pr: number) => `rl:review-hint:${pr}`;
export function reviewHintDismissed(pr: number): boolean {
  try {
    return localStorage.getItem(hintKey(pr)) !== null;
  } catch {
    return false;
  }
}
export function dismissReviewHint(pr: number) {
  try {
    localStorage.setItem(hintKey(pr), "1");
    // The browser sends this event to the other tabs only. The line above the list counts again (shell/ReviewAll.tsx).
    dispatchEvent(new StorageEvent("storage", { key: hintKey(pr) }));
  } catch {}
}

// docs/plans/review-v2/spec.md section 1.1: "Save to the <name> profile" in the brief. The cache shows the change at once. The saves go out one after the other, and a queued save that a newer one replaces is skipped, so the last request
// carries every change.
export function useSaveProfile() {
  const qc = useQueryClient();
  const chain = useRef(Promise.resolve());
  const last = useRef(0);
  return useCallback(
    (id: string, patch: RunSetup, onError: (e: unknown) => void) => {
      const s = qc.getQueryData<SettingsDto>(["settings"]);
      if (!s) return;
      qc.setQueryData<SettingsDto>(["settings"], { ...s, profiles: s.profiles.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
      const mine = ++last.current;
      chain.current = chain.current.then(async () => {
        const now = qc.getQueryData<SettingsDto>(["settings"]);
        if (!now || mine !== last.current) return;
        try {
          const json = { baseUrl: now.baseUrl ?? "", caFile: now.caFile ?? "", profiles: now.profiles };
          const dto = await read<SettingsDto>(await api.api.settings.$put({ json }));
          if (mine === last.current) qc.setQueryData(["settings"], dto);
          // Meta never goes stale by itself. The Review button and the brief read the profiles from it.
          void qc.invalidateQueries({ queryKey: ["meta"] });
        } catch (e) {
          void qc.invalidateQueries({ queryKey: ["settings"] });
          onError(e);
        }
      });
    },
    [qc],
  );
}

export const usePrRuns = (pr: number) =>
  useQuery({ queryKey: ["runs", "pr", pr], queryFn: async () => read<RunDto[]>(await api.api.prs[":id"].runs.$get(param(pr))) });

// GET /api/runs: the 50 newest runs of all PRs, newest first.
export const useRuns = () => useQuery({ queryKey: ["runs"], queryFn: async () => read<RunDto[]>(await api.api.runs.$get()) });

// GET /api/runs/slots (spec.md section 6.26): the run limit and the pool runs, oldest first.
const SLOTS = ["runs", "slots"] as const;
export const slotsOf = (qc: QueryClient) => qc.getQueryData<RunSlotsDto>(SLOTS);
export const useRunSlots = () => useQuery({ queryKey: SLOTS, queryFn: async () => read<RunSlotsDto>(await api.api.runs.slots.$get()) });

// docs/plans/review-v2/review-queue.md section 7. Both answers hold the new slots, so the page shows them before the live update.
const useQueue = <A>(post: (a: A) => Promise<RunSlotsDto>) => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: post, onSuccess: (s) => void qc.setQueryData(SLOTS, s) });
};
// The click of the confirm "Review pull requests".
export const useQueueReviews = () =>
  useQueue(async (json: ReviewQueueInput) => read<RunSlotsDto>(await api.api.runs.queue.$post({ json })));
export const useQueueCancel = () =>
  useQueue(async (json: QueueCancelInput) => read<RunSlotsDto>(await api.api.runs.queue.cancel.$post({ json })));

// The server frees the slot of a run before or with its end write (jobs.ts). So an ended run holds no slot. The slots can refetch
// after the run detail. While a run row shows the end, the start controls (useSlots) must not refuse a start.
export async function getRun(qc: QueryClient, id: number) {
  const d = await read<RunDetail>(await api.api.runs[":id"].$get(param(id)));
  if (d.run.status !== "running")
    qc.setQueryData<RunSlotsDto>(SLOTS, (s) => {
      if (!s || ![...s.running, ...s.questions.running].some((r) => r.run === id)) return undefined;
      const rest = (list: SlotRunDto[]) => list.filter((r) => r.run !== id);
      const questions = { ...s.questions, running: rest(s.questions.running) };
      return { ...s, running: rest(s.running), questions, stops: Math.max(0, s.stops - 1) };
    });
  // The Ask panel must not show an ended question as running. Only the asks list holds the answer, so it reads again.
  const asks = ["pr", d.run.pr, "asks"];
  if (d.run.status !== "running" && qc.getQueryData<AskDto[]>(asks)?.some((a) => a.run.id === id && a.run.status === "running"))
    void qc.invalidateQueries({ queryKey: asks });
  return d;
}

export const useRun = (id: number | null) =>
  useQuery({ queryKey: ["run", id], enabled: id !== null, queryFn: ({ client }) => getRun(client, id ?? 0) });

// The raw output of an ended run does not change.
export const useRaw = (id: number, enabled: boolean) =>
  useQuery({
    queryKey: ["raw", id],
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const res = await api.api.runs[":id"].raw.$get(param(id));
      if (!res.ok) return read<string>(res);
      return res.text();
    },
  });

export const replyKey = (pr: number) => ["pr", pr, "reply-drafts"] as const;

// GET /api/prs/:id/reply-drafts (replies.md WP17): the newest unposted reply draft of each thread.
export const useReplyDrafts = (pr: number) =>
  useQuery({
    queryKey: replyKey(pr),
    queryFn: async () => read<ReviewItemDto[]>(await api.api.prs[":id"]["reply-drafts"].$get(param(pr))),
  });

// waiting: every start but "Ask the session" can wait. No run exists yet (docs/plans/review-v2/wait-for-slot.md section 8).
export type StartResult = { run: RunDto } | { conflict: RunConflict };
export type WaitStartResult = StartResult | RunWaitDto;
// The page shows a start that waits, so the server gives 202 with "waiting" instead of 409. The first one is for a body, the second one
// for a query. A review always can wait.
export const CAN_WAIT = { wait: true } as const;
export const CAN_WAIT_QUERY: { wait: "true"; profile?: string } = { wait: "true" };

// 409 with `running` names the run of the PR, or the oldest run of a full pool (A14, spec.md section 6.26). Any other 409 is an error.
export async function started(res: {
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
  text(): Promise<string>;
}): Promise<StartResult> {
  if (res.status !== 409) return { run: await read<RunDto>(res) };
  const text = await res.text();
  let body: Partial<RunConflict> = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (body.running) return { conflict: body as RunConflict };
  throw new ApiError(409, body.error ?? text);
}

// The detail of a run can show its end before the runs list does (jobs.ts NOTIFY_MS). A run leaves "running" only once, so the end wins.
export function showStarted(qc: QueryClient, pr: number, run: RunDto) {
  qc.setQueryData<RunDto[]>(["runs", "pr", pr], (old) => [
    run,
    ...(old ?? [])
      .filter((x) => x.id !== run.id)
      .map((x) => {
        const d = x.status === "running" ? qc.getQueryData<RunDetail>(["run", x.id])?.run : undefined;
        return d && d.status !== "running" ? { ...d, stale: x.stale } : x;
      }),
  ]);
}

// A 202 holds the run, or the place of the start in the waiting list.
export async function waitStarted(res: Parameters<typeof started>[0]): Promise<WaitStartResult> {
  if (res.status !== 202) return started(res);
  const body = await read<RunDto | RunWaitDto>(res);
  return "waiting" in body ? body : { run: body };
}

export function useStart<A, R extends WaitStartResult = StartResult>(pr: number, post: (a: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation<R, Error, A>({
    mutationFn: post,
    onSuccess: (r) => {
      // The caller moves the focus to the waiting note, so the slots come first.
      if ("waiting" in r) return qc.invalidateQueries({ queryKey: SLOTS });
      // A refused start shows that the slots data is old.
      if (!("run" in r)) return void qc.invalidateQueries({ queryKey: SLOTS });
      showStarted(qc, pr, r.run);
      qc.invalidateQueries({ queryKey: ["runs"] });
    },
  });
}

// A run start. profile: a profile for this run only. Absent: the brief profile.
export type RunStart = { threads?: number[]; profile?: string };
export const runBody = ({ threads, profile }: RunStart) => ({ ...(threads && { threads }), ...(profile && { profile }) });

// profile: a profile for this run only. Absent: the brief profile. setup: the checks and the volume for this run only.
export type ReviewStart = { profile?: string; setup?: RunSetup };
const reviewArgs = (pr: number, { profile, setup = {} }: ReviewStart) => ({
  ...param(pr),
  query: { ...(profile && { profile }) },
  json: setup,
});

// POST /api/prs/:id/review runs the stored brief.
export const useStartReview = (pr: number) =>
  useStart(pr, async (o: ReviewStart) => waitStarted(await api.api.prs[":id"].review.$post(reviewArgs(pr, o))));

// POST /api/prs/:id/rereview (plan r2 S-RR) reviews the commits since the newest review run and carries its open items.
export const useStartRereview = (pr: number) =>
  useStart(pr, async (o: ReviewStart) => waitStarted(await api.api.prs[":id"].rereview.$post(reviewArgs(pr, o))));

// POST /api/prs/:id/reply-run runs the stored brief as reply drafts. Absent threads: every thread where it is my turn.
// bulk: threads holds the threads of Draft replies that need a reply draft, not a pick (dto.ts replyRunInput).
export const useStartReplies = (pr: number) =>
  useStart(pr, async ({ bulk, ...o }: RunStart & { bulk?: boolean }) =>
    waitStarted(await api.api.prs[":id"]["reply-run"].$post({ ...param(pr), json: { ...runBody(o), ...(bulk && { bulk }), ...CAN_WAIT } })),
  );

export type ItemResult = { item: ReviewItemDto } | { conflict: ItemConflict };

// Item requests that are out. The post confirm reads the plan only after they end.
const sending = new Set<Promise<ItemResult>>();
export const itemsSettled = () => Promise.allSettled(sending);

export function sendItem(id: number, input: ItemActionInput): Promise<ItemResult> {
  const p = postItem(id, input).finally(() => sending.delete(p));
  sending.add(p);
  return p;
}

// POST /api/items/:id (WP12). 409 with `item`: the item changed in another page. The page then shows that item.
async function postItem(id: number, input: ItemActionInput): Promise<ItemResult> {
  const res = await api.api.items[":id"].$post({ ...param(id), json: input });
  if (res.status !== 409) return { item: await read<ReviewItemDto>(res) };
  const text = await res.text();
  let body: Partial<ItemConflict> = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (body.item) return { conflict: body as ItemConflict };
  throw new ApiError(409, body.error ?? text);
}

export function useCancelRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => read<{ cancelling: boolean }>(await api.api.runs[":id"].cancel.$post(param(id))),
    onSettled: (_, __, id) => qc.invalidateQueries({ queryKey: ["run", id] }),
  });
}
