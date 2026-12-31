// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/review-queue.md: the reviews that the user clicked and that wait for a run slot. The list lives in memory only.
// It adds no check to a start: each start goes through review() or rereview() of jobs.ts, with no await before the slot is taken.
import type { Database } from "bun:sqlite";
import type { ReviewQueueDto, ReviewQueueInput, RunSetup, RunWaitDto } from "../../shared/dto";
import { hasResult } from "../inbox/queries";
import type { Live } from "../live";
import { log } from "../log";
import type { Settings } from "../settings";
import { profileOf, RUNNER } from "./catalog";
import type { ReviewJobs, StartResult } from "./jobs";

export const MAX_WAITING = 50;
const TICK_MS = 2000;
// D5: the time that a task step gets to take a slot that it waited for. The step reads git first.
const STEP_MS = 30_000;
const FULL_LIST = `${MAX_WAITING} reviews wait already. Start this one later.`;

type PrState = {
  state: string | null;
  archived_at: number | null;
  my_status: string | null;
  last_reviewed_commit: string | null;
  source_head: string | null;
  // A review result at the current head.
  reviewed: number;
};
type Entry = {
  // Names the entry for the page. A second click keeps it.
  id: number;
  pr: number;
  rereview: boolean;
  profile: { id: string; name: string };
  setup: RunSetup;
  // The click on the confirm: it asks for PRs without a review of their newest commit. A single Start can repeat a review.
  confirm: boolean;
  at: number;
  // The PR at the click. Only a change after the click ends the wait.
  was: Omit<PrState, "source_head" | "reviewed">;
};

const SQL = {
  pr: `SELECT state, archived_at, my_status, last_reviewed_commit, source_head, EXISTS (SELECT 1 FROM review_run r
      WHERE r.pr = p.id AND r.kind = 'review' AND r.source_head = p.source_head AND ${hasResult("r")}) AS reviewed
    FROM pull_request p WHERE p.id = $id`,
  // process: a run that failed because the CLI is unavailable.
  stops: `SELECT error_kind AS kind, MAX(finished_at) AS at FROM review_run
    WHERE (error_kind IN ('usage_limit', 'auth') OR ($unavailable AND error_kind = 'process'))
    GROUP BY error_kind ORDER BY at DESC`,
  slotSteps: "SELECT json_extract(blocked_json, '$.step') AS id FROM task WHERE json_extract(blocked_json, '$.kind') = 'slot'",
  stepWaits: "SELECT 1 FROM task_step WHERE id = $id AND state = 'waiting'",
};

export type ReviewQueue = ReturnType<typeof createReviewQueue>;

