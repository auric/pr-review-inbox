// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/wait-for-slot.md: the starts that the user clicked and that wait for their pull request or for a run slot. "Review
// all waiting" (review-queue.md) puts its reviews in the same list. The list lives in memory only. It adds no check to a start: each
// start goes through the function of its kind in jobs.ts, with no await between the check, the start, and the end of the entry.
import type { Database } from "bun:sqlite";
import {
  type FixTellInput,
  isQuestion,
  type RepoRef,
  type ReviewQueueDto,
  type ReviewQueueInput,
  type RunSetup,
  type RunSlotsDto,
  type RunWaitDto,
  sharesPr,
} from "../../shared/dto";
import type { Carried, FixedMark } from "../../shared/review";
import { hasResult } from "../inbox/queries";
import type { Live } from "../live";
import { log } from "../log";
import type { Settings } from "../settings";
import { profileOf, RUNNER } from "./catalog";
import { findingItem } from "./discuss";
import type { ReviewJobs, SearchStart, StartResult } from "./jobs";
import { listed, type Point, pointName, reasons, upper } from "./point-name";
import { type PointState, pointState, settledSince } from "./point-state";
import { copyOf } from "./rereview";

export const MAX_WAITING = 50;
const TICK_MS = 2000;
// D5: the time that a task step gets to take a slot that it waited for. The step reads git first.
const STEP_MS = 30_000;
const FULL_LIST = `${MAX_WAITING} runs wait already. Start this one later.`;

// One click. profile: the profile that the user picked, else the function of the kind finds it.
type OfPr = { pr: number; profile?: string };
export type PrStart =
  | (OfPr & { kind: "review"; rereview: boolean; setup: RunSetup })
  | (OfPr & { kind: "ask"; question: string; parent?: number })
  | (OfPr & { kind: "explain" | "describe" })
  | (OfPr & { kind: "reply"; threads?: number[]; bulk?: boolean; judge?: { fix: boolean } })
  | (OfPr & { kind: "fix"; threads?: number[]; findings?: number[]; anyway?: boolean; tell?: FixTellInput })
  // pr 0: an unknown item. discuss() refuses it.
  | (OfPr & { kind: "discuss"; item: number; message: string; revision: number });
// A search for checks (suggested-checks.md section 5.1). It has no pull request, and it reads the default profile at its start.
export type Start = PrStart | { kind: "checks"; pr: null; repo: RepoRef; profile?: undefined };
type Waits = { status: 202 } & RunWaitDto;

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
  s: Start;
  // The click as it came. s leaves out what another start of the kind has.
  asked: Start;
  // The name for the reason after the profile is gone. Absent: the start reads the profile of the brief.
  profile?: { id: string; name: string };
  // The click on the confirm: it asks for PRs without a review of their newest commit. A single Start can repeat a review.
  confirm: boolean;
  at: number;
  // The PR at the click. Only a change after the click ends the wait.
  // resolved: the picked threads that were resolved already. discarded: the item of the talk was.
  // points: the state of each picked thread and finding. null: a search for checks.
  was:
    | null
    | (Omit<PrState, "source_head" | "reviewed"> & {
        resolved?: number[];
        discarded?: boolean;
        points?: (Point & { state: PointState })[];
      });
};
type Line = ReviewQueueDto["left"][number];
type Step = { id: number; at: number };

const SQL = {
  pr: `SELECT state, archived_at, my_status, last_reviewed_commit, source_head, EXISTS (SELECT 1 FROM review_run r
      WHERE r.pr = p.id AND r.kind = 'review' AND r.source_head = p.source_head AND ${hasResult("r")}) AS reviewed
    FROM pull_request p WHERE p.id = $id`,
  // process: a run that failed because the CLI is unavailable.
  stops: `SELECT error_kind AS kind, MAX(finished_at) AS at
    FROM (SELECT error_kind, finished_at FROM review_run UNION ALL SELECT error_kind, finished_at FROM check_search)
    WHERE (error_kind IN ('usage_limit', 'auth') OR ($unavailable AND error_kind = 'process'))
    GROUP BY error_kind ORDER BY at DESC`,
  // The steps that wait for a slot, with the time of their wait. A step that asks for the cause of a red build writes no blocked_json
  // (loop.ts LOOK).
  slotSteps: `SELECT s.id, s.started_at AS at FROM task_step s WHERE s.state = 'waiting' AND ((s.kind = 'question' AND s.item = 'ci')
    OR s.id IN (SELECT json_extract(blocked_json, '$.step') FROM task WHERE json_extract(blocked_json, '$.kind') = 'slot'))`,
  stepWaits: "SELECT 1 FROM task_step WHERE id = $id AND state = 'waiting'",
};

