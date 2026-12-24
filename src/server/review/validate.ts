// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Anchor validator (plan v3 WP9) with the changed-line, cause, and rule checks and the overlap groups (docs/plans/review-v2/spec.md
// section 1.7), earlier-finding validator (r2 S-RR), re-check validator (recheck-findings.md section 6.7), reply validator (replies.md WP17), and answer validator (thread-outcome.md section 9).
// Pure: the caller passes the file contents, the diff, and the run's agent names.
import { MAX_NOTE } from "../../shared/dto";
import {
  type Anchor,
  type AnchoredFinding,
  type AnsweredQuestion,
  type Coverage,
  type DropReason,
  type EarlierVerdict,
  type ExcerptLine,
  type Finding,
  lineOf,
  type RecheckEntry,
  type RecheckVerdict,
  type ReplyPayload,
  type ReplyResult,
  type ReviewResult,
  type Side,
  type StoredFinding,
  type ValidatedResult,
  type Verdict,
} from "../../shared/review";
import { type DiffFile, parseDiff } from "./diffmap";
import { checkCites } from "./notes";
import type { ReplyThread } from "./prompt";
import { checkQuotes, type ThreadMessage } from "./quote";

export const CONTEXT_LINES = 3;
// ponytail: fixed caps that bound the scan per finding and the excerpt size. Raise them if real reviews hit them.
export const MAX_FILE_CHARS = 4 * 1024 * 1024;
export const MAX_RANGE_LINES = 100;
export const MAX_LINE_CHARS = 1000;

// One loaded project instruction file as the prompt shows it (instructions.ts). scope: the folder that it applies to, or null for
// all files.
export type RuleSource = { scope: string | null; text: string };

export type ValidateInput = {
  result: ReviewResult;
  // Output of `git diff -M -U3 <base> <head>`.
  diff: string;
  // Contents at head (the worktree), keyed by repository path.
  newFiles: ReadonlyMap<string, string>;
  // Contents at base, keyed by base path. A file outside the diff is the same on both sides, so it may be absent here.
  oldFiles: ReadonlyMap<string, string>;
  // Subagent names of the run's Agent events.
  agents: readonly string[];
  explain?: boolean;
  // The project instructions of the run. Absent: none, so every rule finding drops.
  rules?: readonly RuleSource[];
  // The critic (part-session.md section 2.7): a finding stays only when each line of its anchor range is an added line.
  addedOnly?: boolean;
};

export const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

// A repository path with "/" separators, or null for a path that can leave the snapshot.
// git refuses to track a ".git" part (verify_path), so such a path is never in the snapshot.
export function repoPath(raw: string): string | null {
  const p = raw.replaceAll("\\", "/");
  if (p.includes("\0") || p.startsWith("/") || /^[A-Za-z]:/.test(p)) return null;
  const parts = p.split("/").filter((s) => s !== "" && s !== ".");
  if (!parts.length || parts.some((s) => s === ".." || s.toLowerCase() === ".git")) return null;
  return parts.join("/");
}

// The file lines, and the whole file after whitespace collapse with the start of each line in it.
type Text = { lines: string[]; flat: string; starts: number[]; lineOf: number[] };

function prepare(content: string): Text {
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let flat = "";
  const starts: number[] = [];
  const lineOf: number[] = [];
  for (const [i, raw] of lines.entries()) {
    const l = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    lines[i] = l;
    const c = collapse(l);
    if (!c) continue;
    if (flat) flat += " ";
    starts.push(flat.length);
    lineOf.push(i + 1);
    flat += c;
  }
  return { lines, flat, starts, lineOf };
}

// The line of a non-space character of flat.
function lineAt(t: Text, pos: number): number {
  let lo = 0;
  let hi = t.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((t.starts[mid] as number) <= pos) lo = mid;
    else hi = mid - 1;
  }
  return t.lineOf[lo] as number;
}

// D4: the window nearest to the reported line in the whole file, ties to the lower line.
// A window keeps the reported height h, and grows when the quote spans more lines.
function nearest(t: Text, quote: string, line: number, h: number): { s: number; e: number } | null {
  let best: { s: number; e: number } | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  const n = t.lines.length;
  for (let p = t.flat.indexOf(quote); p !== -1; p = t.flat.indexOf(quote, p + 1)) {
    const a = lineAt(t, p);
    // A later match starts on line a or after, so its window starts on line a - h + 1 or after.
    if (a - h + 1 - line > bestD) break;
    const b = lineAt(t, p + quote.length - 1);
    const height = Math.max(h, b - a + 1);
    const s = Math.min(Math.max(line, b - height + 1, 1), a, n - height + 1);
    const d = Math.abs(s - line);
    if (d < bestD || (d === bestD && best && s < best.s)) {
      best = { s, e: s + height - 1 };
      bestD = d;
    }
  }
  return best;
}

