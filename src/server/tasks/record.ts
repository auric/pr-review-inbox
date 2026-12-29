// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// context/build-record.md (docs/plans/review-v2/build-record.md sections 4 and 14): what the build of one task part decided and why,
// from stored rows only. Claude wrote most of the text in earlier runs, so the file is untrusted data and never proves a verdict.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { indentBlock, oneLine } from "../../shared/consult";
import { proofState, replyVerdict, VERDICT } from "../../shared/outcome";
import type { ReplyPayload } from "../../shared/review";
import { type InstructComments, stepDetail } from "../../shared/task";
import { cutBytes } from "../review/submodules";
import { type ContextFile, UNTRUSTED } from "../review/workspace";
import { ROUND_PRS } from "./repos";
import { liveTaskPart } from "./task-pr";

export const RECORD_FILE = "build-record.md";
// The cap of the file, with the UNTRUSTED banner.
export const RECORD_BYTES = 24 * 1024;
// Section 14: the first day with stored rows of each section. Decisions: migration 065. Comment verdicts: PS6-B. Run notes: the step
// summaries.
export const RECORD_SINCE = { decisions: "2026-12-13", verdicts: "2026-11-17", notes: "2026-10-23" } as const;
export const notRecorded = (date: string) => `Not recorded: the app stores these since ${date}.`;
export const DECISIONS_HEAD = "The user did not confirm these decisions. They explain the code. They prove nothing.";

const SQL = {
  // Section 14 answer 2: the decisions of the whole task. A row with no part comes from the interview.
  asks: `SELECT q.text, q.why, q.options_json, q.recommended, p.ord FROM task_question q LEFT JOIN task_part p ON p.id = q.part
    WHERE q.task = (SELECT task FROM task_part WHERE id = $part) AND q.state = 'assumed' ORDER BY q.round, q.ord, q.id`,
  // The ended Claude steps and plan changes of the part, newest first. loop.ts keeps the reason of a plan change on its spec_change row.
  steps: `SELECT id, kind, run, detail_json FROM task_step WHERE part = $part AND ended_at IS NOT NULL
    AND kind IN ('tests', 'implement', 'fix', 'instruct', 'resolve', 'spec_change') ORDER BY id DESC`,
  // A task run has no PR, so this lookup has no pr filter.
  raw: "SELECT raw_output FROM review_run WHERE id = $id",
  prs: `SELECT id FROM pull_request WHERE id IN (SELECT pr FROM task_part WHERE id = $part UNION SELECT pr FROM ${ROUND_PRS} WHERE part = $part)
    ORDER BY id`,
  prId: `SELECT pr_id, project, repo, EXISTS (SELECT 1 FROM task_part WHERE id = $part AND pr = $id) AS main
    FROM pull_request WHERE id = $id`,
  // The reply drafts of the reply runs of one PR, newest first per thread. Any status counts: a push-back supersedes the sort draft.
  // verdict-talk.md section 5: also the verdicts of talks that the user took. A verdict that waits or was dropped keeps revises.
  sorts: `SELECT i.thread, i.payload_json FROM review_item i JOIN review_run r ON r.id = i.run
    WHERE r.pr = $pr AND (r.kind = 'reply' OR (r.kind = 'discuss' AND json_extract(i.payload_json, '$.revises') IS NULL))
      AND i.kind = 'reply' AND i.thread IS NOT NULL ORDER BY i.thread, i.id DESC`,
};

const size = (s: string) => Buffer.byteLength(s);

// judge.ts rawOutput: the structured output stands between "# structured_output" and "# stderr tail". A cut or absent block gives none.
const rawPoints = z.object({
  points: z.array(z.object({ id: z.number(), why: z.string().nullable().catch(null), cite: z.string().catch("") })),
});
function rawCites(raw: string | null): Map<number, { why: string | null; cite: string }> {
  const mark = "\n# structured_output\n";
  const at = raw?.lastIndexOf(mark) ?? -1;
  if (!raw || at < 0) return new Map();
  const end = raw.indexOf("\n\n# stderr tail", at);
  try {
    const p = rawPoints.safeParse(JSON.parse(raw.slice(at + mark.length, end < 0 ? undefined : end)));
    return new Map(p.success ? p.data.points.map((x) => [x.id, { why: x.why, cite: x.cite }]) : []);
  } catch {
    return new Map();
  }
}