const idList = (l: number[] | undefined) => [...new Set(l)].sort((a, b) => a - b).join();
// The text that the user typed. output: the build output that he pasted with it.
const typed = (s: Start): { text?: string; output?: string } =>
  s.kind === "ask"
    ? { text: s.question }
    : s.kind === "discuss"
      ? { text: s.message }
      : s.kind === "fix" && s.tell
        ? { text: s.tell.text, ...(s.tell.output && { output: s.tell.output }) }
        : {};
// D14: two starts of one box with another value here hold two texts.
const said = (s: Start) =>
  JSON.stringify([typed(s), s.kind === "ask" ? (s.parent ?? null) : s.kind === "fix" ? (s.tell?.outputOf ?? null) : null]);
const WAITS_ALREADY: Partial<Record<Start["kind"], string>> = {
  ask: "Another question about this pull request waits already. Cancel it first, or send this one after it starts.",
  discuss: "Another message in this talk waits already. Cancel it first, or send this one after the answer.",
  fix: "Another message for this fix waits already. Cancel it first, or send this one after the fix.",
};
const searchBox = (r: RepoRef) => `checks:${r.project}/${r.repo}`;
type Held = { threads?: number[]; findings?: number[]; judge?: unknown };
const pickOf = (s: Start): Held => (s.kind === "fix" || s.kind === "reply" ? s : {});
// The words of the button that started the other run.
function whereOf(kind: "fix" | "reply", judge: boolean, waits: boolean): string {
  if (kind === "fix") return `the fix that ${waits ? "waits" : "runs"}`;
  return judge ? `Judge comments, which ${waits ? "waits" : "runs"}` : `the reply drafts that ${waits ? "wait" : "run"}`;
}
const lower = (why: string) => why.charAt(0).toLowerCase() + why.slice(1);

export type ReviewQueue = ReturnType<typeof createReviewQueue>;