function excerpt(t: Text, file: DiffFile | undefined, side: Side, s: number, e: number): ExcerptLine[] {
  const ws = Math.max(1, s - CONTEXT_LINES);
  const we = Math.min(t.lines.length, e + CONTEXT_LINES);
  const kinds = side === "new" ? file?.newLines : file?.oldLines;
  const other = side === "new" ? "del" : "add";
  const at = (r: { old: number; new: number }) => (side === "new" ? r.new : r.old);
  // Rows of the other side sit between the window lines, never at its edges.
  const extra = file?.rows.filter((r) => r.kind === other && at(r) > ws && at(r) <= we) ?? [];
  const ctxOld = new Map(
    side === "new"
      ? file?.rows.filter((r) => r.kind === "ctx" && r.new >= ws && r.new <= we).map((r): [number, number] => [r.new, r.old])
      : [],
  );
  const clip = (s: string) => s.slice(0, MAX_LINE_CHARS);
  const out: ExcerptLine[] = [];
  let j = 0;
  for (let k = ws; k <= we; k++) {
    for (let r = extra[j]; r && at(r) === k; r = extra[++j])
      out.push({ n: side === "new" ? r.old : r.new, kind: other, text: clip(r.text) });
    const kind = kinds?.get(k);
    const old = ctxOld.get(k);
    out.push({
      n: k,
      kind: kind ?? "ctx",
      text: clip(t.lines[k - 1] as string),
      ...(kind === "ctx" ? { hunk: true as const } : {}),
      ...(old === undefined ? {} : { old }),
    });
  }
  return out;
}

// The place fields of a finding or of its cause.
type Placed = Pick<StoredFinding, "path" | "side" | "line" | "lineEnd" | "anchorText">;

