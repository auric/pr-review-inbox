// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Review quality (docs/plans/review-v2/spec.md section 4.2, design.md M3): outcome counts per profile name and prompt version,
// from the existing rows. No table of its own.
import type { Database } from "bun:sqlite";
import {
  type CheckCounts,
  DECISION_KEYS,
  type DecisionRow,
  type DecisionSplit,
  type DecisionStatsDto,
  DISCARD_REASONS,
  type PostOutcomes,
  type RepoRef,
  type ReviewStatsDto,
  type RunSummary,
  type RunUsage,
  riskOutcomes,
  type Volume,
} from "../../shared/dto";
import { type Carried, displayGroup, type FindingPayload, type SessionMark, severities } from "../../shared/review";
import { fileKind } from "./file-kind";
import { NOT_REVISION } from "./run-rows";
import { collapse } from "./validate";

const DAY_MS = 86_400_000;

// docs/plans/review-v2/recheck-findings.md section 6.12: the payload of a reply item r that withdraws the finding of its thread. The
// re-check phase marks an invalid finding. discuss.ts sets resolve only for the verdict withdrawn. scripts/eval/local.ts joins r too.
export const WITHDRAWAL = `(json_extract(r.payload_json, '$.recheck.verdict') = 'invalid'
    OR (json_extract(r.payload_json, '$.origin') = 'discuss' AND json_extract(r.payload_json, '$.resolve') = 1))`;

