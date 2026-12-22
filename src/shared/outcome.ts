// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/thread-outcome.md sections 3 and 4: the outcome line of a thread, its markers, and the conflict note when the reply
// draft and the fix result disagree. The UI and the PR context file (docs/plans/review-v2/spec.md section 2.8) use the same words.
// Pure functions only, so the server and bun test run them directly.
import type { CommitDto, FixCommitDto, FixDto, FixEditDto, ReviewItemDto, RunDto } from "./dto";
import { codeGone, type FixWhy, type JudgeWord, type ReplyPayload } from "./review";
import { staleReasons } from "./stale";
import type { Turn } from "./turn";

// ---------- Helpers (also re-exported by the web modules) ----------

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const shortHash = (h: string) => h.slice(0, 7);

// One line of plain text, cut at n characters.
export function snippet(text: string | null, n: number): string {
  const t = (text ?? "").replace(/`/g, "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// Inline HTML tags that comments use. A wider match would eat generics such as Vec<String>.
const HTML_TAG =
  /<\/?(?:a|b|i|u|s|em|strong|code|pre|kbd|sub|sup|del|ins|mark|small|span|div|p|br|hr|img|h[1-6]|ul|ol|li|details|summary|table|thead|tbody|tr|th|td|blockquote)(?:\s[^<>]*)?\/?>/gi;
const PUNCT = /[\p{P}\p{S}]/u;
const SPACE = (c: string | undefined) => c === undefined || /\s/.test(c);
const WORD = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

// CommonMark 6.2 flanking rules, simplified: a delimiter run must have the exact mark length, and "_" never opens or closes inside a word.
function unwrap(s: string, mark: string): string {
  const m = mark.replace(/[*~]/g, "\\$&");
  return s.replace(new RegExp(`${m}(?=\\S)(.+?)(?<=\\S)${m}`, "g"), (all, inner: string, at: number) => {
    const before = s[at - 1];
    const after = s[at + all.length];
    const opens = !PUNCT.test(inner[0] ?? "") || SPACE(before) || PUNCT.test(before ?? "");
    const closes = !PUNCT.test(inner.at(-1) ?? "") || SPACE(after) || PUNCT.test(after ?? "");
    const intraword = mark[0] === "_" && (WORD(before) || WORD(after));
    const run = [before, inner[0], inner.at(-1), after].includes(mark[0]);
    return opens && closes && !intraword && !run ? inner : all;
  });
}

function inlinePlain(s: string): string {
  // Escaped marks move to the private use area until the end, so no rule below sees them.
  let t = s
    .replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => String.fromCharCode(0xe000 + c.charCodeAt(0)))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/!?\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/<((?:https?|mailto):[^<>\s]+)>/g, "$1")
    .replace(/<!--.*?-->/g, "")
    .replace(HTML_TAG, " ");
  for (const mark of ["***", "___", "**", "__", "~~", "*", "_"]) t = unwrap(t, mark);
  return t.replace(/[\u{e000}-\u{e07f}]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));
}

// The plain text of a Markdown comment, as one line. Code text stays as written.
export function mdPlain(text: string | null): string {
  const out: string[] = [];
  let fence = "";
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fence) {
      if (open && open[0] === fence[0] && open.length >= fence.length && !raw.trim().slice(open.length)) fence = "";
      else out.push(raw);
      continue;
    }
    if (open) {
      fence = open;
      continue;
    }
    if (/^ {0,3}([-*_])( *\1){2,} *$/.test(raw) || /^ {0,3}=+ *$/.test(raw)) continue;
    const quoted = raw.replace(/^ {0,3}(> ?)+/, "");
    const heading = /^ {0,3}#{1,6}(?:\s+|$)/.exec(quoted);
    const line = (heading ? quoted.slice(heading[0].length).replace(/(?:^|\s+)#+\s*$/, "") : quoted).replace(
      /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/,
      "",
    );
    // Odd parts are code spans. They keep their text as written.
    out.push(
      line
        .split(/(`+)(.+?)\1/)
        .map((part, i) => (i % 3 === 0 ? inlinePlain(part) : i % 3 === 2 ? part : ""))
        .join(""),
    );
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

// One line of the plain text of a Markdown comment, cut at n characters.
export const mdSnippet = (text: string | null, n: number) => snippet(mdPlain(text), n);