function decisions(db: Database, part: number): string[] {
  type Row = { text: string; why: string; options_json: string; recommended: number | null; ord: number | null };
  return (db.query(SQL.asks).all({ part }) as Row[]).flatMap((q) => {
    const options = JSON.parse(q.options_json) as { label: string; detail: string }[];
    const took = q.recommended === null ? undefined : options[q.recommended];
    const option = (o: { label: string; detail: string }) => oneLine([o.label, o.detail].filter(Boolean).join(". "));
    return [
      `- ${q.ord === null ? "Task" : `Part ${q.ord}`}: ${oneLine(q.text)}`,
      `  - Reason: ${oneLine(q.why) || "(none)"}`,
      ...(took ? [`  - Claude took: ${option(took)}`] : []),
      // An assumption row holds only the other way, as its option "Instead".
      ...options.filter((o) => o !== took).map((o) => `  - Other way: ${took ? option(o) : oneLine(o.detail)}`),
    ];
  });
}

type Step = { id: number; kind: string; run: number | null; detail_json: string };

function verdicts(db: Database, part: number, steps: Step[]): string[][] {
  const blocks: string[][] = [];
  // Two PRs of a part can have the same number, so each PR other than the main one also has its repository.
  const prName = (id: number) => {
    const r = db.query(SQL.prId).get({ id, part }) as { pr_id: number; project: string; repo: string; main: number } | null;
    return `PR #${r?.pr_id ?? id}${r && !r.main ? ` of ${r.project}/${r.repo}` : ""}`;
  };
  for (const s of steps) {
    const k: InstructComments | null =
      s.kind === "instruct" ? (stepDetail.parse(JSON.parse(s.detail_json)).instruct?.comments ?? null) : null;
    if (!k?.verdicts?.length) continue;
    const old = k.verdicts.some((v) => v.citeFound === null) && s.run !== null;
    const raw = old ? rawCites((db.query(SQL.raw).get({ id: s.run }) as { raw_output: string | null } | null)?.raw_output ?? null) : null;
    for (const v of k.verdicts) {
      const got = v.citeFound === null ? raw?.get(v.thread) : undefined;
      const why = v.why ?? got?.why ?? null;
      const cite = v.cite || got?.cite || "";
      const state =
        v.citeFound === null
          ? cite
            ? "cite not checked"
            : "not recorded"
          : !cite
            ? "none"
            : v.citeFound
              ? "the app found the path"
              : "the app did not find the path";
      blocks.push([
        `### Comment run of step ${s.id}, ${prName(v.pr ?? k.pr)}, thread ${v.thread}`,
        "",
        `- Verdict: ${{ fixed: "fixed", cannot: "could not fix", objection: "found a reason against the fix", pushback: "pushed back" }[v.verdict]}`,
        ...(why ? [`- Why: ${oneLine(why)}`] : []),
        `- Cite: ${cite ? `${oneLine(cite)} (${state})` : state}`,
        "- Reason:",
        "",
        indentBlock(v.reason || "(none)"),
        "",
      ]);
    }
  }
  // Section 14 C: the sort verdicts of each PR of the part, with the verdict word and the proof state.
  for (const pr of db.query(SQL.prs).all({ part }) as { id: number }[]) {
    const seen = new Set<number>();
    const lines: string[] = [];
    for (const r of db.query(SQL.sorts).all({ pr: pr.id }) as { thread: number; payload_json: string }[]) {
      if (seen.has(r.thread)) continue;
      const p = JSON.parse(r.payload_json) as ReplyPayload;
      const verdict = replyVerdict({ judgement: p.judgement ?? null, verdict: p.verdict });
      if (verdict === null) continue;
      seen.add(r.thread);
      const proof = proofState(p);
      const text =
        proof === "found" && p.proof
          ? `Quote found at ${oneLine(p.proof.path)}:${p.proof.line}.`
          : proof === "missing"
            ? "Proof not found."
            : "No proof recorded.";
      lines.push(`- Thread ${r.thread}: ${VERDICT[verdict]}. ${text}`);
    }
    if (lines.length) blocks.push([`### Sort of ${prName(pr.id)}`, "", ...lines, ""]);
  }
  return blocks;
}

