// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Review API (plan v3 WP10, WP12, replies.md WP17, r2 S-RR, S-ASK, r3 S-FIX, review-v2 parts 2 and 3): brief, start, re-review, ask,
// explain, discuss, reply drafts, fix runs, cancel, run, raw output, item triage, review quality stats, and Improve prompt. Every
// mutation of PR data broadcasts `changed`.
// Improve prompt: a new start replaces the running proposal. Nothing saves until the user applies the proposal.
// Write description: the start and Discard post nothing. Only POST /prs/:id/description writes to Bitbucket.
import type { Database } from "bun:sqlite";
import { type Env, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { validator } from "hono/validator";
import { z } from "zod";
import {
  type ApiError,
  askDraftInput,
  askInput,
  briefInput,
  CHECK_TEXT_MAX,
  type DescriptionConflict,
  decisionStatsInput,
  describeUpdateInput,
  discussInput,
  fixRunInput,
  type ItemConflict,
  improveInput,
  itemActionInput,
  keepCheckInput,
  type MovedConflict,
  queueCancelInput,
  type RepoChecksDto,
  type RepoRef,
  type RunConflict,
  type RunSetup,
  type RunSlotsDto,
  type RunWaitDto,
  replyRunInput,
  reviewQueueInput,
  reviewRunInput,
  reviewStatsInput,
  riskDraftInput,
  runSetup,
  waitRunInput,
} from "../../shared/dto";
import { MAX_QUESTION } from "../../shared/review";
import type { Live } from "../live";
import { keepDescription } from "./description-head";
import { findingItem } from "./discuss";
import { riskDraft } from "./explain-draft";
import { isKnownRepo, repoParam } from "./fix-routes";
import { threadHistory } from "./history";
import { triage } from "./items";
import type { ReviewJobs } from "./jobs";
import type { ReviewQueue } from "./queue";
import { type Decision, dismissCheck, keepCheck, repoChecks } from "./repo-checks";
import { decisionStats, reviewStats } from "./stats";

const positiveId = (what: string) =>
  validator("param", (v: Record<string, string>, c) => {
    const id = Number(v.id);
    return Number.isSafeInteger(id) && id > 0 ? { id } : c.json<ApiError>({ error: `Invalid ${what} ID.` }, 400);
  });
const prParam = positiveId("pull request");
const runParam = positiveId("run");
const itemParam = positiveId("item");
const proposalParam = positiveId("proposal");
const checkParam = positiveId("check");
const riskParams = z.object({ id: z.coerce.number().int().positive(), risk: z.coerce.number().int().nonnegative() });
const riskParam = validator("param", (v: Record<string, string>, c) => {
  const r = riskParams.safeParse(v);
  return r.success ? r.data : c.json<ApiError>({ error: "Invalid pull request or risk." }, 400);
});
const historyParams = z.object({ id: z.coerce.number().int().positive(), thread: z.coerce.number().int().positive() });
const historyParam = validator("param", (v: Record<string, string>, c) => {
  const r = historyParams.safeParse(v);
  return r.success ? r.data : c.json<ApiError>({ error: "Invalid pull request or thread ID." }, 400);
});

const unconfigured = { error: "Configure the Bitbucket URL and token first." } satisfies ApiError;
const UNKNOWN_PROFILE = "Unknown review profile.";
// A bad profile ID gets its own message. Any other bad field gets `what`.
const invalid = (e: z.ZodError, what: string) => (e.issues.some((i) => i.path[0] === "profile") ? UNKNOWN_PROFILE : what);
const notFound = (what: string) => ({ error: `${what} not found.` }) satisfies ApiError;
const TELL_TEXT = `Write 1 to ${MAX_QUESTION.toLocaleString("en-US")} characters for Claude.`;

const runProfile = validator("query", (v, c) => {
  const r = reviewRunInput.safeParse(v);
  return r.success ? r.data : c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
});
const waitRun = validator("query", (v, c) => {
  const r = waitRunInput.safeParse(v);
  return r.success ? r.data : c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
});
// validator("json") refuses an empty body that has a JSON content type. Here an empty body means the choices of the profile.
const setupBody = createMiddleware<Env, string, { in: { json: RunSetup }; out: { json: RunSetup } }>(async (c, next) => {
  const text = await c.req.text();
  const r = runSetup.safeParse(text ? parseJson(text) : {});
  if (!r.success) return c.json<ApiError>({ error: "Invalid checks or volume for this run." }, 400);
  c.req.addValidatedData("json", r.data);
  return next();
});
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export function createReviewRoutes(opts: { review: ReviewJobs; queue: ReviewQueue; live: Live }) {
  const { review, queue, live } = opts;
  const slots = (): RunSlotsDto => ({ ...review.slots(review.open()), ...queue.dto() });
  // The database, or the refusal of a route of docs/plans/review-v2/suggested-checks.md section 8.
  const repoDb = (k: RepoRef) => {
    const db = review.open();
    if (!db) return { refused: unconfigured, status: 409 as const };
    return isKnownRepo(db, k) ? { db } : { refused: notFound("Repository"), status: 404 as const };
  };
  const decided = (db: Database, d: Decision) => {
    if (d.status !== 200) return { error: d.error, status: d.status };
    review.checksChanged();
    return repoChecks(db, d.repo);
  };
  return new Hono()
    .get("/prs/:id/brief", prParam, (c) => {
      const db = review.open();
      const brief = db && review.brief(db, c.req.valid("param").id);
      return brief ? c.json(brief, 200) : c.json(notFound("Pull request"), 404);
    })
    .put(
      "/prs/:id/brief",
      prParam,
      validator("json", (v, c) => {
        const r = briefInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid brief." }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const id = c.req.valid("param").id;
        const input = c.req.valid("json");
        if (!review.hasProfile(input.profile)) return c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
        const brief = review.saveBrief(db, id, input);
        if (!brief) return c.json(notFound("Pull request"), 404);
        live.broadcast("changed", { prs: [id] });
        return c.json(brief, 200);
      },
    )
    .post(
      "/prs/:id/review",
      prParam,
      // A query, not a body: clients from before the profile option send no body.
      runProfile,
      setupBody,
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const { profile } = c.req.valid("query");
        if (profile && !review.hasProfile(profile)) return c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
        const r = queue.start(db, { kind: "review", pr: c.req.valid("param").id, rereview: false, profile, setup: c.req.valid("json") });
        if ("waiting" in r) return c.json({ waiting: r.waiting }, 202);
        if ("run" in r) return r.status === 202 ? c.json(r.run, 202) : c.json(r.run, 200);
        if ("conflict" in r) return c.json(r.conflict, 409);
        return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
      },
    )
    .post("/prs/:id/rereview", prParam, runProfile, setupBody, (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const { profile } = c.req.valid("query");
      if (profile && !review.hasProfile(profile)) return c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
      const r = queue.start(db, { kind: "review", pr: c.req.valid("param").id, rereview: true, profile, setup: c.req.valid("json") });
      if ("waiting" in r) return c.json({ waiting: r.waiting }, 202);
      if ("run" in r) return r.status === 202 ? c.json(r.run, 202) : c.json(r.run, 200);
      if ("conflict" in r) return c.json(r.conflict, 409);
      return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
    })
    .post(
      "/prs/:id/ask",
      prParam,
      validator("json", (v, c) => {
        const r = askInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: invalid(r.error, "Invalid question.") }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const { wait, ...ask } = c.req.valid("json");
        if (ask.profile && !review.hasProfile(ask.profile)) return c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
        const r = queue.start(db, { kind: "ask", pr: c.req.valid("param").id, ...ask }, !!wait);
        if ("waiting" in r) return c.json({ waiting: r.waiting }, 202);
        if ("run" in r) return r.status === 202 ? c.json(r.run, 202) : c.json(r.run, 200);
        if ("conflict" in r) return c.json(r.conflict, 409);
        if (r.moved) return c.json<MovedConflict>({ error: r.error, moved: r.moved }, 409);
        if (r.status === 400) return c.json({ error: r.error }, 400);
        return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
      },
    )
    .post(
      "/prs/:id/explain",
      prParam,
      // docs/plans/review-v2/spec.md section 3.2. A query, as for the review start.
      waitRun,
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const { profile, wait } = c.req.valid("query");
        if (profile && !review.hasProfile(profile)) return c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
        const r = queue.start(db, { kind: "explain", pr: c.req.valid("param").id, profile }, !!wait);
        if ("waiting" in r) return c.json({ waiting: r.waiting }, 202);
        if ("run" in r) return r.status === 202 ? c.json(r.run, 202) : c.json(r.run, 200);
        if ("conflict" in r) return c.json(r.conflict, 409);
        return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
      },
    )
    .get("/prs/:id/explain", prParam, (c) => {
      const db = review.open();
      const r = db && review.explanation(db, c.req.valid("param").id);
      return r ? c.json(r.explain, 200) : c.json(notFound("Pull request"), 404);
    })
    .post(
      "/prs/:id/explain/risks/:risk/draft",
      riskParam,
      validator("json", (v, c) => {
        const r = riskDraftInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid Explain run." }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const { id, risk } = c.req.valid("param");
        const r = riskDraft(db, id, c.req.valid("json").run, risk);
        if (r.status === 404) return c.json({ error: r.error }, 404);
        if (r.status === 409) return c.json({ error: r.error }, 409);
        if (r.status === 201) live.broadcast("changed", { prs: [r.pr], runs: [r.item.run] });
        return r.status === 201 ? c.json(r.item, 201) : c.json(r.item, 200);
      },
    )
    .post("/prs/:id/describe", prParam, waitRun, (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const { profile, wait } = c.req.valid("query");
      if (profile && !review.hasProfile(profile)) return c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
      const r = queue.start(db, { kind: "describe", pr: c.req.valid("param").id, profile }, !!wait);
      if ("waiting" in r) return c.json({ waiting: r.waiting }, 202);
      if ("run" in r) return r.status === 202 ? c.json(r.run, 202) : c.json(r.run, 200);
      if ("conflict" in r) return c.json(r.conflict, 409);
      return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
    })
    .get("/prs/:id/describe", prParam, (c) => {
      const db = review.open();
      const r = db && review.description(db, c.req.valid("param").id);
      return r ? c.json(r.describe, 200) : c.json(notFound("Pull request"), 404);
    })
    .post(
      "/prs/:id/describe/discard",
      prParam,
      validator("json", (v, c) => {
        const r = z.object({ run: z.number().int().positive() }).safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid run ID." }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const id = c.req.valid("param").id;
        if (!review.discardDescription(db, id, c.req.valid("json").run)) return c.json(notFound("Description run"), 404);
        live.broadcast("changed", { prs: [id] });
        return c.json({ ok: true }, 200);
      },
    )
    .post(
      "/prs/:id/description",
      prParam,
      validator("json", (v, c) => {
        const r = describeUpdateInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid title or description." }, 400);
      }),
      async (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const id = c.req.valid("param").id;
        const r = await review.updateDescription(db, id, c.req.valid("json"));
        if (r.status !== 404) live.broadcast("changed", { prs: [id] });
        if (r.status === 200) return c.json({ version: r.version }, 200);
        if (r.status === 409)
          return c.json<DescriptionConflict | ApiError>(r.current ? { error: r.error, ...r.current } : { error: r.error }, 409);
        return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 502);
      },
    )
    .post("/prs/:id/description/keep", prParam, (c) => {
      // Keep as is: the current head counts as described, and a reviewer request closes. Nothing goes to Bitbucket.
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const id = c.req.valid("param").id;
      if (!keepDescription(db, id)) return c.json(notFound("Pull request"), 404);
      live.broadcast("changed", { prs: [id] });
      return c.json({ ok: true as const }, 200);
    })
    .get("/prs/:id/asks", prParam, (c) => {
      const db = review.open();
      if (!db) return c.json([], 200);
      const asks = review.asks(db, c.req.valid("param").id);
      return asks ? c.json(asks, 200) : c.json(notFound("Pull request"), 404);
    })
    .get("/prs/:id/ask-drafts", prParam, (c) => {
      // docs/plans/review-v2/spec.md section 2.21: the drafts that the user made from ask answers. The Drafts list shows them.
      const db = review.open();
      if (!db) return c.json([], 200);
      const items = review.askItems(db, c.req.valid("param").id);
      return items ? c.json(items, 200) : c.json(notFound("Pull request"), 404);
    })
    .post(
      "/runs/:id/draft",
      runParam,
      validator("json", (v, c) => {
        const r = askDraftInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid severity." }, 400);
      }),
      // spec.md section 2.21: "Add as draft". The click makes one new draft. Nothing posts until the user accepts and posts it.
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const r = review.askDraft(db, c.req.valid("param").id, c.req.valid("json").severity);
        if (r.status === 201) return c.json(r.item, 201);
        if (r.status === 409 && r.item) return c.json<ItemConflict>({ error: r.error, item: r.item }, 409);
        return r.status === 404
          ? c.json({ error: r.error }, 404)
          : r.status === 400
            ? c.json({ error: r.error }, 400)
            : c.json({ error: r.error }, 409);
      },
    )
    .post(
      "/prs/:id/reply-run",
      prParam,
      validator("json", (v, c) => {
        const r = replyRunInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: invalid(r.error, "Invalid thread list.") }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const { wait, ...pick } = c.req.valid("json");
        if (pick.profile && !review.hasProfile(pick.profile)) return c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
        const r = queue.start(db, { kind: "reply", pr: c.req.valid("param").id, ...pick }, !!wait);
        if ("waiting" in r) return c.json({ waiting: r.waiting }, 202);
        if ("run" in r) return r.status === 202 ? c.json(r.run, 202) : c.json(r.run, 200);
        if ("conflict" in r) return c.json(r.conflict, 409);
        if (r.status === 400) return c.json({ error: r.error }, 400);
        return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
      },
    )
    .get("/prs/:id/reply-drafts", prParam, (c) => {
      const db = review.open();
      const items = db && review.replyDrafts(db, c.req.valid("param").id);
      return items ? c.json(items, 200) : c.json(notFound("Pull request"), 404);
    })
    .post(
      "/prs/:id/fix-run",
      prParam,
      validator("json", (v, c) => {
        const r = fixRunInput.safeParse(v);
        // The custom issues are the cap on threads and findings together, the targets of anyway and tell, and the output cap.
        const cap = r.error?.issues.find((i) => i.code === "custom")?.message;
        const tell = r.error?.issues.some((i) => i.path[0] === "tell") ? TELL_TEXT : undefined;
        return r.success ? r.data : c.json<ApiError>({ error: invalid(r.error, cap ?? tell ?? "Invalid thread or finding list.") }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const { wait, ...pick } = c.req.valid("json");
        if (pick.profile && !review.hasProfile(pick.profile)) return c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
        const r = queue.start(db, { kind: "fix", pr: c.req.valid("param").id, ...pick }, !!wait);
        if ("waiting" in r) return c.json({ waiting: r.waiting }, 202);
        if ("run" in r) return r.status === 202 ? c.json(r.run, 202) : c.json(r.run, 200);
        if ("conflict" in r) return c.json(r.conflict, 409);
        if (r.status === 400) return c.json({ error: r.error }, 400);
        return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
      },
    )
    .get("/prs/:id/fixes", prParam, (c) => {
      const db = review.open();
      if (!db) return c.json([], 200);
      const fixes = review.fixes(db, c.req.valid("param").id);
      return fixes ? c.json(fixes, 200) : c.json(notFound("Pull request"), 404);
    })
    .get("/prs/:id/threads/:thread/history", historyParam, (c) => {
      const db = review.open();
      const { id, thread } = c.req.valid("param");
      const history = db && threadHistory(db, id, thread);
      return history ? c.json(history, 200) : c.json(notFound("Thread"), 404);
    })
    .get("/prs/:id/runs", prParam, (c) => {
      const db = review.open();
      return c.json(db ? review.runs(db, c.req.valid("param").id, 20) : [], 200);
    })
    .get("/runs", (c) => {
      const db = review.open();
      return c.json(db ? review.runs(db, null, 50) : [], 200);
    })
    .get("/runs/slots", (c) => {
      // It comes before /runs/:id, which refuses a name that is not a number.
      return c.json(slots(), 200);
    })
    .post(
      "/runs/queue",
      // docs/plans/review-v2/review-queue.md: the click of the confirm "Review pull requests".
      validator("json", (v, c) => {
        const r = reviewQueueInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: invalid(r.error, "Pick 1 to 50 different pull requests.") }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        return queue.startAll(db, c.req.valid("json")) ? c.json(slots(), 202) : c.json<ApiError>({ error: UNKNOWN_PROFILE }, 400);
      },
    )
    .post(
      "/runs/queue/cancel",
      // It comes before /runs/:id/cancel, which refuses a name that is not a number.
      validator("json", (v, c) => {
        const r = queueCancelInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid cancel of the waiting reviews." }, 400);
      }),
      (c) => {
        queue.cancel(c.req.valid("json"));
        return c.json(slots(), 200);
      },
    )
    .get("/runs/:id", runParam, (c) => {
      const db = review.open();
      const run = db && review.run(db, c.req.valid("param").id);
      return run ? c.json(run, 200) : c.json(notFound("Run"), 404);
    })
    .get("/runs/:id/raw", runParam, (c) => {
      const db = review.open();
      const raw = db && review.raw(db, c.req.valid("param").id);
      if (typeof raw !== "string") return c.json(notFound("Raw output"), 404);
      c.header("Cache-Control", "no-store");
      return c.text(raw, 200);
    })
    .post(
      "/items/:id",
      itemParam,
      validator("json", (v, c) => {
        const r = itemActionInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid item change." }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const r = triage(db, c.req.valid("param").id, c.req.valid("json"));
        if (r.status === 404) return c.json(notFound("Item"), 404);
        if (r.status === 400) return c.json({ error: r.error }, 400);
        if (r.status === 409) return c.json(r.conflict, 409);
        live.broadcast("changed", { prs: [r.pr], runs: [...new Set([r.item.run, ...(r.runs ?? [])])] });
        return c.json(r.item, 200);
      },
    )
    .post(
      "/items/:id/discuss",
      itemParam,
      // docs/plans/review-v2/spec.md sections 2.3 and 2.20: a talk about one finding or question. Each message is one discuss run.
      // Nothing posts.
      validator("json", (v, c) => {
        const r = discussInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid message." }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const { message, revision, wait } = c.req.valid("json");
        const item = c.req.valid("param").id;
        const r = queue.start(db, { kind: "discuss", pr: findingItem(db, item)?.pr ?? 0, item, message, revision }, !!wait);
        if ("waiting" in r) return c.json({ waiting: r.waiting }, 202);
        if ("run" in r) return r.status === 202 ? c.json(r.run, 202) : c.json(r.run, 200);
        if ("conflict" in r) return c.json(r.conflict, 409);
        if (r.item) return c.json<ItemConflict>({ error: r.error, item: r.item }, 409);
        return r.status === 404 ? c.json({ error: r.error }, 404) : c.json({ error: r.error }, 409);
      },
    )
    .get("/items/:id/discuss", itemParam, (c) => {
      const db = review.open();
      const turns = db && review.turns(db, c.req.valid("param").id);
      return turns ? c.json(turns, 200) : c.json(notFound("Item"), 404);
    })
    .post(
      "/profiles/improve",
      validator("json", (v, c) => {
        const r = improveInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid profile or goal." }, 400);
      }),
      (c) => c.json(review.improve.start(c.req.valid("json")), 202),
    )
    .get("/profiles/improve/:id", proposalParam, (c) => {
      const p = review.improve.get(c.req.valid("param").id);
      c.header("Cache-Control", "no-store");
      return p ? c.json(p, 200) : c.json(notFound("Proposal"), 404);
    })
    .post("/profiles/improve/:id/cancel", proposalParam, (c) =>
      review.improve.cancel(c.req.valid("param").id)
        ? c.json({ cancelling: true }, 202)
        : c.json<ApiError>({ error: "The proposal is not running." }, 409),
    )
    .get(
      "/stats/review",
      validator("query", (v, c) => {
        const r = reviewStatsInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid number of days. Use 1 to 365." }, 400);
      }),
      (c) => {
        const db = review.open();
        return c.json(db ? reviewStats(db, c.req.valid("query").days) : [], 200);
      },
    )
    .get(
      "/stats/decisions",
      validator("query", (v, c) => {
        const r = decisionStatsInput.safeParse(v);
        return r.success ? r.data : c.json<ApiError>({ error: "Invalid number of days. Use 0 to 365." }, 400);
      }),
      (c) => {
        const db = review.open();
        return db ? c.json(decisionStats(db, c.req.valid("query").days), 200) : c.json(unconfigured, 409);
      },
    )
    .post("/runs/:id/cancel", runParam, (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const r = review.cancel(db, c.req.valid("param").id);
      if (r === null) return c.json(notFound("Run"), 404);
      if (r === "not_running") return c.json({ error: "The run is not running." }, 409);
      return c.json({ cancelling: true }, 202);
    })
    .get("/repos/:project/:repo/checks", repoParam, (c) => {
      const k = c.req.valid("param");
      const r = repoDb(k);
      if (!r.db) return c.json<ApiError>(r.refused, r.status);
      c.header("Cache-Control", "no-store");
      return c.json<RepoChecksDto>(repoChecks(r.db, k), 200);
    })
    .post("/repos/:project/:repo/checks/search", repoParam, (c) => {
      const k = c.req.valid("param");
      const r = repoDb(k);
      if (!r.db) return c.json<ApiError>(r.refused, r.status);
      const s = queue.search(r.db, k);
      if ("waiting" in s) return c.json<RunWaitDto>({ waiting: s.waiting }, 202);
      if ("conflict" in s) return c.json<RunConflict>(s.conflict, 409);
      if ("error" in s) return c.json<ApiError>({ error: s.error }, 409);
      return c.json<RepoChecksDto>(repoChecks(r.db, k), s.status);
    })
    .post("/repos/:project/:repo/checks/search/cancel", repoParam, (c) => {
      const k = c.req.valid("param");
      const r = repoDb(k);
      if (!r.db) return c.json<ApiError>(r.refused, r.status);
      queue.cancel({ search: k });
      review.cancelChecks(r.db, k);
      return c.json<RepoChecksDto>(repoChecks(r.db, k), 200);
    })
    .post(
      "/repo-checks/:id/keep",
      checkParam,
      validator("json", (v, c) => {
        const r = keepCheckInput.safeParse(v);
        return r.success
          ? r.data
          : c.json<ApiError>({ error: `Write one line of 1 to ${CHECK_TEXT_MAX} characters, without invisible characters.` }, 400);
      }),
      (c) => {
        const db = review.open();
        if (!db) return c.json(unconfigured, 409);
        const r = decided(db, keepCheck(db, c.req.valid("param").id, c.req.valid("json").text));
        return "error" in r ? c.json<ApiError>({ error: r.error }, r.status) : c.json<RepoChecksDto>(r, 200);
      },
    )
    .post("/repo-checks/:id/dismiss", checkParam, (c) => {
      const db = review.open();
      if (!db) return c.json(unconfigured, 409);
      const r = decided(db, dismissCheck(db, c.req.valid("param").id));
      return "error" in r ? c.json<ApiError>({ error: r.error }, r.status) : c.json<RepoChecksDto>(r, 200);
    });
}