// An open draft that you edited or accepted. A reply run revises it and never replaces it (docs/plans/thread-outcome.md).
export const touchedDraft = (it: ReviewItemDto) => it.status === "accepted" || (it.status === "new" && it.edited);

// A point that a fix run can take: a thread, or a review finding that is not posted.
export type FixTarget = { kind: "thread" | "finding"; id: number };
// FixDto notes and edits name exactly one of thread and finding.
export const names = (x: { thread?: number; finding?: number }, t: FixTarget) =>
  t.kind === "thread" ? x.thread === t.id : x.finding === t.id;

export type FixNote = FixDto["threads"][number];

// The fix run that this page started, with its threads and findings. tell: a follow-up ("Tell Claude"). The earlier result stays on the
// card while it runs and after a failure (docs/plans/judge-feedback.md section 4.7).
export type Asked = { run: number; threads: number[]; findings: number[]; tell?: true };

// running: a fix run that this page started for the target runs now. failed: that run failed or was cancelled.
// none: that run ended without a note or an edit for the target. done: the newest run with a note or an edit for the target.
// commit: the newest commit of that run that holds an edit of the target and is not undone. earlier: the live commits of older runs that
// the result builds on, oldest first. newest: no newer run replaces the proposals of this one.
export type FixState =
  | { kind: "running" }
  | { kind: "failed"; run: RunDto }
  | { kind: "none"; run: RunDto }
  | {
      kind: "done";
      fix: FixDto;
      newest: boolean;
      note: FixNote | null;
      edits: FixEditDto[];
      commit: FixCommitDto | null;
      earlier: FixCommitDto[];
    };

// The edits of a run that read an unpushed fix commit fit only on top of that commit. After its Undo, the result of the run leaves.
const hasBase = (list: FixDto[], f: FixDto) =>
  f.base === undefined || list.some((x) => x.commits.some((c) => c.id === f.base && c.state !== "undone"));
// A run gives a result for a point with an edit, or with a note that is not kept. A kept note leaves the earlier result in place.
const touches = (f: FixDto, t: FixTarget) => f.threads.some((n) => !n.kept && names(n, t)) || f.edits.some((e) => names(e, t));

// The targets of a follow-up run.
export const tells = (tell: RunDto["tell"] | null | undefined, t: FixTarget) =>
  !!tell && (t.kind === "thread" ? tell.threads : tell.findings).includes(t.id);

// null: the edits of the run for the target are gone, because a follow-up replaced them or their base is undone. newest: a plain newer run
// makes older proposals wait for a tick. A follow-up does so only for its own points.
export function standing(list: FixDto[], f: FixDto, target: FixTarget): { newest: boolean } | null {
  if (!hasBase(list, f)) return null;
  const i = list.indexOf(f);
  const newer = (i < 0 ? [] : list.slice(0, i)).filter((x) => hasBase(list, x));
  if (newer.some((x) => x.run.tell && touches(x, target))) return null;
  return { newest: newer.every((x) => x.run.tell) };
}

// fixes: GET /api/prs/:id/fixes, newest first.
export function fixState(fixes: FixDto[] | undefined, target: FixTarget, asked: Asked | null): FixState | null {
  const list = fixes ?? [];
  if (asked && !asked.tell && (target.kind === "thread" ? asked.threads : asked.findings).includes(target.id)) {
    const own = list.find((f) => f.run.id === asked.run);
    if (!own || own.run.status === "running") return { kind: "running" };
    if (own.run.status === "failed" || own.run.status === "cancelled") return { kind: "failed", run: own.run };
    if (!touches(own, target)) return { kind: "none", run: own.run };
  }
  const fix = list.find((f) => hasBase(list, f) && touches(f, target));
  if (!fix) return null;
  const edits = fix.edits.filter((e) => names(e, target));
  const liveCommits = (f: FixDto) => {
    const ids = new Set(f.edits.filter((e) => names(e, target)).map((e) => e.id));
    return f.commits.filter((c) => c.state !== "undone" && c.edits.some((id) => ids.has(id)));
  };
  // A plain run that read the head of the pull request starts a new result.
  const onTop = !!fix.run.tell || fix.base !== undefined;
  const older = onTop ? list.slice(list.indexOf(fix) + 1) : [];
  return {
    kind: "done",
    fix,
    newest: standing(list, fix, target)?.newest ?? false,
    note: fix.threads.find((n) => names(n, target)) ?? null,
    edits,
    commit: liveCommits(fix)[0] ?? null,
    earlier: older.flatMap(liveCommits).sort((a, b) => a.id - b.id),
  };
}