export function createReviewQueue(opts: { review: ReviewJobs; settings: Settings; live: Live; tickMs?: number; stepMs?: number }) {
  const { review, settings, live, tickMs = TICK_MS, stepMs = STEP_MS } = opts;
  let list: Entry[] = [];
  let ids = 0;
  // The reviews that did not start, by PR.
  const left = new Map<number, { id: number; why: string }>();
  // The running runs that the list started (D4).
  let mine = new Set<number>();
  let steps: number[] = [];
  let stepsUntil = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  // Each change of the list or of the lines ends here. The tick runs only while a review waits (D3).
  function changed() {
    if (list.length && !stopped) timer ??= setInterval(tick, tickMs);
    else stopTimer();
    live.broadcast("changed", { queue: true });
  }
  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  const prOf = (db: Database, id: number) => db.query(SQL.pr).get({ id }) as PrState | null;
  const drop = (e: Entry, why?: string) => {
    list = list.filter((x) => x !== e);
    if (why !== undefined) left.set(e.pr, { id: e.id, why });
  };
  function clear() {
    list = [];
    left.clear();
    mine.clear();
    steps = [];
    stopTimer();
  }

  settings.onSettingsChanged((s) => {
    if (s.accountChanged) clear();
  });
  review.onStop(async () => {
    stopped = true;
    clear();
  });

  // Puts e in the list, in the place of the older entry of its PR and with its id.
  function put(e: Entry) {
    const i = list.findIndex((x) => x.pr === e.pr);
    const old = list[i];
    if (old) list[i] = { ...e, id: old.id };
    else list.push(e);
  }

  // The reason that ends the wait of e (D9), or null. The profile must exist, because a start falls back to another one (profileOf).
  function whyNot(db: Database, e: Entry): string | null {
    const p = prOf(db, e.pr);
    if (!p) return "Pull request not found.";
    if (p.state !== e.was.state) {
      if (p.state === "MERGED") return "it merged.";
      if (p.state === "DECLINED") return "it was declined.";
    }
    if (p.archived_at !== null && e.was.archived_at === null) return "you archived it.";
    // A push can remove an approval: the status then turns to UNAPPROVED. A second approval at a new commit keeps the status.
    if (p.my_status !== e.was.my_status || p.last_reviewed_commit !== e.was.last_reviewed_commit) {
      if (p.my_status === "APPROVED") return "you approved it.";
      if (p.my_status === "NEEDS_WORK") return "you marked it Needs work.";
    }
    if (e.confirm && p.reviewed) return `${RUNNER.short} already reviewed its newest commit.`;
    const profile = settings.profiles().find((x) => x.id === e.profile.id);
    if (!profile) return `the profile ${e.profile.name} no longer exists.`;
    return profile.explain ? `the profile ${profile.name} is now an Explain profile.` : null;
  }

  // D10: each entry whose click is older than the end of a run that names the limit, the login, or a missing CLI leaves the list.
  function stopAtLimit(db: Database) {
    const check = review.runnerCheck();
    const unavailable = check?.ok === false && check.kind === "unavailable";
    const WHY: Record<string, string> = {
      usage_limit: `your ${RUNNER.short} usage limit is reached.`,
      auth: `${RUNNER.short} is not signed in.`,
      process: `${RUNNER.short} is not available.`,
    };
    for (const s of db.query(SQL.stops).all({ unavailable: unavailable ? 1 : 0 }) as { kind: string; at: number }[])
      for (const e of list) if (s.at > e.at) drop(e, WHY[s.kind]);
  }

  // D5: true while a task step that waited for a slot can still take the free one. full: every slot is in use.
  function stepFirst(db: Database, full: boolean): boolean {
    if (full) {
      steps = (db.query(SQL.slotSteps).all() as { id: number }[]).map((r) => r.id);
      stepsUntil = 0;
      return false;
    }
    if (!steps.some((id) => db.query(SQL.stepWaits).get({ id }))) return false;
    stepsUntil ||= Date.now() + stepMs;
    return Date.now() < stepsUntil;
  }

  const run = (db: Database, e: Pick<Entry, "pr" | "rereview" | "setup">, profile: string | undefined): StartResult =>
    e.rereview ? review.rereview(db, e.pr, profile, e.setup) : review.review(db, e.pr, profile, e.setup);

  function startNext(db: Database) {
    for (const e of [...list]) {
      const s = review.slots(db);
      const full = s.running.length >= s.limit;
      mine = new Set(s.running.map((r) => r.run).filter((id) => mine.has(id)));
      if (stepFirst(db, full) || full || mine.size >= Math.max(1, s.limit - 1)) return;
      let r: StartResult;
      try {
        r = run(db, e, e.profile.id);
      } catch (err) {
        // The entry goes, or it blocks each later start.
        log(`A waiting review did not start: ${(err as Error).message}`);
        drop(e, "The start failed. Start it again.");
        continue;
      }
      if ("run" in r) {
        if (r.status === 202) mine.add(r.run.id);
        drop(e);
      } else if ("error" in r) drop(e, r.error);
      // Another run holds the PR: the entry keeps its place.
    }
  }

  function tick() {
    if (stopped || !list.length) return;
    const before = list;
    try {
      const db = review.open();
      if (!db) return;
      stopAtLimit(db);
      for (const e of [...list]) {
        const why = whyNot(db, e);
        if (why) drop(e, why);
      }
      startNext(db);
    } catch (err) {
      log(`The waiting reviews could not go on: ${(err as Error).message}`);
    }
    if (list !== before) changed();
  }

  return {
    // A Start or a re-review click. It starts now, or it waits when every slot is in use or its PR waits already.
    start(
      db: Database,
      pr: number,
      rereview: boolean,
      profileId: string | undefined,
      setup: RunSetup,
    ): StartResult | ({ status: 202 } & RunWaitDto) {
      const r = run(db, { pr, rereview, setup }, profileId);
      if (!("run" in r) && r.status === 404) return r;
      const waits = list.find((e) => e.pr === pr);
      const cleared = left.delete(pr);
      const p = prOf(db, pr) as PrState;
      const profile = profileOf(settings.profiles(), profileId ?? (review.brief(db, pr)?.profile as string));
      // An Explain run gives no review, so it never waits and it never ends the wait of one.
      const starts = "run" in r && !profile.explain && waits;
      if (starts) drop(starts);
      if (starts || cleared) changed();
      if ("conflict" in r && !profile.explain && !stopped && (waits || r.conflict.full !== undefined)) {
        if (!waits && list.length >= MAX_WAITING) return { status: 409, error: FULL_LIST };
        const e: Entry = {
          id: ++ids,
          pr,
          rereview,
          profile: { id: profile.id, name: profile.name },
          setup,
          confirm: false,
          at: Date.now(),
          was: p,
        };
        put(e);
        changed();
        tick();
        return {
          status: 202,
          waiting: { id: waits?.id ?? e.id, place: list.findIndex((x) => x.pr === pr) + 1, of: list.length, at: e.at },
        };
      }
      return r;
    },

    // The click of the confirm. false: the profile is unknown, or it is an Explain profile.
    startAll(db: Database, input: ReviewQueueInput): boolean {
      const profile = settings.profiles().find((p) => p.id === input.profile);
      if (!profile || profile.explain) return false;
      left.clear();
      const reviewing = new Set(review.slots(db).running.flatMap((r) => (r.kind === "review" && r.pr !== null ? [r.pr] : [])));
      for (const { pr, rereview } of input.prs) {
        const p = prOf(db, pr);
        // The page can be old, so the PR must be right for the confirm now. Your status counts, unless new commits came after it.
        const was: Entry["was"] = {
          state: "OPEN",
          archived_at: null,
          my_status: p?.last_reviewed_commit && p.last_reviewed_commit !== p.source_head ? p.my_status : null,
          last_reviewed_commit: p?.last_reviewed_commit ?? null,
        };
        const e: Entry = {
          id: ++ids,
          pr,
          rereview,
          profile: { id: profile.id, name: profile.name },
          setup: {},
          confirm: true,
          at: Date.now(),
          was,
        };
        const why = reviewing.has(pr) ? `${RUNNER.short} reviews it now.` : whyNot(db, e);
        const waits = list.some((x) => x.pr === pr);
        if (!why && (waits || list.length < MAX_WAITING)) put(e);
        // A review that waits already keeps its own click.
        else if (!waits) left.set(pr, { id: e.id, why: why ?? FULL_LIST });
      }
      changed();
      tick();
      return true;
    },

    // It never ends a running review.
    cancel(input: { id?: number; pr?: number; left?: true }) {
      if (input.id !== undefined) {
        list = list.filter((e) => e.id !== input.id);
        for (const [pr, l] of left) if (l.id === input.id) left.delete(pr);
      } else if (input.pr !== undefined) {
        list = list.filter((e) => e.pr !== input.pr);
        left.delete(input.pr);
      } else if (input.left) left.clear();
      else list = [];
      changed();
    },

    // The part of GET /api/runs/slots. {}: nothing waits, and no line says why a review did not start.
    dto: (): { queue?: ReviewQueueDto } =>
      list.length || left.size
        ? {
            queue: {
              waiting: list.map((e) => ({ id: e.id, pr: e.pr, kind: "review", rereview: e.rereview, profile: e.profile.id, at: e.at })),
              left: [...left].map(([pr, l]) => ({ id: l.id, pr, kind: "review", why: l.why })),
            },
          }
        : {},
  };
}