const SQL = {
  // Running, failed, and cancelled runs store no findings to triage. The self-review of a task (pr NULL) counts nowhere.
  runs: `SELECT id, COALESCE(profile_name, profile) AS profile, COALESCE(prompt_version, '1') AS version, summary_json, usage_json,
      started_at, finished_at FROM review_run
    WHERE pr IS NOT NULL AND kind = 'review' AND status IN ('completed', 'incomplete') AND started_at >= $since ORDER BY id`,
  // addressed and outdated need a confirmed post that holds the item. A general post holds many items.
  items: `SELECT i.id, i.run, i.status, i.edited, i.payload_json,
      EXISTS (SELECT 1 FROM post p, json_each(p.items_json) j
          JOIN comment c ON c.pr = p.pr AND c.comment_id = p.remote_id
        WHERE p.state = 'confirmed' AND json_extract(j.value, '$.id') = i.id
          AND (c.thread_resolved = 1 OR EXISTS (SELECT 1 FROM review_item f JOIN review_run fr ON fr.id = f.run
              JOIN fix_commit fc ON fc.id = json_extract(f.payload_json, '$.fix.id')
            WHERE fr.pr = p.pr AND f.kind = 'reply' AND f.thread = p.remote_id AND fc.state <> 'undone'))) AS addressed,
      EXISTS (SELECT 1 FROM post p, json_each(p.items_json) j
          JOIN comment c ON c.pr = p.pr AND c.comment_id = p.remote_id
        WHERE p.state = 'confirmed' AND json_extract(j.value, '$.id') = i.id AND c.orphaned_at > p.created_at) AS outdated,
      EXISTS (SELECT 1 FROM post p, json_each(p.items_json) j
          JOIN comment c ON c.pr = p.pr AND c.comment_id = p.remote_id
        WHERE p.state = 'confirmed' AND json_extract(j.value, '$.id') = i.id AND c.thread_resolved = 1) AS resolved,
      -- Section 6.12: the post w of a withdrawal reply resolved the thread of the inline post of the finding. An inline post holds one
      -- finding. A later reopen of the thread does not undo the withdrawal.
      EXISTS (SELECT 1 FROM post p
          JOIN post w ON w.pr = p.pr AND w.resolve_root = p.remote_id AND w.resolve_state = 'done' AND w.state = 'confirmed'
          JOIN review_item r ON r.id = json_extract(w.items_json, '$[0].id') AND r.kind = 'reply'
        WHERE p.kind = 'inline' AND p.state = 'confirmed' AND json_extract(p.items_json, '$[0].id') = i.id AND ${WITHDRAWAL}) AS withdrawn,
      -- The outbox posts only while the PR head is the run head, so another head now is a head after the post.
      EXISTS (SELECT 1 FROM post p, json_each(p.items_json) j
          JOIN comment c ON c.pr = p.pr AND c.comment_id = p.remote_id
          JOIN pull_request pr ON pr.id = p.pr JOIN review_run pr_run ON pr_run.id = p.run
        WHERE p.state = 'confirmed' AND json_extract(j.value, '$.id') = i.id
          AND (pr.source_head <> pr_run.source_head OR pr.state IN ('MERGED', 'DECLINED'))) AS moved,
      EXISTS (SELECT 1 FROM review_item c WHERE c.kind = 'finding' AND json_extract(c.payload_json, '$.carried.from') = i.id) AS copied
    FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE i.kind = 'finding' AND r.pr IS NOT NULL AND r.kind = 'review' AND r.status IN ('completed', 'incomplete') AND r.started_at >= $since
    ORDER BY i.id`,
  // postable-risks.md Q3: the question items that a risk made, with their carried copies. A copy keeps fromRisk. A revision of a question
  // keeps it too, and it is no question of its own (docs/plans/review-v2/spec.md section 2.20).
  riskQuestions: `SELECT i.id, i.run, i.status, i.payload_json FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE i.kind = 'question' AND json_extract(i.payload_json, '$.fromRisk') IS NOT NULL AND ${NOT_REVISION}
      AND r.pr IS NOT NULL AND r.kind = 'review' AND r.status IN ('completed', 'incomplete') AND r.started_at >= $since
    ORDER BY i.id`,
  // The findings of the runs of SQL.items, for all time too, so it has no subquery per row.
  decided: `SELECT i.id, i.status, i.path, i.payload_json, json_extract(r.summary_json, '$.volume') AS volume
    FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE i.kind = 'finding' AND r.pr IS NOT NULL AND r.kind = 'review' AND r.status IN ('completed', 'incomplete') AND r.started_at >= $since
    ORDER BY i.id`,
  // suggested-checks.md section 6: the finished PR reviews of a repository that had kept checks, and the findings of all its PR reviews,
  // because a later review can hold the copy of a finding.
  checkRuns: `SELECT r.id, r.started_at, json_extract(r.instructions_json, '$.checks') AS checks
    FROM review_run r JOIN pull_request p ON p.id = r.pr
    WHERE p.project = $project AND p.repo = $repo AND r.kind = 'review' AND r.status IN ('completed', 'incomplete')
      AND json_extract(r.instructions_json, '$.checks') IS NOT NULL
    ORDER BY r.started_at, r.id`,
  checkItems: `SELECT i.id, i.run, i.status, i.path, i.payload_json, json_extract(r.summary_json, '$.volume') AS volume
    FROM review_item i JOIN review_run r ON r.id = i.run JOIN pull_request p ON p.id = r.pr
    WHERE i.kind = 'finding' AND p.project = $project AND p.repo = $repo AND r.kind = 'review' AND r.status IN ('completed', 'incomplete')
    ORDER BY i.id`,
  copied: `SELECT DISTINCT json_extract(payload_json, '$.carried.from') AS id FROM review_item
    WHERE kind = 'finding' AND json_extract(payload_json, '$.carried.from') IS NOT NULL`,
  // The rule of withdrawn in SQL.items.
  withdrawn: `SELECT DISTINCT json_extract(p.items_json, '$[0].id') AS id FROM post p
      JOIN post w ON w.pr = p.pr AND w.resolve_root = p.remote_id AND w.resolve_state = 'done' AND w.state = 'confirmed'
      JOIN review_item r ON r.id = json_extract(w.items_json, '$[0].id') AND r.kind = 'reply'
    WHERE p.kind = 'inline' AND p.state = 'confirmed' AND ${WITHDRAWAL}`,
};

type RunRow = {
  id: number;
  profile: string;
  version: string;
  summary_json: string | null;
  usage_json: string | null;
  started_at: number;
  finished_at: number | null;
};
type ItemRow = {
  id: number;
  run: number;
  status: string;
  edited: number;
  payload_json: string;
  addressed: number;
  outdated: number;
  resolved: number;
  withdrawn: number;
  moved: number;
  copied: number;
};
type QuestionRow = { id: number; run: number; status: string; payload_json: string };
export type StatsPayload = FindingPayload & {
  carried?: Carried;
  fixed?: unknown;
  session?: SessionMark;
  revises?: number;
  discardReason?: { code: string };
};

