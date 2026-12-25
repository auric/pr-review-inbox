// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Server state through TanStack Query. Keys: ['prs'], ['prs', 'archive'], ['pr', id], ['status'], ['settings'], ['meta'], ['task-preview', ...].
// An invalidation of ['prs'] also refreshes ['prs', 'archive'].
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { toast } from "@/components/ui/toast";
import type {
  CheckpointDto,
  Claimed,
  FollowState,
  PointerLeave,
  PrDetail,
  PrRow,
  ReviewStatusResult,
  reviewStatusInput,
  SettingsDto,
  SettingsInput,
  SyncStatus,
} from "../../shared/dto";
import { api } from "../api";
import type { AckItem } from "../pr/ack";
import { ARCHIVED_TEXT, failText, prKey, restoreWords, unfollowText } from "./model";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    // The server restarted and the page holds an old session token.
    readonly stale = false,
    // TaskConflict field: the part of the form that the refusal is about.
    readonly field?: "branch",
    // TaskConflict leave: the commits that a confirm leaves out.
    readonly leave?: PointerLeave,
    // TaskConflict paste: the app could not read the build log, so the user can paste it.
    readonly paste?: true,
  ) {
    super(message);
  }
}

// A rejected fetch means that the local server does not answer.
export const isStopped = (e: unknown) => e instanceof TypeError;
export const isStale = (e: unknown) => e instanceof ApiError && e.stale;

// The hc client response. Its type is not a DOM Response.
type Res = { ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> };

// Retries only failures that can pass: not a stopped server, not an answer from the server.
export const retry = (n: number, e: unknown) => !isStopped(e) && !(e instanceof ApiError) && n < 2;

export async function read<T>(res: Res): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  throw refusal(res.status, await res.text());
}

// The error of a failed answer. A caller that reads the body itself uses it too, so no page shows the code session_stale.
export function refusal(status: number, text: string): ApiError {
  if (status === 403 && text === "session_stale") return new ApiError(403, "The service restarted. Reload the page.", true);
  let body: { error?: string; field?: "branch"; leave?: PointerLeave; paste?: true } = {};
  try {
    body = JSON.parse(text) ?? {};
  } catch {}
  return new ApiError(status, body.error ?? (text || `Request failed (${status}).`), false, body.field, body.leave, body.paste);
}

export type Status = { sync: SyncStatus; dashboard: CheckpointDto | null };

export const usePrs = () => useQuery({ queryKey: ["prs"], queryFn: async () => read<PrRow[]>(await api.api.prs.$get()) });
export const useArchived = (enabled: boolean) =>
  useQuery({ queryKey: ["prs", "archive"], enabled, queryFn: async () => read<PrRow[]>(await api.api.archive.$get()) });
export const useStatus = () => useQuery({ queryKey: ["status"], queryFn: async () => read<Status>(await api.api.status.$get()) });
export const useSettings = () =>
  useQuery({ queryKey: ["settings"], queryFn: async () => read<SettingsDto>(await api.api.settings.$get()) });

export const usePr = (id: number, enabled = true) =>
  useQuery({
    queryKey: ["pr", id],
    enabled,
    queryFn: async () => read<PrDetail>(await api.api.prs[":id"].$get({ param: { id: String(id) } })),
  });

// plan v3 section 2: the last visit. The detail keeps the previous value for "N new since".
export const sendSeen = async (id: number) =>
  read<{ id: number; seenAt: number }>(await api.api.prs[":id"].seen.$post({ param: { id: String(id) } }));

// The PRs that were marked unread. Their open detail sends no ack until the PR opens again (useAck).
export const acksHeld = new Set<number>();

// Mark unread: the newest message of the PR is unread again, and its seen time goes back to never.
export function useMarkUnread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id }: { id: number; label: string }) => {
      acksHeld.add(id);
      return read<{ id: number; seenAt: null }>(await api.api.prs[":id"].unread.$post({ param: { id: String(id) } }));
    },
    onSuccess: (_, { label }) => toast.add({ title: `Marked ${label} unread` }),
    onError: (e, { id }) => {
      acksHeld.delete(id);
      toast.add({ title: "Mark unread failed", description: failText(e, "page") });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["prs"] }),
  });
}

export const claimEvents = async () => read<Claimed[]>(await api.api.notifications.claim.$post());

// keepalive: the request also completes when the page closes.
export const sendRead = async (pr: number, items: AckItem[]) =>
  read<{ updated: number }>(await api.api.read.$post({ json: { pr, items } }, { init: { keepalive: true } }));

// Follow also clears archived_at and starts a check.
const postFollow = async (id: number, followed: boolean) =>
  read<FollowState>(await api.api.prs[":id"].follow.$post({ param: { id: String(id) }, json: { followed } }));