// anchor: the anchor of one place against the diff and the file contents, or the reason to drop it.
// changed: spec.md section 1.7 step 2, the anchor range holds an added line (side new) or a removed line (side old).
export function anchorer(input: Pick<ValidateInput, "diff" | "newFiles" | "oldFiles">) {
  const files = parseDiff(input.diff);
  const byNew = new Map<string, DiffFile>();
  const byOld = new Map<string, DiffFile>();
  for (const f of files) {
    if (f.path !== null) byNew.set(f.path, f);
    if (f.oldPath !== null) byOld.set(f.oldPath, f);
  }
  const texts = new Map<string, Text>();
  const text = (key: string, content: string) => {
    const t = texts.get(key) ?? prepare(content);
    texts.set(key, t);
    return t;
  };
  const changed = (a: Anchor, side: Side): boolean => {
    const file = byNew.get(a.path) ?? byOld.get(a.path);
    const lines = side === "new" ? file?.newLines : file?.oldLines;
    const kind = side === "new" ? "add" : "del";
    for (let k = a.line; k <= a.lineEnd; k++) if (lines?.get(k) === kind) return true;
    return false;
  };
  // Each line of the anchor range is an added line of side new.
  const added = (a: Anchor, side: Side): boolean => {
    const lines = side === "new" ? (byNew.get(a.path) ?? byOld.get(a.path))?.newLines : undefined;
    for (let k = a.line; k <= a.lineEnd; k++) if (lines?.get(k) !== "add") return false;
    return true;
  };

  // The file of a place with its text, or the reason to drop the place.
  const fileOf = (f: Placed) => {
    const p = repoPath(f.path);
    if (p === null) return "path";
    const file = byNew.get(p) ?? byOld.get(p);
    const path = file ? ((file.path ?? file.oldPath) as string) : p;
    const oldPath = file?.oldPath && file.path && file.oldPath !== file.path ? file.oldPath : null;
    const src = file ? (f.side === "new" ? file.path : file.oldPath) : p;
    const sideFiles = f.side === "new" ? input.newFiles : input.oldFiles;
    // A file outside the diff is the same at base and head.
    const content = src === null ? undefined : (sideFiles.get(src) ?? (file ? undefined : input.newFiles.get(src)));
    if (content === undefined) return "file";
    if (content.length > MAX_FILE_CHARS) return "size";
    return { file, path, oldPath, t: text(`${f.side}:${src}`, content) };
  };

  const anchor = (f: Placed): Anchor | DropReason => {
    const at = fileOf(f);
    if (typeof at === "string") return at;
    const { file, path, oldPath, t } = at;
    const quote = collapse(f.anchorText);
    if (!quote) return "match";

    const end = f.lineEnd ?? f.line;
    const valid = f.line >= 1 && end >= f.line && end <= t.lines.length && end - f.line < MAX_RANGE_LINES;
    let state: Anchor["state"] = "exact";
    let s = f.line;
    let e = end;
    if (!(valid && collapse(t.lines.slice(f.line - 1, end).join("\n")).includes(quote))) {
      const w = nearest(t, quote, f.line, valid ? end - f.line + 1 : 1);
      if (!w) return "match";
      if (w.e - w.s >= MAX_RANGE_LINES) return "size";
      state = "moved";
      s = w.s;
      e = w.e;
    }
    const lines = f.side === "new" ? file?.newLines : file?.oldLines;
    for (let k = s; k <= e; k++) if (!lines?.has(k)) state = "outside";
    return { state, path, oldPath, line: s, lineEnd: e, excerpt: excerpt(t, file, f.side, s, e) };
  };

  // The place of a line that the user chose. sure: one line of the file is that line, and it holds a letter or a digit. Else the place is
  // only the line number, inside the file. null: no such file.
  const lineAnchor = (f: Placed): { anchor: Anchor; sure: boolean } | null => {
    const at = fileOf(f);
    if (typeof at === "string" || !at.t.lines.length) return null;
    const { file, path, oldPath, t } = at;
    const code = collapse(f.anchorText);
    // The excerpt that gives the code cuts its lines at the same length.
    const hits = /[\p{L}\p{N}]/u.test(code)
      ? t.lines.flatMap((l, i) => (collapse(l.slice(0, MAX_LINE_CHARS)) === code ? [i + 1] : []))
      : [];
    const sure = hits.length === 1;
    const line = sure ? (hits[0] as number) : Math.min(Math.max(f.line, 1), t.lines.length);
    const shown = (f.side === "new" ? file?.newLines : file?.oldLines)?.has(line);
    const state = !shown ? "outside" : line === f.line ? "exact" : "moved";
    return { anchor: { state, path, oldPath, line, lineEnd: line, excerpt: excerpt(t, file, f.side, line, line) }, sure };
  };

  // The finding at the one exact match of its anchorText in the new side of another changed file, else null. Two or more matches
  // give null, because the place is not certain. A file absent from newFiles counts as no match.
  const relocate = <T extends Placed>(f: T): T | null => {
    const quote = collapse(f.anchorText);
    if (!quote) return null;
    const own = repoPath(f.path);
    let hit: { path: string; s: number; e: number } | null = null;
    for (const file of files) {
      if (file.path === null || file.binary || file.path === own || file.oldPath === own) continue;
      const content = input.newFiles.get(file.path);
      if (content === undefined || content.length > MAX_FILE_CHARS) continue;
      const t = text(`new:${file.path}`, content);
      for (let p = t.flat.indexOf(quote); p !== -1; p = t.flat.indexOf(quote, p + 1)) {
        if (hit) return null;
        hit = { path: file.path, s: lineAt(t, p), e: lineAt(t, p + quote.length - 1) };
      }
    }
    return hit && { ...f, path: hit.path, side: "new", line: hit.s, lineEnd: hit.e === hit.s ? null : hit.e };
  };
  return { anchor, lineAnchor, changed, added, relocate };
}

// The file of an anchored line: the new path on side new, the base path on side old.
const sidePath = (a: Anchor, side: Side) => (side === "old" ? (a.oldPath ?? a.path) : a.path);

// spec.md section 1.7 step 5: the rule quote, whitespace collapsed, is in a loaded file whose scope covers the path ("held"), only in
// files of other scopes ("scope"), or in no file ("missing").
function ruleCheck(sources: readonly RuleSource[]) {
  const flat = sources.map((s) => ({ scope: s.scope, text: collapse(s.text) }));
  return (rule: string, path: string): "held" | "scope" | "missing" => {
    const q = collapse(rule);
    const quoted = flat.filter((s) => s.text.includes(q));
    if (quoted.some((s) => s.scope === null || path.startsWith(`${s.scope}/`))) return "held";
    return quoted.length ? "scope" : "missing";
  };
}