type RiskStats = NonNullable<ReviewStatsDto["risks"]>;
const riskStats = (d: ReviewStatsDto): RiskStats =>
  (d.risks ??= {
    runs: 0,
    listed: 0,
    found: 0,
    asked: 0,
    cleared: 0,
    covered: 0,
    open: 0,
    posted: 0,
    discarded: 0,
    questions: { posted: 0, discarded: 0 },
  });

// A discard by the check, a fix commit, a closing re-review, or a session reject is not a triage by the user.
// A reason chip comes only from the user. hasCopy: a re-review carried the item, which discarded the source.
export function userDiscard(p: StatsPayload, hasCopy: boolean): boolean {
  if (p.discardReason) return true;
  return !(
    p.discardedBy === "verify" ||
    hasCopy ||
    p.fixed ||
    p.session?.verdict === "reject" ||
    (p.carried && p.carried.verdict !== "open")
  );
}

// Candidate A (review-ideas.md): changed = the anchor turned orphaned after the post. moved = the PR got a new head or closed.
// A posted finding stays pending until it is resolved, its line changed, or moved is true. withdrawn: the user withdrew the finding
// in its thread (recheck-findings.md section 6.12). It wins, so the finding is neither addressed nor open.
export function postOutcome(o: { resolved: boolean; changed: boolean; moved: boolean; withdrawn?: boolean }): keyof PostOutcomes {
  if (o.withdrawn) return "withdrawn";
  if (o.resolved || o.changed) return "addressed";
  return o.moved ? "open" : "pending";
}

// The newest copy of each carried item. Copies have higher IDs than their sources.
function lastCopy<T extends { id: number; p: { carried?: Carried } }>(items: T[]): (i: T) => T {
  const copyOf = new Map<number, T>();
  for (const i of items) if (i.p.carried) copyOf.set(i.p.carried.from, i);
  return (i) => {
    let at = i;
    for (let next = copyOf.get(at.id); next; next = copyOf.get(at.id)) at = next;
    return at;
  };
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  const at = (k: number) => s[k] as number;
  return s.length % 2 ? at(m) : (at(m - 1) + at(m)) / 2;
}

