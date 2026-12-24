// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Diff server state (plan r2 UI-DIFF). Keys ['pr', pr, 'diff', since] and ['pr', pr, 'diff', base, path, start]: PrDetail invalidates them when the source head changes (live.ts diffRefresh).
import {
  type QueryClient,
  queryOptions,
  type UseQueryResult,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ChangedFile, DIFF_PAGE_ROWS, type DiffIndexDto, type DiffPageDto, type DiffRowDto } from "../../shared/dto";
import { api } from "../api";
import { ApiError, read } from "../shell/data";
import type { Range } from "./model";

const param = (id: number) => ({ param: { id: String(id) } });

export const diffKey = (pr: number) => ["pr", pr, "diff"] as const;
const indexKey = (pr: number, since: string | null) => ["pr", pr, "diff", since] as const;
const pageKey = (pr: number, base: string | null, path: string, start: number) => ["pr", pr, "diff", base, path, start] as const;

// fetch: the local cache does not hold the PR heads. Only a click on "Get the code" or on a file row fetches them (plan r2 section 6).
export type DiffIndex = DiffIndexDto | { fetch: true };

type Res = { ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> };

// GET gives 409 {fetch: true} when the code is missing. Other errors throw as ApiError.
async function readIndex(res: Res): Promise<DiffIndex> {
  if (res.status !== 409) return read<DiffIndexDto>(res);
  const text = await res.text();
  let body: { error?: unknown; fetch?: unknown } = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (body.fetch === true) return { fetch: true };
  throw new ApiError(409, typeof body.error === "string" ? body.error : text);
}

// since: the reviewed commit of the view "Since your review", or null.
const sinceParam = (pr: number, since: string | null) => ({ ...param(pr), query: since ? { since } : {} });
export const indexQuery = (pr: number, since: string | null) =>
  queryOptions({
    queryKey: indexKey(pr, since),
    queryFn: async () => readIndex(await api.api.prs[":id"].diff.$get(sinceParam(pr, since))),
  });

// path: the new path, or the old path of a deleted file. range: the view "Since your review", or null for all changes.
export const pageQuery = (pr: number, range: Range | null, path: string, start: number) =>
  queryOptions({
    queryKey: pageKey(pr, range?.base ?? null, path, start),
    queryFn: async ({ client }) => {
      const query = { path, start: String(start), ...(range && { base: range.base }) };
      const get = async () => read<DiffPageDto>(await api.api.prs[":id"].diff.file.$get({ ...param(pr), query }));
      try {
        return await get();
      } catch (e) {
        if (!range || !(e instanceof ApiError && e.status === 409)) throw e;
        // git gc deleted the tree of the left side. The index read writes it again.
        await client.fetchQuery(indexQuery(pr, range.head));
        return get();
      }
    },
  });

export const useDiffIndex = (pr: number, enabled: boolean, since: string | null) => useQuery({ ...indexQuery(pr, since), enabled });

// The one count of Files, for its head and the summary line: the git index once it loads, else the forge list. null: no list.
export const fileCount = (index: DiffIndex | undefined, files: ChangedFile[] | undefined) =>
  index && !("fetch" in index) ? index.files.length : files?.length || null;

// The new commits since the review make no net change.
export const noChange = (index: DiffIndex | undefined) =>
  !!index && !("fetch" in index) && index.since?.state === "ready" && !index.since.files.length;

export type Pages = {
  // The rows of the loaded pages up to the first page without data.
  rows: DiffRowDto[];
  // rows hold every row of the file.
  complete: boolean;
  // The row count of the file from the first page, or null before it loads.
  total: number | null;
  loading: boolean;
  error: Error | null;
  retry: (() => void) | null;
};

function joinPages(rs: UseQueryResult<DiffPageDto>[]): Pages {
  const rows: DiffRowDto[] = [];
  let complete = false;
  const total = rs[0]?.data?.total ?? null;
  for (const r of rs) {
    if (!r.data)
      return { rows, complete, total, loading: r.isPending && r.fetchStatus !== "idle", error: r.error, retry: () => r.refetch() };
    for (const x of r.data.rows) rows.push(x);
    complete = r.data.next === null;
    // The file can have fewer pages than before a push. A later page is then an error.
    if (complete) break;
  }
  return { rows, complete, total, loading: false, error: null, retry: null };
}

// The first `pages` pages of one file.
export const useDiffPages = (pr: number, range: Range | null, path: string, pages: number) =>
  useQueries({ queries: Array.from({ length: pages }, (_, k) => pageQuery(pr, range, path, k * DIFF_PAGE_ROWS)), combine: joinPages });

// Cached data unless a live event invalidated it.
export const cachedIndex = (qc: QueryClient, pr: number, since: string | null) =>
  qc.fetchQuery({ ...indexQuery(pr, since), staleTime: Number.POSITIVE_INFINITY });

// Loads pages from the start until `found` holds or the file ends. The first page gives the row count, which bounds the loop.
// pages: the count of pages that it needed.
export async function loadUntil(qc: QueryClient, pr: number, range: Range | null, path: string, found: (rows: DiffRowDto[]) => boolean) {
  const rows: DiffRowDto[] = [];
  let last = 1;
  for (let k = 0; k < last; k++) {
    const p = await qc.fetchQuery({ ...pageQuery(pr, range, path, k * DIFF_PAGE_ROWS), staleTime: Number.POSITIVE_INFINITY });
    last = Math.max(1, Math.ceil(p.total / DIFF_PAGE_ROWS));
    for (const x of p.rows) rows.push(x);
    if (found(rows) || p.next === null) return { pages: k + 1, rows, complete: p.next === null };
  }
  return { pages: last, rows, complete: false };
}

// POST /api/prs/:id/diff/fetch. git fetch of the PR heads into the local cache. A review run fills it too.
// since: the server also fetches this commit by its hash when the cache does not hold it.
// The mutation variable is the path of the file row that started the fetch, or null. onGot runs also when that row unmounted.
export function useGetCode(pr: number, since: string | null, onGot: (index: DiffIndexDto, path: string | null) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (_path: string | null) => read<DiffIndexDto>(await api.api.prs[":id"].diff.fetch.$post(sinceParam(pr, since))),
    onSuccess: (index, path) => {
      qc.setQueryData<DiffIndex>(indexKey(pr, since), index);
      // Pages of earlier heads can be in the cache.
      void qc.invalidateQueries({ queryKey: diffKey(pr), predicate: (q) => q.queryKey.length > 4 });
      onGot(index, path);
    },
  });
}