// kept: for each finding of the result, its index in findings, or null when the validator dropped it.
export function validate(input: ValidateInput): ValidatedResult & { kept: (number | null)[] } {
  const { findings, ...rest } = input.result;
  if (input.explain) return { ...rest, findings: [], dropped: [], kept: findings.map(() => null) };
  const { anchor, changed, added, relocate } = anchorer(input);
  const holds = ruleCheck(input.rules ?? []);
  const agents = new Set(input.agents);
  const out: ValidatedResult & { kept: (number | null)[] } = { ...rest, findings: [], dropped: [], kept: [] };
  const drop = (f: Finding, reason: DropReason) => {
    out.dropped.push({ ...f, reason });
    out.kept.push(null);
  };
  // A polish mark of the model drops. Only findings stored before 2026-11-28 keep one (docs/plans/review-v2/minor-fold.md).
  for (const { preexisting: marked, polish: _polish, ...raw } of findings) {
    let f: Finding = { ...raw, agent: raw.agent !== null && agents.has(raw.agent) ? raw.agent : null };
    let a = anchor(f);
    let movedFrom: AnchoredFinding["movedFrom"];
    // A wrong file: the quote can be in another changed file. The new place must hold a changed line, else the first drop stays.
    const moved = a === "file" || a === "match" ? relocate(f) : null;
    const at = moved && anchor(moved);
    if (moved && at && typeof at !== "string" && changed(at, "new")) {
      movedFrom = { path: f.path, line: f.line };
      f = moved;
      a = at;
    }
    if (typeof a === "string") {
      drop(f, a);
      continue;
    }
    if (input.addedOnly && !added(a, f.side)) {
      drop(f, "unchanged");
      continue;
    }
    // spec.md section 1.7 steps 2 to 4: a finding is in the change by its anchor, else by its cause. docs/plans/review-v3.md WP-V6:
    // else a pre-existing finding at blocker or major stays, without its cause. A finding in the change loses its mark.
    let cause: AnchoredFinding["cause"] = f.cause;
    let pre = false;
    if (!changed(a, f.side)) {
      const c = f.cause ? anchor(f.cause) : null;
      if (f.cause && c !== null && typeof c !== "string" && changed(c, f.cause.side)) cause = { ...f.cause, anchor: c };
      else if (marked === true && (f.severity === "blocker" || f.severity === "major")) {
        pre = true;
        cause = null;
      } else {
        drop(f, "unchanged");
        continue;
      }
    }
    const rule = f.module === "rules" && f.rule.trim() ? holds(f.rule, sidePath(a, f.side)) : "held";
    if (rule === "missing") {
      drop(f, "rule");
      continue;
    }
    // A rule from another scope does not apply here. The finding stays as a core finding, and the verify phase judges it.
    const kept = rule === "scope" ? { ...f, module: "core", rule: "" } : f;
    out.kept.push(
      out.findings.push({
        ...kept,
        cause,
        anchor: a,
        ...(movedFrom && { movedFrom }),
        ...(pre && { preexisting: true }),
      }) - 1,
    );
  }
  return out;
}

// spec.md section 1.7, dedupe: two findings with the same path, the same side, and overlapping anchor ranges share a group. Groups join
// by transitivity. The groups count from 1 in the order of their first finding. A finding without a partner gets null.
export function overlapGroups(list: readonly { side: Side; anchor: Pick<Anchor, "path" | "line" | "lineEnd"> }[]): (number | null)[] {
  const root = list.map((_, i) => i);
  const find = (i: number): number => {
    while (root[i] !== i) i = root[i] as number;
    return i;
  };
  list.forEach((a, i) => {
    for (let j = 0; j < i; j++) {
      const b = list[j] as (typeof list)[number];
      if (a.side === b.side && a.anchor.path === b.anchor.path && a.anchor.line <= b.anchor.lineEnd && b.anchor.line <= a.anchor.lineEnd)
        root[find(i)] = find(j);
    }
  });
  const size = new Map<number, number>();
  for (let i = 0; i < list.length; i++) size.set(find(i), (size.get(find(i)) ?? 0) + 1);
  const number = new Map<number, number>();
  return list.map((_, i) => {
    const r = find(i);
    if ((size.get(r) ?? 0) < 2) return null;
    if (!number.has(r)) number.set(r, number.size + 1);
    return number.get(r) as number;
  });
}