export function reviewStats(db: Database, days: number, now = Date.now()): ReviewStatsDto[] {
  const since = now - days * DAY_MS;
  const runs = db.query(SQL.runs).all({ since }) as RunRow[];
  const items = (db.query(SQL.items).all({ since }) as ItemRow[]).map((r) => ({ ...r, p: JSON.parse(r.payload_json) as StatsPayload }));
  const last = lastCopy(items);

  const groups = new Map<string, { dto: ReviewStatsDto; minutes: number[] }>();
  const runInfo = new Map<number, { group: ReviewStatsDto; volume: Volume | undefined; checked: boolean }>();
  for (const r of runs) {
    const key = JSON.stringify([r.profile, r.version]);
    let g = groups.get(key);
    if (!g) {
      const byReason = Object.fromEntries([...DISCARD_REASONS, "none"].map((c) => [c, 0])) as ReviewStatsDto["discarded"]["byReason"];
      g = {
        dto: {
          profile: r.profile,
          promptVersion: r.version,
          runs: 0,
          candidates: 0,
          refuted: 0,
          unsure: 0,
          shown: 0,
          accepted: 0,
          acceptedShown: 0,
          edited: 0,
          discarded: { total: 0, byReason },
          posted: 0,
          addressed: 0,
          outdated: 0,
          outcomes: Object.fromEntries(
            severities.map((v) => [v, { addressed: 0, open: 0, pending: 0, withdrawn: 0 }]),
          ) as ReviewStatsDto["outcomes"],
          medianMinutes: null,
          usage: { costUsd: 0, turns: 0 },
          questions: { runs: 0, asked: 0, answered: 0, findings: 0, kept: 0 },
        },
        minutes: [],
      };
      groups.set(key, g);
    }
    const d = g.dto;
    d.runs++;
    const summary = r.summary_json ? (JSON.parse(r.summary_json) as Partial<RunSummary>) : {};
    if (summary.verify) {
      d.candidates += summary.verify.candidates;
      d.refuted += summary.verify.refuted;
      d.unsure += summary.verify.unsure;
    }
    // docs/plans/review-v2/review-questions.md: runs before prompt version 2.7 have no question counts.
    const q = summary.finderQuestions;
    if (q) {
      d.questions.runs++;
      d.questions.asked += q.asked;
      d.questions.answered += q.answered;
      d.questions.findings += q.findings;
      d.questions.kept += q.kept;
    }
    // risk-check.md section 4.9: runs before the risk check have no finderRisks key.
    const fr = summary.finderRisks;
    if (fr) {
      const r = riskStats(d);
      r.runs++;
      for (const k of riskOutcomes) r[k] += fr[k];
      r.listed += fr.listed;
    }
    if (r.usage_json) {
      const u = JSON.parse(r.usage_json) as RunUsage;
      d.usage.costUsd += u.costUsd ?? 0;
      d.usage.turns += u.turns ?? 0;
    }
    if (r.finished_at !== null) g.minutes.push((r.finished_at - r.started_at) / 60_000);
    runInfo.set(r.id, { group: d, volume: summary.volume, checked: summary.verify !== undefined });
  }

  for (const i of items) {
    const run = runInfo.get(i.run);
    // A copy counts in the run of its source. A revision of a finding (payload revises) is no finding of its own.
    if (!run || i.p.carried || i.p.revises !== undefined) continue;
    const d = run.group;
    // A run from before the check phase has no candidate count: each stored finding was a candidate.
    if (!run.checked) d.candidates++;
    const shown = displayGroup(i.p, run.volume) === "main";
    if (shown) d.shown++;
    const end = last(i);
    if (end.status === "accepted" || end.status === "posted") {
      d.accepted++;
      if (shown) d.acceptedShown++;
      if (end.edited) d.edited++;
    }
    if (end.status === "posted") {
      d.posted++;
      const withdrawn = end.withdrawn === 1;
      if (end.addressed && !withdrawn) d.addressed++;
      if (end.outdated) d.outdated++;
      const sev = d.outcomes[end.p.severity];
      if (sev) sev[postOutcome({ withdrawn, resolved: end.resolved === 1, changed: end.outdated === 1, moved: end.moved === 1 })]++;
    }
    if (end.status === "discarded" && userDiscard(end.p, end.copied === 1)) {
      d.discarded.total++;
      const code = end.p.discardReason?.code;
      d.discarded.byReason[code && code in d.discarded.byReason ? (code as keyof typeof d.discarded.byReason) : "none"]++;
    }
    if (i.p.category === "risk") {
      const r = riskStats(d);
      if (end.status === "posted") r.posted++;
      if (end.status === "discarded" && userDiscard(end.p, end.copied === 1)) r.discarded++;
    }
  }

  const questions = (db.query(SQL.riskQuestions).all({ since }) as QuestionRow[]).map((r) => ({
    ...r,
    p: JSON.parse(r.payload_json) as { carried?: Carried },
  }));
  const lastQuestion = lastCopy(questions);
  for (const i of questions) {
    const run = runInfo.get(i.run);
    if (!run || i.p.carried) continue;
    const end = lastQuestion(i);
    const r = riskStats(run.group).questions;
    if (end.status === "posted") r.posted++;
    if (end.status === "discarded") r.discarded++;
  }

  return [...groups.values()]
    .map((g) => ({ ...g.dto, medianMinutes: median(g.minutes) }))
    .sort((a, b) => a.profile.localeCompare(b.profile) || b.promptVersion.localeCompare(a.promptVersion, undefined, { numeric: true }));
}

type DecidedRow = { id: number; status: string; path: string | null; payload_json: string; volume: Volume | null };
const VERDICT: Partial<Record<string, string>> = { confirmed: "confirmed", unsure: "unsure", question: "unsure", refuted: "refuted" };