// docs/plans/thread-outcome.md: the label of a fix card for each why of a note without a fix.
export const WHY: Record<FixWhy, string> = {
  already: "Already done",
  invalid: "Not valid",
  scope: "Out of scope",
  unclear: "Unclear",
  decision: "Needs your decision",
  risk: "Risky",
  dropped: "Edits could not be applied",
};

// The "Fixed in" reply posts only when the PR commits hold its commit (outbox.ts fixCheck). Returns the short hash to wait for.
// A commit on another PR (fix.pr) gives null: the page has only the commits of its own PR, and the server still blocks the post.
export function fixWaiting(p: ReplyPayload, commits: CommitDto[] | undefined, fixes: FixDto[] | undefined): string | null {
  const fix = p.fix;
  if (!fix || fix.pr !== undefined || commits?.some((c) => c.hash === fix.commit)) return null;
  const row = fixes?.flatMap((f) => f.commits).find((c) => c.id === fix.id);
  return row?.short ?? shortHash(fix.commit);
}

// ---------- The outcome of a thread ----------

export type OutcomeKind =
  | "open"
  | "answered"
  | "to-fix"
  | "proposed"
  | "fixed"
  | "partly"
  | "already"
  | "wont"
  | "decide"
  | "followup"
  | "settled"
  | "resolve-proposed"
  | "waiting"
  | "resolved";

// stale, resolved-since, code: the out-of-date, resolved-since, and code-changed rules of shared/stale.ts. push: the "Fixed in" commit
// is not on the PR yet. revision: a revision of your draft waits for Use revision or Keep mine. followup: a fix commit exists, and free
// edits on top of it wait for Apply. reworking: a follow-up run has the row now; only the rows of Judge comments get it.
export type Marker = "stale" | "resolved-since" | "code" | "push" | "revision" | "followup" | "reworking";

export const MARKER: Record<Marker, string> = {
  stale: "Out of date",
  "resolved-since": "Resolved since the draft",
  code: "Code changed",
  push: "Waiting for push",
  revision: "Revision waiting",
  followup: "Follow-up proposed",
  reworking: "Reworking…",
};

// label: the outcome in words. commit: the short hash after the label, or null. detail: the text after "label: ", or null.
// needsReply: Draft replies would write a new draft for the thread, and no current draft answers its newest message.
export type Outcome = {
  kind: OutcomeKind;
  label: string;
  commit: string | null;
  detail: string | null;
  markers: Marker[];
  needsReply: boolean;
};

type Base = Pick<Outcome, "kind" | "label"> & Partial<Pick<Outcome, "commit" | "detail">>;

// no: the reply judges the comment not valid, while edits of the thread are ticked for Apply. edits: those edit IDs.
// yes: the untouched reply asks for a fix, while the newest fix note gives none. run: the fix run of that note. text: the reply has a body.
// session: the reply comes from your session.
export type Conflict =
  | { kind: "no"; reply: ReviewItemDto; edits: number[]; session: boolean }
  | { kind: "yes"; reply: ReviewItemDto; why: "already" | "invalid" | "scope"; run: number; text: boolean; session: boolean };

// thread: newest is the ID of the newest live message, null when every message is deleted. orphanedAt: CommentDto.orphanedAt of the
// root. draft: the current reply draft of the thread (replyMap). fixes: GET /api/prs/:id/fixes. commits: the PR commits.
// ticks: the choice of the user per free edit (FixUi.ticks). author: the user's own pull request. prHead: PrDetail.sourceHead.
export type OutcomeInput = {
  thread: { id: number; turn: Turn; newest: number | null; orphanedAt?: number | null };
  draft: ReviewItemDto | undefined;
  fixes: FixDto[] | undefined;
  commits: CommitDto[] | undefined;
  ticks: ReadonlyMap<number, boolean>;
  author: boolean;
  prHead?: string | null;
};