// ---------- Earlier findings of a re-review (plan r2 S-RR) ----------

// id: the source item ID. finding: the stored finding at the item's current path and lines. moved: the line is no line of the finder.
// user: the user chose it. unplaced: an earlier re-review could not place the line of the user, and the user did not check it since.
export type EarlierItem = { id: number; finding: StoredFinding; moved?: "user" | "unplaced" };
// finding: the stored finding with the verdict path and line. anchor: null when its code is not at the head.
export type EarlierCase = { id: number; verdict: Verdict; reason: string; finding: StoredFinding };
// at: the lines of the item that the check read. unplaced: the anchor of a line of the user is only a line number, so the user must check
// it. The value is EarlierItem.moved.
export type CheckedEarlier = EarlierCase & {
  anchor: Anchor | null;
  at: Pick<StoredFinding, "line" | "lineEnd">;
  unplaced?: EarlierItem["moved"];
};

export const NO_VERDICT = "The run gave no verdict.";
export const CODE_GONE = "The code of the finding is gone.";

// One case per item. An unknown or a second verdict goes to skipped. An item without a verdict stays open and goes to skipped.
export function earlierCases(earlier: readonly EarlierVerdict[], items: readonly EarlierItem[]) {
  const ids = new Set(items.map((i) => i.id));
  const got = new Map<number, EarlierVerdict>();
  const skipped: string[] = [];
  for (const v of earlier) {
    if (!ids.has(v.id)) skipped.push(`Verdict for finding ${v.id} dropped: the ID is not an earlier finding.`);
    else if (got.has(v.id)) skipped.push(`Verdict for finding ${v.id} dropped: a second verdict for the finding.`);
    else got.set(v.id, v);
  }
  const cases = items.map(({ id, finding: f }): EarlierCase => {
    const v = got.get(id);
    if (!v) {
      skipped.push(`Finding ${id} has no verdict. It stays open.`);
      return { id, verdict: "open", reason: NO_VERDICT, finding: f };
    }
    const line = v.line ?? f.line;
    const lineEnd = f.lineEnd === null ? null : line + (f.lineEnd - f.line);
    return { id, verdict: v.status, reason: v.reason, finding: { ...f, path: v.path ?? f.path, line, lineEnd } };
  });
  return { cases, skipped };
}

// Anchors each earlier finding against MB..head. An open finding without an anchor becomes outdated.
// A fixed or outdated finding keeps its anchor when its code is still there.
export function validateEarlier(
  input: Pick<ValidateInput, "diff" | "newFiles" | "oldFiles"> & { earlier: readonly EarlierVerdict[]; items: readonly EarlierItem[] },
): { checked: CheckedEarlier[]; skipped: string[] } {
  const { anchor, lineAnchor } = anchorer(input);
  const byId = new Map(input.items.map((i) => [i.id, i]));
  const { cases, skipped } = earlierCases(input.earlier, input.items);
  const checked = cases.map((e): CheckedEarlier => {
    const { moved: by, finding: was } = byId.get(e.id) as EarlierItem;
    const c = { ...e, at: { line: was.line, lineEnd: was.lineEnd } };
    const placed = by ? lineAnchor({ ...c.finding, lineEnd: null }) : null;
    if (placed) {
      const { anchor: a, sure } = placed;
      const finding = { ...c.finding, lineEnd: null, anchorText: lineOf(a.excerpt, c.finding.side, a.line) ?? "" };
      return { ...c, finding, anchor: a, ...((!sure || by === "unplaced") && { unplaced: by }) };
    }
    const a = by ? "file" : anchor(c.finding);
    const at = typeof a === "string" ? null : a;
    return c.verdict === "open" && at === null ? { ...c, verdict: "outdated", reason: CODE_GONE, anchor: null } : { ...c, anchor: at };
  });
  return { checked, skipped };
}

// ---------- Re-check of posted findings (docs/plans/review-v2/recheck-findings.md section 6.7) ----------