// Each finding that the user saw or decided about, once. did: the decision about its newest copy, or null. rows: in the order of the IDs.
function decisions<T extends DecidedRow>(db: Database, rows: T[]) {
  const items = rows.map((r) => ({ ...r, p: JSON.parse(r.payload_json) as StatsPayload }));
  const ids = (sql: string) => new Set((db.query(sql).all() as { id: number }[]).map((r) => r.id));
  const copied = ids(SQL.copied);
  const withdrawn = ids(SQL.withdrawn);
  const last = lastCopy(items);
  return items
    .filter((i) => !i.p.carried && i.p.revises === undefined)
    .map((i) => {
      const end = last(i);
      const drop = end.status === "posted" ? withdrawn.has(end.id) : end.status === "discarded" && userDiscard(end.p, copied.has(end.id));
      const did = drop ? ("discarded" as const) : end.status === "posted" ? ("posted" as const) : null;
      return { i, did, shown: displayGroup(i.p, i.volume ?? undefined) === "main" };
    })
    .filter((x) => x.shown || x.did);
}

// The decisions of the user per check outcome, severity, file kind, and check. days 0: all time.
export function decisionStats(db: Database, days: number, now = Date.now()): DecisionStatsDto {
  const since = days === 0 ? 0 : now - days * DAY_MS;
  const splits = Object.keys(DECISION_KEYS) as DecisionSplit[];
  const out = Object.fromEntries(
    splits.map((s) => [
      s,
      DECISION_KEYS[s].map((key): DecisionRow => ({ key, shown: 0, posted: 0, discarded: 0, more: { posted: 0, discarded: 0 } })),
    ]),
  ) as DecisionStatsDto;
  for (const { i, did, shown } of decisions(db, db.query(SQL.decided).all({ since }) as DecidedRow[])) {
    // The finder writes module, so it can hold any text.
    const module = i.p.module ?? "core";
    const keys: Record<DecisionSplit, string> = {
      outcome: VERDICT[i.p.verify?.verdict ?? ""] ?? "unchecked",
      severity: i.p.severity,
      file: fileKind(i.path ?? ""),
      check: (DECISION_KEYS.check as readonly string[]).includes(module) ? module : "core",
    };
    for (const s of splits) {
      const row = out[s].find((r) => r.key === keys[s]);
      if (!row) continue;
      if (shown) row.shown++;
      if (did) (shown ? row : row.more)[did]++;
    }
  }
  for (const s of splits) out[s] = out[s].filter((r) => r.shown + r.more.posted + r.more.discarded > 0);
  return out;
}

// suggested-checks.md section 6: what each check gave, by its ID. A check without a finished PR review has no entry. checks: each check of
// the repository, also one that is not in use now, because a run names the checks of its time.
export function checkCounts(
  db: Database,
  { project, repo }: RepoRef,
  checks: readonly { id: number; text: string }[],
): Map<number, CheckCounts> {
  const out = new Map<number, CheckCounts>();
  const had = new Map<number, number[]>();
  for (const r of db.query(SQL.checkRuns).all({ project, repo }) as { id: number; started_at: number; checks: string }[]) {
    const ids = JSON.parse(r.checks) as number[];
    had.set(r.id, ids);
    for (const id of ids) {
      const c = out.get(id);
      if (c) c.reviews++;
      else out.set(id, { reviews: 1, since: r.started_at, found: 0, posted: 0, discarded: 0 });
    }
  }
  if (!out.size) return out;
  // The prompt shows a check as a list item, with each "@" path in a code span. The quote can hold or leave out both marks.
  const plain = (s: string) => collapse(s.replaceAll("`", ""));
  const texts = new Map(checks.map((c) => [c.id, plain(`- ${c.text}`)]));
  for (const { i, did } of decisions(db, db.query(SQL.checkItems).all({ project, repo }) as (DecidedRow & { run: number })[])) {
    const rule = i.p.module === "rules" ? plain(i.p.rule ?? "") : "";
    if (!rule) continue;
    // A quote that two checks of the run hold names none of them.
    const [id, ...more] = (had.get(i.run) ?? []).filter((x) => texts.get(x)?.includes(rule));
    const c = id !== undefined && !more.length ? out.get(id) : undefined;
    if (!c) continue;
    c.found++;
    if (did) c[did]++;
  }
  return out;
}
