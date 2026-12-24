// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Publish API (plan v3 WP12, WP13a): the post plan, confirm, replies, the outbox rows, and thread resolve.
// Nothing posts or resolves without confirm, a reply call, or a resolve call. A resolve call is one user click and goes out at once.
import { Hono } from "hono";
import { validator } from "hono/validator";
import {
  type ApiError,
  type ConfirmDto,
  confirmInput,
  type LiveHeadDto,
  type PostPlanDto,
  replyPostInput,
  type ThreadResolveError,
  threadResolveInput,
} from "../../shared/dto";
import type { ReplyPayload } from "../../shared/review";
import { type ItemRow, type ReviewJobs, toItemDto } from "../review/jobs";
import { RUN_COLS } from "../review/run-rows";
import type { Settings } from "../settings";
import { takenThreads } from "../tasks/task-pr";
import { blockedDrafts, type Outbox, selectPosts } from "./outbox";
import { buildPlan, type PlanComment, type PlanInput, type PlanRun } from "./plan";

const SQL = {
  pr: "SELECT id FROM pull_request WHERE id = $pr",
  runs: `SELECT id, source_head AS sourceHead, target_head AS targetHead, merge_base AS mergeBase,
      (SELECT repo_url FROM pull_request WHERE id = $pr) AS repoUrl FROM review_run
    WHERE pr = $pr AND id IN (SELECT run FROM review_item WHERE status = 'accepted') ORDER BY id`,
  items: `SELECT i.*, ${RUN_COLS} FROM review_item i JOIN review_run r ON r.id = i.run WHERE r.pr = $pr AND i.status = 'accepted' ORDER BY i.id`,
  comments: `SELECT comment_id AS id, author_slug AS authorSlug, author_login AS authorLogin, author_name AS authorName, anchor_json
    FROM comment WHERE pr = $pr AND parent_id IS NULL AND tombstoned_at IS NULL AND anchor_json IS NOT NULL`,
  resolved: "SELECT comment_id AS id FROM comment WHERE pr = $pr AND parent_id IS NULL AND thread_resolved = 1",
};

const parse = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

// The plan input of a PR, or null for an unknown PR. Confirm builds the same input. task: the request of the Task view. Only that one
// gets the replies that a live task takes, so a PR view that is out of date cannot post them (task-comments.md section 3.8).
// taken: the key of that task and the items that the input leaves out.
type Taken = { key: string; items: ReadonlySet<number> };
export function planInput(review: ReviewJobs, settings: Settings, pr: number, task = false): (PlanInput & { taken: Taken | null }) | null {
  const db = review.open();
  if (!db?.query(SQL.pr).get({ pr })) return null;
  const all = (db.query(SQL.items).all({ pr }) as ItemRow[]).map(toItemDto);
  const by = task || !all.some((i) => i.kind === "reply") ? null : takenThreads(db, pr, settings.config()?.userSlug ?? null);
  const held = new Set(all.flatMap((i) => (i.kind === "reply" && by?.threads.has((i.payload as ReplyPayload).thread) ? [i.id] : [])));
  type C = Omit<PlanComment, "anchor"> & { anchor_json: string };
  return {
    me: settings.config()?.userSlug ?? null,
    mark: settings.config()?.markAi ?? true,
    severity: settings.config()?.markSeverity ?? true,
    runs: db.query(SQL.runs).all({ pr }) as PlanRun[],
    taken: by && { key: by.key, items: held },
    items: all.filter((i) => !held.has(i.id)),
    comments: (db.query(SQL.comments).all({ pr }) as C[]).map(({ anchor_json, ...c }) => ({ ...c, anchor: parse(anchor_json) })),
    resolved: (db.query(SQL.resolved).all({ pr }) as { id: number }[]).map((r) => r.id),
  };
}

const positiveId = (what: string) =>
  validator("param", (v: Record<string, string>, c) => {
    const id = Number(v.id);
    return Number.isSafeInteger(id) && id > 0 ? { id } : c.json<ApiError>({ error: `Invalid ${what} ID.` }, 400);
  });
const prParam = positiveId("pull request");
const postParam = positiveId("post");

// task=1: the Task view reads the plan with the replies that the task takes.
const taskQuery = validator("query", (v): { task?: "1" } => (v.task === "1" ? { task: "1" } : {}));

const unconfigured = { error: "Configure the Bitbucket URL and token first." } satisfies ApiError;
const notFound = { error: "Pull request not found." } satisfies ApiError;
const planChanged = { error: "The post plan changed. Check it again." } satisfies ApiError;
const notNow = { error: "A draft in the list cannot post now. The new list shows why." } satisfies ApiError;