// runHead: the head of the run that found the finding. The post anchors at that head.
export type RecheckItem = { id: number; runHead: string };
// reply: the trimmed reply of an invalid verdict, else empty.
export type CheckedRecheck = { id: number; verdict: RecheckVerdict; reason: string; reply: string };

export const NO_RECHECK = "The re-check gave no verdict.";
export const NO_NEWER_COMMIT = "No commit came after the post.";

// One case per item. Each change of an entry writes one line to notChecked. These lines never make the run incomplete.
// Only Claude gives outdated: a quote that does not match the file is no proof that the code is gone.
// head: the PR head of the run.
export function validateRechecked(input: { rechecked: readonly RecheckEntry[]; items: readonly RecheckItem[]; head: string }): {
  checked: CheckedRecheck[];
  notChecked: string[];
} {
  const ids = new Set(input.items.map((i) => i.id));
  const got = new Map<number, RecheckEntry>();
  const notChecked: string[] = [];
  for (const e of input.rechecked) {
    if (!ids.has(e.id)) notChecked.push(`Re-check entry for finding ${e.id} dropped: the ID is not a posted finding.`);
    else if (got.has(e.id)) notChecked.push(`Re-check entry for finding ${e.id} dropped: a second entry for the finding.`);
    else got.set(e.id, e);
  }
  const checked = input.items.map(({ id, runHead }): CheckedRecheck => {
    const e = got.get(id);
    const reply = e?.verdict === "invalid" ? e.reply.trim() : "";
    const open = (why: string, reason: string) => {
      notChecked.push(why);
      return { verdict: "open" as RecheckVerdict, reason, reply: "" };
    };
    const v = !e
      ? open(`Posted finding ${id} has no re-check entry. It stays open.`, NO_RECHECK)
      : e.verdict === "fixed" && runHead === input.head
        ? open(`Posted finding ${id}: fixed changed to open. ${NO_NEWER_COMMIT}`, NO_NEWER_COMMIT)
        : e.verdict === "invalid" && (!reply || reply.length > MAX_NOTE)
          ? open(
              `Posted finding ${id}: invalid changed to open. ${reply ? `The reply is longer than ${MAX_NOTE} characters.` : "The reply is empty."}`,
              e.reason,
            )
          : { verdict: e.verdict, reason: e.reason, reply };
    return { id, ...v };
  });
  return { checked, notChecked };
}

// ---------- Reply drafts (plan replies.md WP17) ----------

export type ValidatedReply = { payload: ReplyPayload; status: "new" | "discarded" };
// added: the lines that the app added to coverage.skipped. Only they make the run incomplete.
export type ValidatedReplies = { summary: string; coverage: Coverage; replies: ValidatedReply[]; added: string[] };

// Plan replies.md R11: only requested threads pass. Every drop and every unanswered thread goes to coverage.skipped.
// live: the threads of the PR with a live message. A cite outside it drops (docs/plans/review-v2/spec.md section 2.9).
export function validateReplies(
  result: ReplyResult,
  requested: readonly ReplyThread[],
  live: ReadonlySet<number> = new Set(),
): ValidatedReplies {
  const replyTo = new Map(requested.map((r) => [r.thread, r.replyTo]));
  const mine = new Set(requested.filter((r) => r.mine).map((r) => r.thread));
  const answered = new Set<number>();
  const skipped: string[] = [];
  const replies: ValidatedReply[] = [];
  for (const r of result.replies) {
    const to = replyTo.get(r.thread);
    const body = r.action === "none" ? "" : r.body.trim();
    const why =
      to === undefined
        ? "the thread was not requested"
        : answered.has(r.thread)
          ? "a second reply for the thread"
          : r.action === "reply" && !body
            ? "the body is empty"
            : body.length > MAX_NOTE
              ? `the body is longer than ${MAX_NOTE} characters`
              : null;
    if (to !== undefined) answered.add(r.thread);
    if (to === undefined || why !== null) {
      skipped.push(`Reply for thread ${r.thread} dropped: ${why}.`);
      continue;
    }
    // A resolve proposal needs the settled judgement, so the chip and the tick never contradict each other.
    const resolve = r.resolve && r.judgement === "settled";
    if (r.resolve && !resolve)
      skipped.push(`Resolve proposal for thread ${r.thread} dropped: the judgement is ${r.judgement ?? "none"}, not settled.`);
    // Only a thread that the user started gets the tick by default. A resolve proposal without a reply stays a draft.
    const resolveEvidence = resolve ? r.resolveEvidence.trim() : "";
    const none = r.action === "none" && !resolve;
    const cited = checkCites(r.cites, r.thread, live);
    skipped.push(...cited.skipped);
    replies.push({
      payload: {
        ...r,
        cites: cited.cites,
        body,
        replyTo: to,
        resolve,
        resolveEvidence,
        resolveTick: resolve && mine.has(r.thread),
        origin: "reply",
        ...(none && { discardedBy: "ai" as const }),
      },
      status: none ? "discarded" : "new",
    });
  }
  for (const r of requested) if (!answered.has(r.thread)) skipped.push(`Thread ${r.thread} has no reply.`);
  return {
    summary: result.summary,
    coverage: { ...result.coverage, skipped: [...result.coverage.skipped, ...skipped] },
    replies,
    added: skipped,
  };
}

