// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The stored searches and checks of a repository. docs/plans/review-v2/suggested-checks.md section 5 holds the two state machines, and
// each function here is one event of them. No function sends an event to the pages.
import type { Database } from "bun:sqlite";
import { cutText } from "../../shared/caps";
import {
  CHECK_MIN_PRS,
  CHECKS_MAX,
  type CheckSearchCounts,
  type CheckSearchDto,
  type CheckSource,
  type RepoCheckDto,
  type RepoChecksDto,
  type RepoRef,
  type RunUsage,
} from "../../shared/dto";
import type { RunErrorKind } from "../../shared/run-log";
import { checkCounts } from "./stats";

const QUOTE_MAX = 200;
const RESTART_TEXT = "The app restarted during the search. Start it again.";
const NO_COUNTS: CheckSearchCounts = { toRead: 0, read: 0, unread: 0, threads: 0, prs: 0, covered: 0, found: 0, left: 0 };

type CheckState = "proposed" | "kept" | "dismissed" | "replaced";
type CheckRow = {
  id: number;
  project: string;
  repo: string;
  text: string;
  why: string;
  status: CheckState;
  sources_json: string;
  decided_at: number | null;
};
type SearchRow = {
  id: number;
  status: CheckSearchDto["state"];
  error_kind: RunErrorKind | null;
  error_text: string | null;
  counts_json: string;
  log_json: string;
  usage_json: string | null;
  started_at: number;
  finished_at: number | null;
};
export type NewCheck = Pick<RepoCheckDto, "text" | "why" | "sources">;
export type SearchEnd = { usage?: RunUsage } & (
  | { status: "done"; checks: NewCheck[] }
  | { status: "failed"; kind: RunErrorKind; text: string }
  | { status: "stopped" }
);

const SQL = {
  recover: `UPDATE check_search SET status = 'failed', error_kind = 'restart', error_text = $text, finished_at = $now WHERE status = 'running'`,
  clear: "DELETE FROM check_search WHERE project = $project AND repo = $repo AND status <> 'running'",
  start: `INSERT INTO check_search (project, repo, status, counts_json, started_at) VALUES ($project, $repo, 'running', $counts, $now)
    ON CONFLICT (project, repo) DO NOTHING RETURNING id`,
  counts: "UPDATE check_search SET counts_json = json_patch(counts_json, $counts) WHERE id = $id AND status = 'running'",
  line: `UPDATE check_search SET log_json = json_insert(log_json, '$[#]', json_object('at', $now, 'text', $text))
    WHERE id = $id AND status = 'running'`,
  running: "SELECT project, repo, started_at FROM check_search WHERE id = $id AND status = 'running'",
  end: `UPDATE check_search SET status = $status, error_kind = $kind, error_text = $text, usage_json = $usage, finished_at = $now
    WHERE id = $id`,
  search: "SELECT * FROM check_search WHERE project = $project AND repo = $repo",
  checks: "SELECT * FROM repo_check WHERE project = $project AND repo = $repo ORDER BY id",
  check: "SELECT * FROM repo_check WHERE id = $id",
  add: `INSERT INTO repo_check (project, repo, text, why, status, sources_json, created_at, decided_at)
    VALUES ($project, $repo, $text, $why, $status, $sources, $now, $decided)`,
  decide: "UPDATE repo_check SET status = $status, decided_at = $now WHERE id = $id",
  dropProposed: "DELETE FROM repo_check WHERE project = $project AND repo = $repo AND status = 'proposed'",
};
// A caller can pass a PR row, and bun:sqlite refuses a name that the SQL does not have.
const key = ({ project, repo }: RepoRef): RepoRef => ({ project, repo });
const rowsOf = (db: Database, k: RepoRef) => db.query(SQL.checks).all(key(k)) as CheckRow[];
const sourcesOf = (r: CheckRow) => JSON.parse(r.sources_json) as CheckSource[];

// ---------- Search ----------

// The first use of a database in this process: no search of it can run.
export const recoverSearches = (db: Database, now = Date.now()) => void db.query(SQL.recover).run({ text: RESTART_TEXT, now });

// The ID of the new search. null: a search of this repository runs.
export const startSearch = (db: Database, k: RepoRef, now = Date.now()): number | null =>
  db.transaction(() => {
    db.query(SQL.clear).run(key(k));
    const row = db.query(SQL.start).get({ ...key(k), counts: JSON.stringify(NO_COUNTS), now }) as { id: number } | null;
    return row?.id ?? null;
  })();

// Both do nothing after the end of the search. line: a log line for the user, without a token.
export const countSearch = (db: Database, id: number, counts: Partial<CheckSearchCounts>) =>
  void db.query(SQL.counts).run({ id, counts: JSON.stringify(counts) });
export const logSearch = (db: Database, id: number, text: string, now = Date.now()) => void db.query(SQL.line).run({ id, text, now });