export function createReviewQueue(opts: { review: ReviewJobs; settings: Settings; live: Live; tickMs?: number; stepMs?: number }) {
  const { review, settings, live, tickMs = TICK_MS, stepMs = STEP_MS } = opts;
  let list: Entry[] = [];
  let ids = 0;
  // The starts that did not start, by box.
  const left = new Map<string, Line>();
  // The running reviews of the confirm that the list started (D4).
  let mine = new Set<number>();
  let steps: Step[] = [];
  let stepsUntil = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  // Each change of the list or of the lines ends here. The tick runs only while a start waits.
  function changed() {
    if (list.length && !stopped) timer ??= setInterval(tick, tickMs);
    else stopTimer();
    live.broadcast("changed", { queue: true });
  }
  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  const me = () => settings.config()?.userSlug ?? null;
  // What a fix or a reply run does with its points (point-state.ts).
  const usesOf = (s: Start) => ({
    fixes: s.kind === "fix" || (s.kind === "reply" && !!s.judge?.fix),
    replies: s.kind === "reply",
    tell: s.kind === "fix" && !!s.tell,
  });
  const prOf = (db: Database, id: number) => db.query(SQL.pr).get({ id }) as PrState | null;

  // D9: the start with each finding and the item of a talk replaced by its newest re-review copy.
  function follow(db: Database, s: Start): Start {
    if (s.kind === "discuss") return { ...s, item: copyOf(db, s.item) };
    return s.kind === "fix" && s.findings ? { ...s, findings: s.findings.map((f) => copyOf(db, f)) } : s;
  }
  function statesOf(db: Database, s: PrStart) {
    const { threads = [], findings = [] } = pickOf(s);
    const points: Point[] = [...threads.map((thread) => ({ thread })), ...findings.map((finding) => ({ finding }))];
    return points.map((p) => ({ ...p, state: pointState(db, s.pr, me(), p) }));
  }
  // Names the button or the text box of a start. One start for each box can wait.
  function boxOf(db: Database, was: Start): string {
    if (was.kind === "checks") return searchBox(was.repo);
    const s = follow(db, was) as PrStart;
    const box: (string | number)[] = [s.pr, s.kind];
    if (s.kind === "discuss") {
      const it = findingItem(db, s.item);
      box.push(it?.kind === "reply" ? `thread ${it.thread}` : s.item);
    } else if (s.kind === "reply") box.push(s.judge ? "judge" : "draft", s.bulk ? "" : idList(s.threads));
    else if (s.kind === "fix") box.push(s.tell ? "tell" : "", idList(s.threads), idList(s.findings));
    return box.join(":");
  }
  // s without the threads and findings of the other starts of its kind. s null: nothing is left. why: the sentences that name the others.
  function without(db: Database, s: Start, others: Held[], state: "waits" | "runs"): { s: Start | null; why: string } {
    if (s.kind !== "fix" && s.kind !== "reply") return { s, why: "" };
    const { threads: t = [], findings: f = [] } = pickOf(s);
    // A target has one holder at most, because each start left out what the others had.
    const threadIn = (x: number) => others.find((o) => o.threads?.includes(x));
    const findingIn = (x: number) => others.find((o) => o.findings?.some((y) => copyOf(db, y) === copyOf(db, x)));
    const held = new Map<string, string[]>();
    const add = (o: Held | undefined, point: Point) => {
      if (!o) return;
      const where = whereOf(s.kind as "fix" | "reply", !!o.judge, state === "waits");
      held.set(where, [...(held.get(where) ?? []), pointName(db, s.pr, me(), point)]);
    };
    for (const thread of t) add(threadIn(thread), { thread });
    for (const finding of f) add(findingIn(finding), { finding });
    if (!held.size) return { s, why: "" };
    const why = [...held]
      .map(([where, names]) => `${upper(listed(names))} ${names.length > 1 ? "are" : "is"} already in ${where}.`)
      .join(" ");
    const [t2, f2] = [t.filter((x) => !threadIn(x)), f.filter((x) => !findingIn(x))];
    // An empty list refuses the start.
    const rest = { threads: t2.length ? t2 : undefined, ...(s.kind === "fix" && { findings: f2.length ? f2 : undefined }) };
    return { s: t2.length + f2.length ? { ...s, ...rest } : null, why };
  }
  const lineOf = (e: { id: number; s: Start }) => ({
    id: e.id,
    pr: e.s.pr,
    kind: e.s.kind,
    ...(e.s.kind === "reply" && e.s.judge && { judge: true as const }),
    ...(e.s.kind === "discuss" && { item: e.s.item }),
    ...(e.s.kind === "checks" && { repo: e.s.repo }),
    ...typed(e.s),
  });
  // The end of a wait. why: the start did not start, or run started without a part of its targets.
  function drop(db: Database, e: Entry, why?: string, run?: number) {
    list = list.filter((x) => x !== e);
    if (why !== undefined) left.set(boxOf(db, e.asked), { ...lineOf(e), why, ...(run !== undefined && { run }) });
  }
  function clearReviews(pr?: number) {
    for (const [box, l] of left) if (l.kind === "review" && (pr === undefined || l.pr === pr)) left.delete(box);
  }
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
  // D7: an entry starts in the tick of the run end, before a task step gets the slot.
  review.onRunEnd(tick);

  // D2 and D15: a second click keeps the place and the age of its entry. A single click goes before the reviews of the confirm.
  function put(e: Entry, old: Entry | undefined): Entry {
    const next = old ? { ...e, id: old.id } : e;
    if (old && (e.confirm || !old.confirm)) {
      const kept = { ...next, at: old.at, confirm: old.confirm };
      list = list.map((x) => (x === old ? kept : x));
      return kept;
    }
    const rest = list.filter((x) => x !== old);
    const i = e.confirm ? -1 : rest.findIndex((x) => x.confirm);
    list = i < 0 ? [...rest, next] : [...rest.slice(0, i), next, ...rest.slice(i)];
    return next;
  }

  // The reason that ends the wait of e (D10, D11), or null. A picked profile must exist, because a start falls back to another one
  // (profileOf).
  function whyNot(db: Database, e: Entry): string | null {
    const { s, was } = e;
    if (s.kind === "checks" || !was) return null;
    const p = prOf(db, s.pr);
    if (!p) return "Pull request not found.";
    const open = s.kind === "review" || s.kind === "fix" || s.kind === "describe" || (s.kind === "reply" && s.judge);
    if (open && p.state !== was.state) {
      if (p.state === "MERGED") return "it merged.";
      if (p.state === "DECLINED") return "it was declined.";
    }
    if (s.kind === "review") {
      if (p.archived_at !== null && was.archived_at === null) return "you archived it.";
      // A push can remove an approval: the status then turns to UNAPPROVED. A second approval at a new commit keeps the status.
      if (p.my_status !== was.my_status || p.last_reviewed_commit !== was.last_reviewed_commit) {
        if (p.my_status === "APPROVED") return "you approved it.";
        if (p.my_status === "NEEDS_WORK") return "you marked it Needs work.";
      }
      if (e.confirm && p.reviewed) return `${RUNNER.short} already reviewed its newest commit.`;
    }
    if (!e.profile) return null;
    const profile = settings.profiles().find((x) => x.id === e.profile?.id);
    if (!profile) return `the profile ${e.profile.name} no longer exists.`;
    return s.kind === "review" && profile.explain ? `the profile ${profile.name} is now an Explain profile.` : null;
  }

  // D12: each entry whose click is older than the end of a run that names the limit, the login, or a missing CLI leaves the list.
  function stopAtLimit(db: Database) {
    const check = review.runnerCheck();
    const unavailable = check?.ok === false && check.kind === "unavailable";
    const WHY: Record<string, string> = {
      usage_limit: `your ${RUNNER.short} usage limit is reached.`,
      auth: `${RUNNER.short} is not signed in.`,
      process: `${RUNNER.short} is not available.`,
    };
    for (const s of db.query(SQL.stops).all({ unavailable: unavailable ? 1 : 0 }) as { kind: string; at: number }[])
      for (const e of list) if (s.at > e.at) drop(db, e, WHY[s.kind]);
  }

  // D5: the task steps that can still take a free slot that they waited for. A step loses its blocked_json when it wakes, so the known
  // steps stay until their rows wait no more.
  function readSteps(db: Database) {
    const known = steps.filter((s) => db.query(SQL.stepWaits).get({ id: s.id }));
    const now = db.query(SQL.slotSteps).all() as Step[];
    steps = [...known.filter((s) => !now.some((n) => n.id === s.id)), ...now];
    const { limit, running } = review.slots(db);
    if (!steps.length || running.length >= limit) stepsUntil = 0;
    else stepsUntil ||= Date.now() + stepMs;
  }

  function go(db: Database, s: Start): StartResult | SearchStart {
    switch (s.kind) {
      case "checks":
        return review.startChecks(db, s.repo);
      case "review":
        return s.rereview ? review.rereview(db, s.pr, s.profile, s.setup) : review.review(db, s.pr, s.profile, s.setup);
      case "ask":
        return review.ask(db, s.pr, s.question, s.profile, s.parent);
      case "explain":
        return review.explain(db, s.pr, s.profile);
      case "describe":
        return review.describe(db, s.pr, s.profile);
      case "reply":
        return review.draftReplies(db, s.pr, s.threads, s.profile, s.bulk, s.judge);
      case "fix":
        return review.fix(db, s.pr, s, s.profile);
      case "discuss":
        return review.discuss(db, s.item, s.message, s.revision);
    }
  }

  // The run that holds the PR of s, or undefined.
  const holder = (slots: RunSlotsDto, s: Start) =>
    [...slots.running, ...slots.questions.running].find((r) => r.pr === s.pr && !sharesPr(s.kind, r.kind));

  // D8 and D9: the start of e as it is now. why: the targets that cannot go on. s null: none is left.
  function fresh(db: Database, e: Entry): { s: Start | null; why: string[] } {
    const s = follow(db, e.s);
    if (s.kind === "discuss") {
      const it = findingItem(db, s.item);
      if (it?.status !== "discarded" || e.was?.discarded) return { s: { ...s, revision: it?.revision ?? s.revision }, why: [] };
      const p = JSON.parse(it.payload_json) as { carried?: Carried; fixed?: FixedMark };
      const closed = p.carried && p.carried.verdict !== "open" ? `a re-review found it ${p.carried.verdict}.` : "it is discarded.";
      return { s: null, why: [p.fixed ? `it is fixed in ${p.fixed.short}.` : closed] };
    }
    if ((s.kind !== "fix" && s.kind !== "reply") || (s.kind === "reply" && s.bulk)) return { s, why: [] };
    const findings = s.kind === "fix" ? s.findings : undefined;
    if (!s.threads && !findings) return { s, why: [] };
    const t = review.targets(db, s.pr, { threads: s.threads, findings }, s.kind === "fix" && !!s.tell, e.was?.resolved);
    const goes = (p: Point) => {
      const was = e.was?.points?.find((x) => (p.finding === undefined ? x.thread === p.thread : copyOf(db, x.finding ?? 0) === p.finding));
      const name = pointName(db, s.pr, me(), p);
      const why = was && settledSince(was.state, pointState(db, s.pr, me(), p), name, usesOf(s));
      if (why) t.why.push(why);
      return !why;
    };
    t.threads = t.threads?.filter((thread) => goes({ thread }));
    t.findings = t.findings?.filter((finding) => goes({ finding }));
    const some = (t.threads?.length ?? 0) + (t.findings?.length ?? 0) > 0;
    const lists = { threads: t.threads?.length ? t.threads : undefined, ...(s.kind === "fix" && { findings: t.findings }) };
    return { s: some ? { ...s, ...lists } : null, why: t.why };
  }

  function startNext(db: Database) {
    readSteps(db);
    for (const e of [...list]) {
      const slots = review.slots(db);
      if (holder(slots, e.s)) continue;
      const pool = isQuestion(e.s.kind) ? slots.questions : slots;
      const free = pool.limit - pool.running.length;
      if (free <= 0) continue;
      if (!isQuestion(e.s.kind) && Date.now() < stepsUntil) {
        const first = steps.filter((s) => e.confirm || s.at < e.at);
        if (first.length >= (e.confirm ? 1 : free)) continue;
      }
      mine = new Set(slots.running.map((r) => r.run).filter((id) => mine.has(id)));
      if (e.confirm && mine.size >= Math.max(1, slots.limit - 1)) continue;
      let r: StartResult | SearchStart;
      let why: string[];
      try {
        const n = fresh(db, e);
        why = n.why;
        if (!n.s) {
          drop(db, e, lower(reasons(why)));
          continue;
        }
        r = go(db, n.s);
      } catch (err) {
        // The entry goes, or it blocks each later start.
        log(`A waiting ${e.s.kind} run did not start: ${(err as Error).message}`);
        drop(db, e, "The start failed. Start it again.");
        continue;
      }
      if ("run" in r) {
        if (e.confirm && r.status === 202) mine.add(r.run.id);
        drop(db, e, why.length ? lower(reasons(why)) : undefined, r.run.id);
      } else if ("search" in r) drop(db, e);
      else if ("error" in r) drop(db, e, r.error);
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
        if (why) drop(db, e, why);
      }
      startNext(db);
    } catch (err) {
      log(`The waiting runs could not go on: ${(err as Error).message}`);
    }
    if (list !== before) changed();
  }

  // A click. The run starts now, or it waits while another run holds its PR or every slot of its kind is in use.
  // wait false: the page does not know waiting, so it gets the 409 of the start.
  function click(db: Database, asked: Start, wait: boolean): StartResult | SearchStart | Waits {
    const box = boxOf(db, asked);
    const waits = list.find((e) => boxOf(db, e.asked) === box);
    // Only one start of a kind works on a finding or a thread. A message to Claude is a wish of its own, and an old page cannot show
    // what a start leaves out, so both get the 409.
    const whole = !wait || (asked.kind === "fix" && !!asked.tell);
    // A start for all threads names them now, so that the other starts know what it has. bulk: a named thread counts as a pick without it.
    let all = asked;
    if (asked.kind === "fix" && !asked.threads && !asked.findings) all = { ...asked, threads: review.allThreads(db, asked.pr, "fix") };
    if (asked.kind === "reply" && !asked.threads) all = { ...asked, threads: review.allThreads(db, asked.pr, "reply"), bulk: true };
    const others = list.filter((e) => e !== waits && e.s.kind === asked.kind && e.s.pr === asked.pr);
    const free = without(
      db,
      all,
      others.map((e) => pickOf(e.s)),
      "waits",
    );
    if (!free.s || (free.why && whole)) return { status: 409, error: free.why };
    const r = go(db, free.s);
    if (!("run" in r) && r.status === 404) return r;
    const s = free.s;
    const other = waits !== undefined && said(waits.s) !== said(s);
    // A review always names its profile: without one, the brief can change it during the wait.
    const profileId = s.kind === "review" ? (s.profile ?? review.brief(db, s.pr)?.profile) : s.profile;
    const picked = profileId === undefined ? undefined : profileOf(settings.profiles(), profileId);
    // An Explain run gives no review, so it never waits as a review and it never ends the wait of one.
    const explains = s.kind === "review" && picked?.explain;
    const cleared = left.delete(box);
    const starts = ("run" in r || "search" in r) && !explains && !other && waits;
    if (starts) drop(db, starts);
    const part = "run" in r && free.why;
    if (part) left.set(box, { ...lineOf({ id: ++ids, s }), why: lower(free.why), run: r.run.id });
    if (starts || cleared || part) changed();
    if (!("conflict" in r) || explains || !wait || stopped) return r;
    if (other) return { status: 409, error: WAITS_ALREADY[s.kind] as string };
    const rest = s.kind === "fix" || s.kind === "reply" ? without(db, s, review.works(db, s.pr, s.kind), "runs") : { s, why: "" };
    if (!rest.s || (rest.why && whole)) return { status: 409, error: rest.why };
    if (!waits && list.length >= MAX_WAITING) return { status: 409, error: FULL_LIST };
    const e = put(
      {
        id: ++ids,
        s: rest.s.kind === "review" ? { ...rest.s, profile: profileId } : rest.s,
        asked,
        ...(picked && { profile: { id: picked.id, name: picked.name } }),
        confirm: false,
        at: Date.now(),
        was:
          s.pr === null
            ? null
            : {
                ...(prOf(db, s.pr) as PrState),
                ...((s.kind === "fix" || s.kind === "reply") && { points: statesOf(db, rest.s as PrStart) }),
                ...(s.kind === "reply" && s.threads && { resolved: review.targets(db, s.pr, s, false).resolved }),
                ...(s.kind === "discuss" && { discarded: findingItem(db, copyOf(db, s.item))?.status === "discarded" }),
              },
      },
      waits,
    );
    changed();
    tick();
    const why = [free.why, rest.why].filter(Boolean).join(" ");
    return { status: 202, waiting: { id: e.id, place: list.indexOf(e) + 1, of: list.length, at: e.at, ...(why && { without: why }) } };
  }

  return {
    start: (db: Database, asked: PrStart, wait = true) => click(db, asked, wait) as StartResult | Waits,
    // The click on "Suggest checks". It always knows waiting.
    search: (db: Database, repo: RepoRef) => click(db, { kind: "checks", pr: null, repo }, true) as SearchStart | Waits,

    // The click of the confirm. false: the profile is unknown, or it is an Explain profile.
    startAll(db: Database, input: ReviewQueueInput): boolean {
      const profile = settings.profiles().find((p) => p.id === input.profile);
      if (!profile || profile.explain) return false;
      clearReviews();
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
        const s: Start = { kind: "review", pr, rereview, profile: profile.id, setup: {} };
        const e: Entry = {
          id: ++ids,
          s,
          asked: s,
          profile: { id: profile.id, name: profile.name },
          confirm: true,
          at: Date.now(),
          was,
        };
        const why = reviewing.has(pr) ? `${RUNNER.short} reviews it now.` : whyNot(db, e);
        const waits = list.find((x) => x.s.kind === "review" && x.s.pr === pr);
        if (!why && (waits || list.length < MAX_WAITING)) put(e, waits);
        // A review that waits already keeps its own click.
        else if (!waits) drop(db, e, why ?? FULL_LIST);
      }
      changed();
      tick();
      return true;
    },

    // It never ends a running run. id: any entry or line. The other inputs come from the review notes, so they touch only reviews: a
    // line with a text stays until its own OK.
    // search: the wait and the line of the search of one repository.
    cancel(input: { id?: number; pr?: number; left?: true; search?: RepoRef }) {
      if (input.search) {
        const box = searchBox(input.search);
        list = list.filter((e) => e.s.kind !== "checks" || searchBox(e.s.repo) !== box);
        left.delete(box);
      } else if (input.id !== undefined) {
        list = list.filter((e) => e.id !== input.id);
        for (const [box, l] of left) if (l.id === input.id) left.delete(box);
      } else {
        if (!input.left) list = list.filter((e) => e.s.kind !== "review" || (input.pr !== undefined && e.s.pr !== input.pr));
        if (input.left || input.pr !== undefined) clearReviews(input.pr);
      }
      changed();
    },

    // The part of GET /api/runs/slots. {}: nothing waits, and no line says why a run did not start.
    dto(): { queue?: ReviewQueueDto } {
      if (!list.length && !left.size) return {};
      const slots = review.slots(review.open());
      return {
        queue: {
          waiting: list.map((e) => {
            const holds = holder(slots, e.s)?.kind;
            const { s } = e;
            return {
              ...lineOf(e),
              ...(s.kind === "review" && { rereview: s.rereview, profile: s.profile }),
              at: e.at,
              ...(holds && { holds }),
            };
          }),
          left: [...left.values()],
        },
      };
    },
  };
}