// ---------- Answered questions of a review run (docs/plans/thread-outcome.md section 9) ----------

// A thread with the questions that the user posted from earlier runs. questions: their count. The question numbers count from 1.
// messages: the messages of other people in questions.md, for the quote check.
export type AskedThread = ReplyThread & { questions: number; messages: ThreadMessage[] };

// One unaccepted reply draft per thread. Only a thread whose questions are all settled proposes resolve. A question without an entry
// stays open. The tick of the resolve proposal needs a quote that the app found (quote.ts). Every drop goes to skipped. kept: validate().kept, for the finding of an issue.
export function validateAnswered(
  answered: readonly AnsweredQuestion[],
  asked: readonly AskedThread[],
  kept: readonly (number | null)[],
): { replies: ValidatedReply[]; skipped: string[] } {
  const threads = new Map(asked.map((t) => [t.thread, t]));
  const got = new Map<number, Map<number, AnsweredQuestion>>();
  const skipped: string[] = [];
  for (const a of answered) {
    const t = threads.get(a.thread);
    const q = a.question ?? (t?.questions === 1 ? 1 : null);
    const list = got.get(a.thread) ?? new Map<number, AnsweredQuestion>();
    const why = !t
      ? "the thread holds no question of the user"
      : q === null
        ? "the thread holds several questions, and the entry names none"
        : q > t.questions
          ? `the thread has no question ${q}`
          : list.has(q)
            ? `a second entry for question ${q}`
            : a.outcome !== "issue"
              ? null
              : a.finding === null
                ? "an issue needs its finding"
                : a.finding >= kept.length
                  ? `the result has no finding ${a.finding}`
                  : kept[a.finding] === null
                    ? `the validator dropped finding ${a.finding}`
                    : null;
    if (why !== null || q === null) {
      skipped.push(`Answer for thread ${a.thread}${a.question === null ? "" : `, question ${a.question}`} dropped: ${why}.`);
      continue;
    }
    got.set(a.thread, list.set(q, a));
  }
  const replies: ValidatedReply[] = [];
  for (const t of asked) {
    const list = [...(got.get(t.thread) ?? new Map<number, AnsweredQuestion>()).entries()].sort(([a], [b]) => a - b).map(([, a]) => a);
    if (!list.length) continue;
    const settled = list.length === t.questions && list.every((a) => a.outcome === "settled");
    const body = [...new Set(list.map((a) => a.reply.trim()).filter(Boolean))].join("\n\n");
    const why =
      body.length > MAX_NOTE
        ? `the body is longer than ${MAX_NOTE} characters`
        : !body && !settled
          ? "the body is empty, and a question stays open"
          : null;
    if (why) {
      skipped.push(`Reply for thread ${t.thread} dropped: ${why}.`);
      continue;
    }
    const evidence = list
      .map((a) => collapse(a.evidence))
      .filter(Boolean)
      .join(" ");
    const quote = checkQuotes(
      list.map((a) => a.evidence),
      t.messages,
    );
    replies.push({
      payload: {
        thread: t.thread,
        action: body ? "reply" : "none",
        body,
        reason: evidence,
        evidenceStatus: "unverified",
        quote,
        judgement: settled ? "settled" : list.some((a) => a.outcome === "followup") ? "followup" : "unsettled",
        replyTo: t.replyTo,
        resolve: settled,
        resolveEvidence: settled ? evidence : "",
        resolveTick: settled && !!t.mine && quote.found,
        origin: "review",
      },
      status: "new",
    });
  }
  return { replies, skipped };
}