const replyOf = (it: ReviewItemDto) => it.payload as ReplyPayload;
const isOpen = (it: ReviewItemDto) => it.status === "new" || it.status === "accepted";
// recheck-findings.md section 7: the card with Resolve thread and Keep open waits for you.
export const undecidedGone = (it: ReviewItemDto) => it.kind === "reply" && it.status === "new" && codeGone(replyOf(it), it.edited);
// replyCard: a draft has a body, or it proposes or ticks a resolve. Else it says that no reply is needed.
const posts = (it: ReviewItemDto) => {
  const p = replyOf(it);
  return it.body.trim() !== "" || !!p.resolve || !!p.resolveTick;
};
// A draft that waits for a decision, for "Check N drafts" and key 2 (docs/plans/ui-polish-design.md section 3). A "No reply needed" card
// has no Accept and no Discard, so it does not wait.
export const undecided = (it: ReviewItemDto) => it.status === "new" && (it.kind !== "reply" || posts(it));

// P8: a session accept asks for a fix, also without a reply. On the own PR, a valid or partly valid judgement asks for one too.
export function asksFix(it: ReviewItemDto, author: boolean): boolean {
  const j = replyOf(it).judgement;
  return it.payload.session?.verdict === "accept" || (author && (j === "valid" || j === "partly"));
}

const WHY_OUTCOME: Record<FixWhy, Base> = {
  already: { kind: "already", label: "Already done" },
  invalid: { kind: "wont", label: "Won't fix", detail: WHY.invalid },
  scope: { kind: "wont", label: "Won't fix", detail: WHY.scope },
  unclear: { kind: "followup", label: "Follow-up asked" },
  decision: { kind: "decide", label: "Needs your decision" },
  risk: { kind: "decide", label: "Needs your decision", detail: WHY.risk },
  dropped: { kind: "decide", label: "Needs your decision", detail: WHY.dropped },
};

const SETTLED: Base = { kind: "settled", label: "Settled" };
const FOLLOWUP: Base = { kind: "followup", label: "Follow-up asked" };

// The outcome that a reply draft states. nofix: the why of the fix note that made it.
function fromDraft(it: ReviewItemDto, nofix: FixWhy | null, author: boolean): Base {
  const p = replyOf(it);
  if (undecidedGone(it)) return { kind: "resolve-proposed", label: "Resolve proposed" };
  if (p.origin === "nofix" && nofix) return WHY_OUTCOME[nofix];
  if (asksFix(it, author)) return { kind: "to-fix", label: "To fix" };
  if (p.judgement === "settled") return SETTLED;
  if (p.judgement === "unsettled" || p.judgement === "followup") return FOLLOWUP;
  if (it.body.trim()) return { kind: "answered", label: "Reply drafted" };
  return p.resolve || p.resolveTick ? SETTLED : { kind: "settled", label: "No reply needed" };
}