const postArchive = async (id: number, archived: boolean) =>
  read<FollowState>(await api.api.prs[":id"].archive.$post({ param: { id: String(id) }, json: { archived } }));

const undoFailed = (e: Error) => toast.add({ title: "Undo failed", description: failText(e, "page") });

// An unfollow can take the PR out of every view but Archive, so its toast offers Undo.
export function useFollow() {
  const qc = useQueryClient();
  const refresh = (id: number) => {
    qc.invalidateQueries({ queryKey: ["prs"] });
    qc.invalidateQueries({ queryKey: ["pr", id] });
  };
  return useMutation({
    mutationFn: ({ pr, followed }: { pr: PrRow; followed: boolean }) => postFollow(pr.id, followed),
    onSuccess: (_, { pr, followed }) => {
      if (followed) return;
      toast.add({
        title: `Stopped following ${prKey(pr)}`,
        description: unfollowText(pr),
        actionProps: { children: "Undo", onClick: () => postFollow(pr.id, true).then(() => refresh(pr.id), undoFailed) },
      });
    },
    onError: (e, { followed }) => toast.add({ title: followed ? "Follow failed" : "Unfollow failed", description: failText(e, "page") }),
    onSettled: (_, __, { pr }) => refresh(pr.id),
  });
}

export type ReviewStatus = z.infer<typeof reviewStatusInput>["status"];

export const sendReviewStatus = async (id: number, status: ReviewStatus) =>
  read<ReviewStatusResult>(await api.api.prs[":id"]["review-status"].$post({ param: { id: String(id) }, json: { status } }));

// BRIEF section 9 backlog: Approve, Needs work, and their clear. The server answers after the forge confirms the status.
export function useReviewStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: number; status: ReviewStatus }) => sendReviewStatus(id, status),
    onError: (e) => toast.add({ title: "Review status failed", description: failText(e) }),
    onSettled: (_, __, { id }) => {
      qc.invalidateQueries({ queryKey: ["prs"] });
      qc.invalidateQueries({ queryKey: ["pr", id] });
    },
  });
}

// The Archive view. The row leaves the view before the request.
export function useRestore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pr: PrRow) => postFollow(pr.id, true),
    onMutate: async (pr) => {
      await qc.cancelQueries({ queryKey: ["prs", "archive"] });
      qc.setQueryData<PrRow[]>(["prs", "archive"], (old) => old?.filter((p) => p.id !== pr.id));
    },
    onSuccess: (_, pr) => toast.add({ title: `${restoreWords(pr).done} ${prKey(pr)}`, description: "It is back in Following." }),
    onError: (e, pr) => toast.add({ title: `${restoreWords(pr).verb} failed`, description: failText(e, "page") }),
    onSettled: (_, __, pr) => {
      qc.invalidateQueries({ queryKey: ["prs"] });
      qc.invalidateQueries({ queryKey: ["pr", pr.id] });
    },
  });
}

// The PR leaves the list before the request, so its detail unmounts and never refetches into a 404.
// Hook-level callbacks run also after the detail unmounts. Per-call callbacks would not.
export function useArchive() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["prs"] });
  return useMutation({
    mutationFn: ({ id }: { id: number; label: string }) => postArchive(id, true),
    onMutate: async ({ id }) => {
      await qc.cancelQueries({ queryKey: ["prs"] });
      qc.setQueryData<PrRow[]>(["prs"], (old) => old?.filter((p) => p.id !== id));
    },
    onSuccess: (_, { id, label }) =>
      toast.add({
        title: `Archived ${label}`,
        description: ARCHIVED_TEXT,
        actionProps: { children: "Undo", onClick: () => postArchive(id, false).then(refresh, undoFailed) },
      }),
    onError: (e) => toast.add({ title: "Archive failed", description: failText(e, "page") }),
    onSettled: refresh,
  });
}

export function useCheckNow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => read<SyncStatus>(await api.api.sync.$post()),
    onSuccess: (sync) => qc.setQueryData<Status>(["status"], (old) => (old ? { ...old, sync } : old)),
  });
}

export function useFollowUrl() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (url: string) => read<FollowState>(await api.api.follow.$post({ json: { url } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["prs"] }),
  });
}

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: SettingsInput) => read<SettingsDto>(await api.api.settings.$put({ json: input })),
    onSuccess: (dto) => {
      qc.setQueryData(["settings"], dto);
      qc.invalidateQueries({ queryKey: ["prs"] });
      qc.invalidateQueries({ queryKey: ["status"] });
      // A new URL, token, or CA file cancels the runs (jobs.ts). A new origin closes their database before their end write, so no live
      // update names them.
      qc.invalidateQueries({ queryKey: ["runs"] });
    },
  });
}
