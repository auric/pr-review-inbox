// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Fix it server state (plan r3 UI-FIX). Keys ["pr", pr, "fixes"] and ["pr", pr, "clone"]: a live `changed` that names the PR
// refreshes both. A commit or an undo names the PR too.
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import type {
  CloneDto,
  CloneRowDto,
  FixCheckDto,
  FixCommitDto,
  FixCommitInput,
  FixConflict,
  FixDeclineInput,
  FixDto,
  FixTellInput,
  FixUndeclineInput,
} from "../../shared/dto";
import { api } from "../api";
import { CAN_WAIT, type RunStart, runBody, useStart, waitStarted } from "../review/data";
import { read } from "../shell/data";

const param = (id: number) => ({ param: { id: String(id) } });

export const fixesKey = (pr: number) => ["pr", pr, "fixes"] as const;
export const cloneKey = (pr: number) => ["pr", pr, "clone"] as const;

// GET /api/prs/:id/fixes: the newest fix runs, newest first.
export const useFixes = (pr: number, enabled: boolean) =>
  useQuery({
    queryKey: fixesKey(pr),
    enabled,
    queryFn: async () => read<FixDto[]>(await api.api.prs[":id"].fixes.$get(param(pr))),
  });

// GET /api/prs/:id/clone runs git in the clone, never a network command.
export const getClone = async (pr: number) => read<CloneDto>(await api.api.prs[":id"].clone.$get(param(pr)));
export const useClone = (pr: number, enabled: boolean) => useQuery({ queryKey: cloneKey(pr), enabled, queryFn: () => getClone(pr) });

// 400: the server refuses the path, with the reason.
export const putClone = async (pr: number, path: string) =>
  read<CloneDto>(await api.api.prs[":id"].clone.$put({ ...param(pr), json: { path } }));

export async function dropClone(pr: number) {
  const res = await api.api.prs[":id"].clone.$delete(param(pr));
  if (!res.ok) await read(res);
}

// GET /api/clones: every clone folder, with no git command. A save or a clear of a clone changes it.
export const clonesKey = ["clones"] as const;
export const useClones = (enabled = true) =>
  useQuery({ queryKey: clonesKey, enabled, queryFn: async () => read<CloneRowDto[]>(await api.api.clones.$get()) });

// A clone change shows in the clone list and in the clone check of each PR. except: a PR whose clone state the caller sets.
export const clonesChanged = (qc: QueryClient, except?: number) => {
  void qc.invalidateQueries({ queryKey: clonesKey });
  void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "pr" && q.queryKey[2] === "clone" && q.queryKey[1] !== except });
};

// null: the folder opened. path: no file manager opened it (501), so the user copies the path.
// worktree: open the folder of this PR (CloneDto.path), not the configured clone.
export async function openCloneFolder(pr: number, worktree?: boolean): Promise<{ error: string; path: string } | null> {
  const res = await api.api.prs[":id"].clone["open-folder"].$post({ ...param(pr), query: worktree ? { worktree: "1" } : {} });
  if (res.status === 501) return (await res.json()) as { error: string; path: string };
  if (!res.ok) await read(res);
  return null;
}

// POST /api/prs/:id/fix-run. findings: review item IDs. fixRunInput refuses an empty list, so pass undefined instead.
// Absent threads and findings: each thread with a valid or partly valid reply draft. anyway: "Fix anyway" for one target.
// tell: a follow-up on the earlier results of the named targets (docs/plans/judge-feedback.md).
export const useStartFix = (pr: number) =>
  useStart(pr, async ({ findings, anyway, tell, ...o }: RunStart & { findings?: number[]; anyway?: boolean; tell?: FixTellInput }) =>
    waitStarted(
      await api.api.prs[":id"]["fix-run"].$post({
        ...param(pr),
        json: { ...runBody(o), ...(findings && { findings }), ...(anyway && { anyway }), ...(tell && { tell }), ...CAN_WAIT },
      }),
    ),
  );

// POST /api/prs/:id/reply-run with judge: the judge step of a Judge comments chain (docs/plans/judge-comments.md section 9). fix: the
// option "Then propose fixes for the valid comments".
export const useStartJudge = (pr: number) =>
  useStart(pr, async ({ fix, ...o }: RunStart & { threads: number[]; fix: boolean }) =>
    waitStarted(await api.api.prs[":id"]["reply-run"].$post({ ...param(pr), json: { ...runBody(o), judge: { fix }, ...CAN_WAIT } })),
  );

// 409 with problems: a clone check failed. 409 without problems: another refusal, such as a failed hook with the stderr tail;
// then the edits stay staged. 502: the forge did not give the pull request, so the user can try again.
export type CommitOutcome = { ok: FixCommitDto } | { status: 409 | 502; error: string; problems: FixConflict["problems"] };

export async function commitFix(run: number, input: FixCommitInput): Promise<CommitOutcome> {
  const res = await api.api["fix-runs"][":id"].commit.$post({ ...param(run), json: input });
  if (res.ok) return { ok: (await res.json()) as FixCommitDto };
  if (res.status !== 409 && res.status !== 502) return read<never>(res);
  const text = await res.text();
  let body: Partial<FixConflict> = {};
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, error: body.error ?? text, problems: body.problems ?? [] };
}

export const undoFix = async (id: number) => read<FixCommitDto>(await api.api["fix-commits"][":id"].undo.$post(param(id)));

// Runs git in the clone, so the staged card asks only when it shows and when the user comes back to the page, never on a live event.
// TanStack Query sees a hidden page only. The window focus also covers a terminal beside the browser.
export const checkFix = async (id: number, close: boolean) =>
  read<FixCheckDto>(await api.api["fix-commits"][":id"].check.$post({ ...param(id), json: { close } }));
export function useFixCheck(id: number) {
  const q = useQuery({ queryKey: ["fix-check", id], queryFn: () => checkFix(id, false) });
  const { refetch } = q;
  useEffect(() => {
    const again = () => void refetch({ cancelRefetch: false });
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [refetch]);
  return q;
}

// "Don't fix" (docs/plans/thread-outcome.md): 204, or 409 when a commit holds the fix or the decline exists.
export async function declineFix(input: FixDeclineInput) {
  const res = await api.api["fix-declines"].$post({ json: input });
  if (!res.ok) await read(res);
}

// Undo of a decline: 204, or 409 when the "Won't fix" reply is posted.
export async function undeclineFix(input: FixUndeclineInput) {
  const res = await api.api["fix-declines"].undo.$post({ json: input });
  if (!res.ok) await read(res);
}