// fix-routes.ts: the body of a "Won't fix" draft is "Won't fix: <reason>".
const wontReason = (body: string) => body.replace(/^Won't fix:\s*/, "").trim() || null;

type Done = Extract<FixState, { kind: "done" }>;

// The edits of the target that no commit holds, and the ones of them that Apply takes. A declined note frees none (freeEdits).
function freeOf(done: Done | null, ticks: ReadonlyMap<number, boolean>): { free: FixEditDto[]; ticked: FixEditDto[] } {
  if (!done || done.note?.declined) return { free: [], ticked: [] };
  const held = new Set(done.fix.commits.filter((c) => c.state !== "undone").flatMap((c) => c.edits));
  const free = done.edits.filter((e) => !held.has(e.id));
  return { free, ticked: free.filter((e) => ticks.get(e.id) ?? done.newest) };
}

// The live commits that hold the fix of the target, as in the draft of fix-routes.ts: "X", or "X and Y" with a commit on top. free: how many
// edits of the result no commit holds. all: the commits hold the whole fix. A commit of an earlier run holds it already, so free edits on
// top are followup. A plain run that read the commit and gives no fix has its own say. A follow-up without edits never changes "Fixed in".
export function fixedIn(done: Done, free: number): { commit: string; all: boolean; followup: boolean } | null {
  const own = done.commit?.state === "committed" ? done.commit : null;
  const earlier = done.earlier.filter((c) => c.state === "committed");
  const onTop = earlier.length > 0 && (!!own || free > 0 || !!done.fix.run.tell);
  if (!own && !onTop) return null;
  const hash = (c: FixCommitDto) => c.short ?? shortHash(c.commit ?? "");
  const commit = [...(onTop ? [earlier.map(hash).join(", ")] : []), ...(own ? [hash(own)] : [])].join(" and ");
  return { commit, all: onTop || free === 0, followup: onTop && free > 0 };
}

const doneOf = (fixes: FixDto[] | undefined, target: FixTarget) => {
  const s = fixState(fixes, target, null);
  return s?.kind === "done" ? s : null;
};

// Section 4 decides between the writers of the draft. The line then follows this order, first match wins:
// resolved without an open draft, your decline, a fix commit, your own draft, the newest fix result, an AI draft, the turn.
export function threadOutcome(i: OutcomeInput): { outcome: Outcome; conflict: Conflict | null } {
  const { thread: t, draft: cur } = i;
  const p = cur ? replyOf(cur) : null;
  // A resolve of the thread settles an undecided proposal.
  const live = cur && isOpen(cur) && posts(cur) && !(t.turn === "resolved" && undecidedGone(cur)) ? cur : null;
  // validate.ts stores a reply-run draft with action none as discarded. A session accept without a reply stays new. Both show.
  const none = cur && !posts(cur) ? cur : null;
  const shown = live ?? none;
  const done = doneOf(i.fixes, { kind: "thread", id: t.id });
  const note = done?.note ?? null;
  const { free, ticked } = freeOf(done, i.ticks);
  const committed = done && fixedIn(done, free.length);
  const reasons =
    cur && p
      ? staleReasons(
          { body: cur.body, payload: p, drafted: cur.drafted },
          { newest: t.newest, resolved: t.turn === "resolved", orphanedAt: t.orphanedAt ?? null },
          i.prHead ?? null,
        )
      : [];
  const stale = reasons.includes("out-of-date");
  // The why of the note that made the current nofix draft.
  const nofix = done && cur && cur.run === done.fix.run.id ? (note?.why ?? null) : null;

  const pick = (): Base => {
    if (t.turn === "resolved" && !live) return { kind: "resolved", label: "Resolved" };
    if (note?.declined) return { kind: "wont", label: "Won't fix", detail: snippet(note.declined.reason, 120) || null };
    if (live && p?.declined) return { kind: "wont", label: "Won't fix", detail: wontReason(snippet(live.body, 120)) };
    // BRIEF "Fixed in" text: the commits of the run that are not undone hold every edit of the thread, or only a part.
    if (committed)
      return {
        kind: committed.all ? "fixed" : "partly",
        label: committed.all ? "Fixed in" : "Partly fixed in",
        commit: committed.commit,
      };
    if (live && p?.fix) return { kind: "fixed", label: "Fixed in", commit: shortHash(p.fix.commit) };
    if (live && (live.status === "accepted" || live.edited || p?.origin === "user")) return fromDraft(live, nofix, i.author);
    if (done) {
      // An untick of every free edit is your choice, so an open draft then states the outcome.
      const unticked = free.length > 0 && free.every((e) => i.ticks.get(e.id) === false);
      if ((free.length > 0 && !(unticked && shown)) || done.commit?.state === "staged") return { kind: "proposed", label: "Fix proposed" };
      if (note?.why) return WHY_OUTCOME[note.why];
      if (note && !note.fixed) return { kind: "decide", label: "No fix proposed" };
    }
    if (shown) return fromDraft(shown, nofix, i.author);
    return t.turn === "wait" ? { kind: "waiting", label: "Waiting on them" } : { kind: "open", label: "Open" };
  };
  const base = pick();

  const markers: Marker[] = [];
  if (shown && stale) markers.push("stale");
  if (live && reasons.includes("resolved-since")) markers.push("resolved-since");
  if (shown && reasons.includes("code-changed")) markers.push("code");
  if (live && p?.fix && fixWaiting(p, i.commits, i.fixes)) markers.push("push");
  if (live?.revised) markers.push("revision");
  if (committed?.followup && base.commit === committed.commit) markers.push("followup");

  // drafts.ts writer priority: Draft replies replaces only an open, untouched draft of a reply, review, session, or resolve writer, and
  // a draft that a reply run discarded as "No reply needed" or that you kept open. It revises an open draft that you edited or accepted, unless a waiting
  // revision answers the newest message already.
  const replaceable =
    !!cur &&
    ((cur.status === "new" && !cur.edited && !p?.fix && !p?.declined && p?.origin !== "nofix" && p?.origin !== "user") ||
      (cur.status === "discarded" && (p?.discardedBy === "ai" || (p?.discardedBy === "user" && codeGone(p, cur.edited)))));
  const revisable = !!cur && touchedDraft(cur) && !(cur.revised && replyOf(cur.revised).replyTo === t.newest);
  const needsReply = t.turn === "your" && t.newest !== null && ((!cur && base.kind === "open") || (stale && (replaceable || revisable)));

  const outcome: Outcome = { commit: null, detail: null, ...base, markers, needsReply };
  return { outcome, conflict: conflictOf() };

  // Each action of the note changes an open draft, so a discarded one gives no note.
  function conflictOf(): Conflict | null {
    if (!shown || !isOpen(shown) || !p || p.fix || p.declined || p.origin === "nofix") return null;
    const session = !!shown.payload.session;
    if (p.judgement === "invalid" && ticked.length) return { kind: "no", reply: shown, edits: ticked.map((e) => e.id), session };
    const why = note?.declined || committed ? null : note?.why;
    if (
      done &&
      shown.status === "new" &&
      !shown.edited &&
      asksFix(shown, i.author) &&
      (why === "already" || why === "invalid" || why === "scope")
    )
      return { kind: "yes", reply: shown, why, run: done.fix.run.id, text: shown.body.trim() !== "", session };
    return null;
  }
}

// session-consult.md part C: a session reject discards a finding. Ticked edits for it contradict the reject. Returns their IDs.
export function findingConflict(it: ReviewItemDto, fixes: FixDto[] | undefined, ticks: ReadonlyMap<number, boolean>): number[] | null {
  if (it.kind !== "finding" || it.status !== "discarded" || it.payload.session?.verdict !== "reject") return null;
  const { ticked } = freeOf(doneOf(fixes, { kind: "finding", id: it.id }), ticks);
  return ticked.length ? ticked.map((e) => e.id) : null;
}

export const outcomeText = (o: Pick<Outcome, "label" | "commit" | "detail">) =>
  `${o.label}${o.commit ? ` ${o.commit}` : ""}${o.detail ? `: ${o.detail}` : ""}`;

// docs/plans/review-v2/spec.md section 2.8: the State line of a thread in context/pr-context.md. The marker words follow after "; ".
export const stateText = (o: Pick<Outcome, "label" | "commit" | "detail" | "markers">) =>
  [outcomeText(o), ...o.markers.map((m) => MARKER[m])].join("; ");

// The words of a conflict note. keep: the reply or reject side, fix: the fix side. does: what the button does, after its label.
export type ConflictText = { title: string; text: string; keep: { label: string; does: string }; fix: { label: string; does: string } };

const are = (n: number) => (n === 1 ? "is" : "are");
const untick = (n: number) => `unticks ${n === 1 ? "the edit" : `the ${n} edits`}, so Apply leaves ${n === 1 ? "it" : "them"} out`;

export function conflictText(c: Conflict): ConflictText {
  const who = c.session ? "Your session" : "The reply draft";
  const title = "The reply and the fix disagree";
  if (c.kind === "no")
    return {
      title,
      text: `${who} says the comment is not valid, but ${plural(c.edits.length, "edit")} ${are(c.edits.length)} ticked for Apply.`,
      keep: { label: "Keep the reply", does: untick(c.edits.length) },
      fix: { label: "Keep the fix", does: "discards the reply draft" },
    };
  return {
    title,
    text: `${who} says the comment is valid, but the fix run says: ${WHY[c.why]}.`,
    keep: c.text
      ? { label: "Keep the reply", does: "accepts the reply draft" }
      : { label: "Fix anyway", does: "runs the fix again and asks for edits despite the note" },
    fix: { label: "Keep the fix", does: "discards the reply draft and brings back the answer of the fix run" },
  };
}

export function findingConflictText(edits: number[]): ConflictText {
  return {
    title: "The reject and the fix disagree",
    text: `Your session rejected this finding, but ${plural(edits.length, "edit")} for it ${are(edits.length)} ticked for Apply.`,
    keep: { label: "Keep the reject", does: untick(edits.length) },
    fix: { label: "Keep the fix", does: "restores the finding" },
  };
}

// ---------- Judge comments (docs/plans/judge-comments.md sections 3 and 5) ----------

// One verdict list for the app run, the fix notes, and the session (criterion 2).
export const VERDICTS = ["valid", "partly", "invalid", "already", "scope", "question", "decision"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const VERDICT: Record<Verdict, string> = {
  valid: "Valid",
  partly: "Partly valid",
  invalid: WHY.invalid,
  already: WHY.already,
  scope: WHY.scope,
  question: "Question",
  decision: WHY.decision,
};

// The verdict of a reply draft. null: the draft judges no comment, such as a follow-up on your own thread.
export function replyVerdict(p: Pick<ReplyPayload, "judgement" | "verdict">): Verdict | null {
  if (p.verdict) return p.verdict;
  const j = p.judgement;
  return j === "valid" || j === "partly" || j === "invalid" || j === "question" ? j : null;
}

// The draft holds a verdict that the user took from a talk, or a verdict that waits for him (docs/plans/review-v2/verdict-talk.md section 3).
// The reply of a talk about a posted finding has no such verdict.
export const fromTalk = (p: Pick<ReplyPayload, "origin" | "judgement" | "verdict">) => p.origin === "discuss" && replyVerdict(p) !== null;

// The verdict of a fix note. A note with a fix keeps the verdict of the reply. unclear, risk, and dropped have no verdict word.
export function noteVerdict(n: Pick<FixNote, "fixed" | "why">): Verdict | null {
  if (n.fixed) return null;
  const w = n.why;
  return w === "already" || w === "invalid" || w === "scope" || w === "decision" ? w : null;
}

// The verdict of a session entry (src/shared/consult.ts consultVerdicts). word: PlanRow word, which consult.ts sessionWord checked.
export const sessionVerdict = (v: "accept" | "reject" | "question", word?: JudgeWord | null): Verdict =>
  word ?? (v === "accept" ? "valid" : v === "reject" ? "invalid" : v);

// found: "Quote found at path:line". missing: "Proof not found". null: no proof field, such as with the switch judge-proof off.
export type ProofState = "found" | "missing" | null;
export function proofState(p: { proof?: { found: boolean } | null }): ProofState {
  return p.proof === undefined ? null : p.proof?.found ? "found" : "missing";
}

// Section 3, default choice. A comment cannot set a default: a push-back needs the app-checked proof (section 6). null: no choice.
export type Choice = "fix" | "pushback" | "reply";
export function defaultChoice(v: Verdict | null, proof: ProofState): Choice | null {
  if (v === null || v === "decision" || proof === "missing") return null;
  if (v === "question") return "reply";
  if (v === "valid" || v === "partly") return "fix";
  return proof === "found" ? "pushback" : null;
}

// Section 5, item table. The state is derived from the thread outcome; nothing new is stored. unclear, risk, and dropped: the state of
// a no-fix note without a verdict word. wont: "Won't fix" from the user.
export const ROW_STATES = [
  "not-judged",
  "judging",
  ...VERDICTS,
  "unclear",
  "risk",
  "dropped",
  "proposed",
  "wont",
  "fixed",
  "ready",
  "waiting",
  "resolved",
] as const;
export type RowState = (typeof ROW_STATES)[number];
// draft: the row has a reply draft. markers: stale (Out of date), code (Code changed), resolved-since, push (Waiting for push),
// followup (Follow-up proposed), reworking (Reworking…). commits: the live fix commits of a fixed row; absent means one.
export type Row = { state: RowState; draft: boolean; markers: Marker[]; commits?: number };
// take: a run takes the row. verdict: the judge step gives a verdict. unjudged: no verdict after the second pass, a cut, or Cancel.
// edits: the fix step gives edits. note: the fix step gives a no-fix note. post: the post confirm, with the resolve tick or not.
// tell: a follow-up run takes the row (docs/plans/judge-feedback.md section 4.7). It ends with edits, note, or kept. kept: the earlier fix
// stays, or the run gave no answer (cut, failure, Cancel, restart).
// orphaned: the head moved and the anchor is orphaned. resolved: another person resolves the thread.
export type RowEvent =
  | { kind: "take" }
  | { kind: "verdict"; verdict: Verdict }
  | { kind: "unjudged" }
  | { kind: "edits" }
  | { kind: "note"; why: FixWhy }
  | { kind: "pushback" }
  | { kind: "fix" }
  | { kind: "apply" }
  | { kind: "undo" }
  | { kind: "accept" }
  | { kind: "post"; resolve: boolean }
  | { kind: "message" }
  | { kind: "orphaned" }
  | { kind: "resolved" }
  | { kind: "again" }
  | { kind: "tell" }
  | { kind: "kept" };

// JUDGED: the judged states before the post. A posted reply (waiting) still gets Code changed, as the table names no post there.
const JUDGED: readonly RowState[] = [...VERDICTS, "unclear", "risk", "dropped", "proposed", "wont", "fixed", "ready"];
const ANCHORED: readonly RowState[] = [...JUDGED, "waiting"];
const TELLABLE: readonly RowState[] = ["proposed", "fixed", "invalid", "already", "scope", "decision", "unclear", "risk", "dropped"];
const mark = (r: Row, m: Marker): Row => (r.markers.includes(m) ? r : { ...r, markers: [...r.markers, m] });

// The next row, or null when the event does not apply in that state.
export function rowNext(r: Row, e: RowEvent): Row | null {
  const to = (state: RowState, patch: Partial<Row> = {}): Row => ({ ...r, state, ...patch });
  const s = r.state;
  const without = (...ms: Marker[]) => r.markers.filter((m) => !ms.includes(m));
  const reworking = r.markers.includes("reworking");
  const followup = r.markers.includes("followup");
  switch (e.kind) {
    case "take":
      return s === "not-judged" ? to("judging") : null;
    case "verdict":
      return s === "judging" ? to(e.verdict, { draft: true }) : null;
    case "unjudged":
      return s === "judging" ? to("not-judged") : null;
    case "edits":
      if (reworking)
        return s === "fixed"
          ? mark({ ...r, markers: without("reworking") }, "followup")
          : to("proposed", { markers: without("reworking") });
      return s === "valid" || s === "partly" || s === "judging" ? to("proposed") : null;
    case "note":
      if (reworking)
        return s === "fixed" ? { ...r, markers: without("reworking") } : to(e.why, { draft: true, markers: without("reworking") });
      return s === "valid" || s === "partly" || s === "judging" ? to(e.why, { draft: true }) : null;
    case "pushback":
      return s === "valid" || s === "partly" || s === "proposed" ? to("wont", { draft: true }) : null;
    case "fix":
      return s === "invalid" || s === "already" || s === "scope" || s === "decision" ? to("judging") : null;
    case "apply":
      if (reworking || (s !== "proposed" && !(s === "fixed" && followup))) return null;
      return to("fixed", { markers: [...without("push", "followup"), "push"], ...(s === "fixed" && { commits: (r.commits ?? 1) + 1 }) });
    case "undo":
      if (s !== "fixed") return null;
      if ((r.commits ?? 1) > 1) return mark({ ...r, commits: (r.commits ?? 1) - 1, markers: without("push", "followup") }, "followup");
      return to("proposed", { commits: undefined, markers: without("push", "followup") });
    case "accept":
      return r.draft && s !== "ready" ? to("ready") : null;
    case "post":
      return s === "ready" ? to(e.resolve ? "resolved" : "waiting", { draft: false }) : null;
    case "message":
      return JUDGED.includes(s) ? mark(r, "stale") : null;
    case "orphaned":
      return ANCHORED.includes(s) ? mark(r, "code") : null;
    case "resolved":
      return s === "resolved" ? null : r.draft ? mark(to("resolved"), "resolved-since") : to("resolved");
    case "again":
      return s === "not-judged" || r.markers.includes("stale") || r.markers.includes("code")
        ? to("judging", { markers: without("stale", "code") })
        : null;
    case "tell":
      return TELLABLE.includes(s) && !reworking && !r.markers.includes("stale") ? mark(r, "reworking") : null;
    case "kept":
      return reworking ? { ...r, markers: without("reworking") } : null;
  }
}
