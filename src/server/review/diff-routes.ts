// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Diff API (plan r2 S-DIFF): GET /prs/:id/diff, POST /prs/:id/diff/fetch, GET /prs/:id/diff/file.
// since and base go to git as arguments, so only full hashes pass (docs/plans/diff-since-review.md).
import { type Env, Hono, type MiddlewareHandler, type TypedResponse } from "hono";
import { validator } from "hono/validator";
import type { ApiError } from "../../shared/dto";
import { fetchDiff, HASH, readDiff, readDiffPage } from "./diff";
import type { ReviewJobs } from "./jobs";

const prParam = validator("param", (v: Record<string, string>, c) => {
  const id = Number(v.id);
  return Number.isSafeInteger(id) && id > 0 ? { id } : c.json<ApiError>({ error: "Invalid pull request ID." }, 400);
});
const isHash = (v: unknown): v is string | undefined => v === undefined || (typeof v === "string" && HASH.test(v));
const badHash = { error: "Invalid commit hash." } satisfies ApiError;
// The type makes the whole query optional for the typed client.
type SinceInput = { in: { query?: { since?: string } }; out: { query: { since?: string } } };
const sinceQuery: MiddlewareHandler<Env, string, SinceInput, TypedResponse<ApiError>> = validator(
  "query",
  (v: Record<string, string | string[]>, c) => (isHash(v.since) ? { since: v.since } : c.json<ApiError>(badHash, 400)),
);
const pageQuery = validator("query", (v: Record<string, string | string[]>, c) => {
  const start = v.start === undefined ? 0 : Number(v.start);
  if (!isHash(v.base)) return c.json<ApiError>(badHash, 400);
  return typeof v.path === "string" && v.path && Number.isSafeInteger(start) && start >= 0
    ? { path: v.path, start, ...(v.base && { base: v.base }) }
    : c.json<ApiError>({ error: "Invalid file or start row." }, 400);
});

const unconfigured = { error: "Configure the Bitbucket URL and token first." } satisfies ApiError;

export function createDiffRoutes(opts: { review: ReviewJobs }) {
  const { review } = opts;
  return new Hono()
    .get("/prs/:id/diff", prParam, sinceQuery, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const r = await readDiff(db, review.dataDir, c.req.valid("param").id, c.req.valid("query").since);
      return c.json(r.body, r.status);
    })
    .post("/prs/:id/diff/fetch", prParam, sinceQuery, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const r = await fetchDiff(db, review.dataDir, review.remote, c.req.valid("param").id, c.req.valid("query").since);
      return c.json(r.body, r.status);
    })
    .get("/prs/:id/diff/file", prParam, pageQuery, async (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const { path, start, base } = c.req.valid("query");
      const r = await readDiffPage(db, review.dataDir, c.req.valid("param").id, path, start, base);
      return c.json(r.body, r.status);
    });
}