export function createPublishRoutes(opts: { review: ReviewJobs; settings: Settings; outbox: Outbox }) {
  const { review, settings, outbox } = opts;
  return new Hono()
    .get("/prs/:id/post-plan", prParam, taskQuery, async (c) => {
      const pr = c.req.valid("param").id;
      const input = planInput(review, settings, pr, c.req.valid("query").task === "1");
      const db = review.open();
      if (!input || !db) return c.json(notFound, 404);
      const blocked = await blockedDrafts(db, pr, input.items, input.resolved);
      c.header("Cache-Control", "no-store");
      return c.json({ pr, posts: buildPlan({ ...input, blocked }), ...(blocked.length > 0 && { blocked }) } satisfies PostPlanDto, 200);
    })
    .post(
      "/prs/:id/confirm",
      prParam,
      validator("json", (v, c) => {
        const r = confirmInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid confirm." }, 400);
      }),
      async (c) => {
        const db = outbox.open();
        if (!db) return c.json(unconfigured, 409);
        const pr = c.req.valid("param").id;
        const { items, task } = c.req.valid("json");
        const want = new Map(items.map((i) => [i.id, i.revision]));
        if (want.size !== items.length) return c.json<ApiError>({ error: "Each item can appear once." }, 400);
        const input = planInput(review, settings, pr, task);
        if (!input) return c.json(notFound, 404);
        const done = outbox.existing(db, pr, want);
        if (done) return c.json({ posts: done, warning: null } satisfies ConfirmDto, 200);
        const { taken } = input;
        if (taken && items.some((i) => taken.items.has(i.id)))
          return c.json<ApiError>({ error: `Task ${taken.key} posts this reply. Open the task to post it.` }, 409);
        // D14: a reply post checks its parent and the newest message, never the heads. A blocked draft is not in the plan,
        // so a confirm that names it differs from the plan.
        const blocked = await blockedDrafts(db, pr, input.items, input.resolved);
        const chosen = selectPosts(buildPlan({ ...input, blocked }), want);
        if (!chosen) return c.json(blocked.some((b) => want.has(b.item)) ? notNow : planChanged, 409);
        const runs = [...new Set(chosen.filter((p) => p.destination.kind !== "reply").map((p) => p.run))];
        const heads = runs.length ? await outbox.headCheck(db, pr, runs) : { warning: null };
        if ("error" in heads) return heads.status === 409 ? c.json({ error: heads.error }, 409) : c.json({ error: heads.error }, 502);
        const out = outbox.enqueue(db, pr, chosen, want);
        if (!out) return c.json(planChanged, 409);
        if (out.existing) return c.json({ posts: out.rows, warning: null } satisfies ConfirmDto, 200);
        return c.json({ posts: out.rows, warning: heads.warning } satisfies ConfirmDto, 202);
      },
    )
    .post(
      "/prs/:id/replies",
      prParam,
      validator("json", (v, c) => {
        const r = replyPostInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid reply." }, 400);
      }),
      (c) => {
        const db = outbox.open();
        if (!db) return c.json(unconfigured, 409);
        const r = outbox.reply(db, c.req.valid("param").id, c.req.valid("json"));
        if ("post" in r) return r.status === 202 ? c.json(r.post, 202) : c.json(r.post, 200);
        if ("conflict" in r) return c.json(r.conflict, 409);
        return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
      },
    )
    .post(
      "/prs/:id/resolve",
      prParam,
      validator("json", (v, c) => {
        const r = threadResolveInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid thread change." }, 400);
      }),
      async (c) => {
        const db = outbox.open();
        if (!db) return c.json(unconfigured, 409);
        const r = await outbox.setResolved(db, c.req.valid("param").id, c.req.valid("json"));
        if (r.status === 200) return c.json({ thread: r.thread, resolved: r.resolved }, 200);
        const body: ApiError | ThreadResolveError = r.reason ? { error: r.error, reason: r.reason } : { error: r.error };
        if (r.status === 403) return c.json(body, 403);
        if (r.status === 404) return c.json(body, 404);
        return r.status === 409 ? c.json(body, 409) : c.json(body, 502);
      },
    )
    .get("/prs/:id/live-head", prParam, async (c) => {
      const db = outbox.open();
      if (!db) return c.json(unconfigured, 409);
      const live = await outbox.livePr(db, c.req.valid("param").id);
      if ("error" in live) return live.status === 409 ? c.json({ error: live.error }, 409) : c.json({ error: live.error }, 502);
      c.header("Cache-Control", "no-store");
      return c.json({ head: live.sourceHead } satisfies LiveHeadDto, 200);
    })
    .get("/prs/:id/posts", prParam, (c) => {
      const db = outbox.open();
      const posts = db && outbox.posts(db, c.req.valid("param").id);
      if (!posts) return c.json(notFound, 404);
      c.header("Cache-Control", "no-store");
      return c.json(posts, 200);
    })
    .post("/posts/:id/retry", postParam, async (c) => {
      const db = outbox.open();
      if (!db) return c.json(unconfigured, 409);
      const r = await outbox.retry(db, c.req.valid("param").id);
      if ("post" in r) return r.status === 202 ? c.json(r.post, 202) : c.json(r.post, 200);
      if (r.status === 404) return c.json({ error: r.error }, 404);
      return r.status === 409 ? c.json({ error: r.error }, 409) : c.json({ error: r.error }, 502);
    })
    .post("/posts/:id/resolve", postParam, (c) => {
      // "Resolve again" after a failed resolve step. It never posts the comment again.
      const db = outbox.open();
      if (!db) return c.json(unconfigured, 409);
      const r = outbox.retryResolve(db, c.req.valid("param").id);
      if (r.status === 202) return c.json(r.post, 202);
      return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
    })
    .post(
      "/posts/:id/drop",
      postParam,
      validator("json", (v, c) => {
        // An empty body drops the post. general: true moves the findings of a failed inline post to the general comment.
        // check: true drops an unknown post only after a check that finds no comment.
        const { general, check } = (v ?? {}) as { general?: unknown; check?: unknown };
        return [general, check].every((x) => x === undefined || typeof x === "boolean")
          ? { general: general === true, check: check === true }
          : c.json<ApiError>({ error: "Invalid drop." }, 400);
      }),
      async (c) => {
        const db = outbox.open();
        if (!db) return c.json(unconfigured, 409);
        const { general, check } = c.req.valid("json");
        const r = await outbox.drop(db, c.req.valid("param").id, general, check);
        if (r.status === 200) return c.json({ items: r.items }, 200);
        if (r.status === 404) return c.json({ error: r.error }, 404);
        return c.json({ error: r.error }, r.status);
      },
    );
}
