// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Ask server state (plan r2 UI-ASK). Key ['pr', pr, 'asks']: live.ts invalidates it with the PR when a run starts or ends.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AskDto, ItemConflict, MovedConflict, ReviewItemDto } from "../../shared/dto";
import type { Severity } from "../../shared/review";
import { api } from "../api";
import { CAN_WAIT, useStart, waitStarted } from "../review/data";
import type { Sent } from "../review/wait-model";
import { read } from "../shell/data";

const param = (id: number) => ({ param: { id: String(id) } });

export const askKey = (pr: number) => ["pr", pr, "asks"] as const;
// docs/plans/review-v2/spec.md section 2.21: the drafts that the user made from ask answers. The Drafts list shows them.
export const askDraftsKey = (pr: number) => ["pr", pr, "ask-drafts"] as const;

export const useAskDrafts = (pr: number) =>
  useQuery({
    queryKey: askDraftsKey(pr),
    queryFn: async () => read<ReviewItemDto[]>(await api.api.prs[":id"]["ask-drafts"].$get(param(pr))),
  });

// POST /api/runs/:id/draft: "Add as draft" on an answer. A 409 with an item: the answer has a draft already, so the panel shows it.
export function useAddAskDraft(pr: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ run, severity }: { run: number; severity?: Severity }): Promise<ReviewItemDto> => {
      const res = await api.api.runs[":id"].draft.$post({ param: { id: String(run) }, json: severity ? { severity } : {} });
      if (res.status === 409) {
        const body = (await res
          .clone()
          .json()
          .catch(() => null)) as Partial<ItemConflict> | null;
        if (body?.item) return body.item;
      }
      return read<ReviewItemDto>(res);
    },
    onSuccess: (item, { run }) => {
      qc.setQueryData<AskDto[]>(askKey(pr), (old) => old?.map((a) => (a.run.id === run ? { ...a, draft: item.id } : a)));
      void qc.invalidateQueries({ queryKey: askDraftsKey(pr) });
    },
  });
}

// The unsent text of a box by its key: the question of a PR, or the message of a talk (docs/plans/review-v2/spec.md section 2.21).
// Storage can be absent or blocked. Then the box starts empty and keeps nothing.
export const askDraftKey = (pr: number) => `rl:ask:${pr}`;
export const talkDraftKey = (item: string) => `rl:talk:${item}`;
export function loadDraft(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
export function saveDraft(key: string, text: string) {
  try {
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {}
}

// A draft with several fields. null: no draft, or a text that is no object.
export function loadFields<T extends object>(key: string): Partial<T> | null {
  try {
    const v: unknown = JSON.parse(loadDraft(key));
    return v !== null && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

// The record of a text that waits for its run (review/useWaitBox.ts), beside its draft. null: none.
const sentKey = (key: string) => key.replace(/^rl:/, "rl:sent:");
export function loadSent(key: string): Sent | null {
  const v = loadFields<Sent>(sentKey(key));
  return typeof v?.at === "number" && typeof v.text === "string" ? { ...v, at: v.at, text: v.text } : null;
}
export const saveSent = (key: string, sent: Sent | null) => saveDraft(sentKey(key), sent ? JSON.stringify(sent) : "");

// A re-review copies each item, so the text of a box moves to the box of the copy. The copy keeps a text of its own.
// true: the text moved.
export function moveDraft(from: string, to: string): boolean {
  if (loadDraft(to) || loadSent(to)) return false;
  const text = loadDraft(from);
  const sent = loadSent(from);
  if (text) saveDraft(to, text);
  if (sent) saveSent(to, sent);
  if (text) saveDraft(from, "");
  if (sent) saveSent(from, null);
  return !!text;
}

// The drafts of one kind of field, by the key of its object. The memory copy serves a storage that is blocked or full.
export type DraftStore = { get: (k: string) => string; set: (k: string, text: string) => void; delete: (k: string) => void };
export function draftStore(prefix: string): DraftStore {
  const typed = new Map<string, string>();
  const set = (k: string, text: string) => {
    typed.set(k, text);
    saveDraft(`${prefix}:${k}`, text);
  };
  return { get: (k) => typed.get(k) ?? loadDraft(`${prefix}:${k}`), set, delete: (k) => set(k, "") };
}

// GET /api/prs/:id/asks: the 20 newest ask runs of the PR with their answers, newest first.
export const useAsks = (pr: number) =>
  useQuery({ queryKey: askKey(pr), queryFn: async () => read<AskDto[]>(await api.api.prs[":id"].asks.$get(param(pr))) });

// The 409 of a follow-up whose parent got a follow-up in another tab (docs/plans/review-v2/spec.md section 2.15).
export class MovedOn extends Error {
  constructor(readonly run: number) {
    super("This conversation moved on in another tab.");
  }
}

// POST /api/prs/:id/ask. 202 starts a run. 200 gives the running run of the same question. The new run shows at once.
// parent: the ask run that the question follows. Absent: a new conversation. profile: absent, a follow-up keeps the profile of its parent.
// A sent question leaves the storage, also when the page left the PR before the answer came. A refused one stays. One that waits stays
// with its record.
export function useStartAsk(pr: number) {
  const qc = useQueryClient();
  return useStart(pr, async ({ question, parent, profile }: { question: string; parent?: number; profile?: string }) => {
    const res = await api.api.prs[":id"].ask.$post({
      ...param(pr),
      json: { question, ...(parent && { parent }), ...(profile && { profile }), ...CAN_WAIT },
    });
    if (res.status === 409) {
      const body = (await res
        .clone()
        .json()
        .catch(() => null)) as Partial<MovedConflict> | null;
      if (body?.moved) throw new MovedOn(body.moved.run);
    }
    const r = await waitStarted(res);
    if ("waiting" in r) saveSent(askDraftKey(pr), { at: r.waiting.at, id: r.waiting.id, text: question });
    if (!("run" in r)) return r;
    qc.setQueryData<AskDto[]>(askKey(pr), (old) => [
      { run: r.run, answer: null, parent: parent ?? null, draft: null },
      ...(old ?? []).filter((a) => a.run.id !== r.run.id),
    ]);
    if (loadDraft(askDraftKey(pr)).trim() === question) saveDraft(askDraftKey(pr), "");
    return r;
  });
}