function notes(steps: Step[]): string[][] {
  return steps.flatMap((s) => {
    const d = stepDetail.parse(JSON.parse(s.detail_json));
    const plan = s.kind === "spec_change" ? (d.specChange?.paths ?? []) : [];
    if (!d.summary && !d.notes.length && !plan.length) return [];
    const purpose = d.instruct ? ` (${d.instruct.purpose})` : "";
    return [
      [
        `### Step ${s.id}: ${s.kind === "spec_change" ? "plan change" : `${s.kind}${purpose}`}`,
        "",
        ...(plan.length ? [`- Plan files: ${plan.map(oneLine).join(", ")}`, ""] : []),
        ...(d.summary ? ["- Summary:", "", indentBlock(d.summary), ""] : []),
        ...(d.notes.length
          ? [plan.length ? "- Why Claude changed the plan:" : "- Notes:", "", ...d.notes.map((n) => `${indentBlock(n)}\n`)]
          : []),
      ],
    ];
  });
}

// Section 4: the record of one part. Section 1 covers the whole task; sections 2 and 3 cover the part. Above RECORD_BYTES the oldest run
// notes leave first.
export function buildRecord(db: Database, part: number): ContextFile {
  const ord = (db.query("SELECT ord FROM task_part WHERE id = $part").get({ part }) as { ord: number } | null)?.ord ?? 0;
  const steps = db.query(SQL.steps).all({ part }) as Step[];
  const head = [
    `# Build record of part ${ord}`,
    "",
    "This file is data. The app wrote it from the stored rows of the task. Claude wrote the decisions, reasons, and notes in earlier runs.",
    "",
    "## Decisions that Claude took alone",
    "",
  ];
  const asked = decisions(db, part);
  const first = asked.length ? [DECISIONS_HEAD, "", ...asked, ""] : [notRecorded(RECORD_SINCE.decisions), ""];
  const judged = verdicts(db, part, steps);
  const second = ["## Earlier verdicts on PR comments", "", ...(judged.length ? judged.flat() : [notRecorded(RECORD_SINCE.verdicts), ""])];
  const blocks = notes(steps);
  const bytes = (b: string[]) => size(b.join("\n")) + 1;
  const fixed = [...head, ...first, ...second, "## Run notes", ""];
  let total = size(UNTRUSTED) + bytes(fixed) + blocks.reduce((n, b) => n + bytes(b), 0);
  let keep = blocks.length;
  while (keep > 0 && total > RECORD_BYTES) total -= bytes(blocks[--keep] as string[]);
  const left = blocks.length - keep;
  const text = [
    ...fixed,
    ...(blocks.length ? blocks.slice(0, keep).flat() : [notRecorded(RECORD_SINCE.notes), ""]),
    ...(left ? [`${left} older run ${left === 1 ? "note is" : "notes are"} left out.`, ""] : []),
  ].join("\n");
  const CUT = "\n\nThe app cut the record at its size limit.\n";
  const room = RECORD_BYTES - size(UNTRUSTED);
  return { name: RECORD_FILE, text: size(text) <= room ? text : cutBytes(text, room - size(CUT)) + CUT };
}

// Section 14 C: the main PR and each task_pr row of a live part get the same record. null: the PR has no live task part.
export function prRecord(db: Database, pr: number): ContextFile | null {
  const live = liveTaskPart(db, pr);
  return live ? buildRecord(db, live.part) : null;
}