// false: the search ended before, so nothing changes. done: the new suggestions replace the old ones. The user can decide about a check
// while the search runs, so the texts and the threads of these checks leave the new suggestions here.
export const endSearch = (db: Database, id: number, end: SearchEnd, now = Date.now()): boolean =>
  db.transaction(() => {
    const s = db.query(SQL.running).get({ id }) as (RepoRef & { started_at: number }) | null;
    if (!s) return false;
    if (end.status === "done") {
      db.query(SQL.dropProposed).run(key(s));
      const decided = rowsOf(db, s);
      const texts = new Set(decided.map((r) => r.text));
      const gone = threadKeys(decided.filter((r) => r.status === "dismissed" || (r.decided_at ?? 0) >= s.started_at));
      let found = 0;
      for (const c of end.checks) {
        const sources = c.sources.filter((x) => !gone.has(threadKey(x.pr, x.comment)));
        const few = new Set(sources.map((x) => x.pr)).size < CHECK_MIN_PRS;
        if (few || texts.has(c.text)) {
          const why = few ? "You decided about its comments during the search." : "You decided about this text before.";
          logSearch(db, id, `Left out: "${c.text}" ${why}`, now);
          continue;
        }
        texts.add(c.text);
        found++;
        const stored = sources.map((x) => ({ ...x, quote: x.quote.length > QUOTE_MAX ? cutText(x.quote, QUOTE_MAX) : x.quote }));
        db.query(SQL.add).run({
          ...key(s),
          text: c.text,
          why: c.why,
          status: "proposed",
          sources: JSON.stringify(stored),
          now,
          decided: null,
        });
      }
      const { left } = JSON.parse((db.query(SQL.search).get(key(s)) as SearchRow).counts_json) as CheckSearchCounts;
      countSearch(db, id, { found, left: left + end.checks.length - found });
    }
    db.query(SQL.end).run({
      id,
      status: end.status,
      kind: end.status === "failed" ? end.kind : null,
      text: end.status === "failed" ? end.text : null,
      usage: end.usage ? JSON.stringify(end.usage) : null,
      now,
    });
    return true;
  })();

export const threadKey = (pr: number, comment: number) => `${pr}:${comment}`;
const threadKeys = (rows: CheckRow[]) => new Set(rows.flatMap((r) => sourcesOf(r).map((s) => threadKey(s.pr, s.comment))));
// The threads of the dismissed checks, by threadKey. A search does not read them.
export const dismissedThreads = (db: Database, k: RepoRef) => threadKeys(rowsOf(db, k).filter((r) => r.status === "dismissed"));

// ---------- Checks ----------

// The checks for the project instructions of a run, the oldest first.
export const keptChecks = (db: Database, k: RepoRef): { id: number; text: string }[] =>
  rowsOf(db, k)
    .filter((r) => r.status === "kept")
    .map(({ id, text }) => ({ id, text }));

export function repoChecks(db: Database, k: RepoRef): RepoChecksDto {
  const s = db.query(SQL.search).get(key(k)) as SearchRow | null;
  const rows = rowsOf(db, k);
  const counts = checkCounts(db, k, rows);
  const of = (status: CheckState) =>
    rows
      .filter((r) => r.status === status)
      .map((r): RepoCheckDto => ({ id: r.id, text: r.text, why: r.why, sources: sourcesOf(r), decidedAt: r.decided_at }));
  const byTime = (a: RepoCheckDto, b: RepoCheckDto) => (a.decidedAt ?? 0) - (b.decidedAt ?? 0) || a.id - b.id;
  return {
    search: s && {
      state: s.status,
      errorKind: s.error_kind,
      error: s.error_text,
      counts: JSON.parse(s.counts_json) as CheckSearchCounts,
      log: JSON.parse(s.log_json) as CheckSearchDto["log"],
      usage: s.usage_json === null ? null : (JSON.parse(s.usage_json) as RunUsage),
      startedAt: s.started_at,
      finishedAt: s.finished_at,
    },
    proposed: of("proposed"),
    kept: of("kept")
      .map((c) => ({ ...c, counts: counts.get(c.id) }))
      .sort(byTime),
    dismissed: of("dismissed").sort((a, b) => byTime(b, a)),
  };
}

export type Decision = { status: 200; repo: RepoRef } | { status: 404 | 409; error: string };
const GONE: Decision = { status: 404, error: "This suggestion is gone. A newer search replaced it." };
const EDITED: Decision = { status: 409, error: "This check has a newer text. Look at the list again." };

// The click on Keep, and the save of an edit. text: the edited text.
export const keepCheck = (db: Database, id: number, text?: string, now = Date.now()): Decision =>
  db.transaction((): Decision => {
    const r = db.query(SQL.check).get({ id }) as CheckRow | null;
    if (!r) return GONE;
    // The same edit from a second page.
    if (r.status === "replaced" && keptChecks(db, r).some((c) => c.text === text)) return { status: 200, repo: key(r) };
    if (r.status === "replaced") return EDITED;
    const edited = text !== undefined && text !== r.text;
    if (r.status === "kept" && !edited) return { status: 200, repo: key(r) };
    const kept = keptChecks(db, r);
    if (kept.some((c) => c.id !== id && c.text === (text ?? r.text)))
      return { status: 409, error: "This repository has this check already." };
    if (r.status !== "kept" && kept.length >= CHECKS_MAX)
      return { status: 409, error: `A repository can have ${CHECKS_MAX} checks. Remove one first.` };
    db.query(SQL.decide).run({ id, status: edited ? "replaced" : "kept", now });
    if (edited) db.query(SQL.add).run({ ...key(r), text, why: r.why, status: "kept", sources: r.sources_json, now, decided: now });
    return { status: 200, repo: key(r) };
  })();

// The click on Dismiss of a suggestion, and on Remove of a kept check.
export const dismissCheck = (db: Database, id: number, now = Date.now()): Decision =>
  db.transaction((): Decision => {
    const r = db.query(SQL.check).get({ id }) as CheckRow | null;
    if (!r) return GONE;
    if (r.status === "replaced") return EDITED;
    if (r.status !== "dismissed") db.query(SQL.decide).run({ id, status: "dismissed", now });
    return { status: 200, repo: key(r) };
  })();
