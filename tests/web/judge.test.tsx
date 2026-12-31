// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/judge-comments.md WP-CE3: the pure rules and the static markup of the Judge comments sheet. The rows of the Verdicts
// screen with their verdict, proof, and default choice (criterion 4), the batch buttons with "Fix anyway" in one run and the reason of a
// push-back on a valid comment (criterion 7), an out-of-date row (criterion 10), the "Judge with" options (criterion 11), the header
// entry (criterion 13), the chain state, and the picked items that a session run left out.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  CommentDto,
  DiscussTurnDto,
  FixCommitDto,
  FixDto,
  FixEditDto,
  JudgeChainDto,
  ReviewItemDto,
  RunDto,
} from "../../src/shared/dto";
import type { FixNote, ReplyPayload } from "../../src/shared/review";
import type { RunEvent } from "../../src/shared/run-log";
import {
  chainSteps,
  chainText,
  chainView,
  type FlowState,
  judgeBatch,
  judgeEntry,
  judgeReason,
  judgeRows,
  judgeWith,
  needsReason,
  nowText,
  OVER_LIMIT,
  overLimit,
  sessionGroups,
  takesEdits,
  takesTalk,
  tellAll,
  verdictChoice,
  verdictsText,
} from "../../src/web/fix/judge";
import { conversation, fixState, selection } from "../../src/web/fix/model";
import { livePicks, loadPicks, loadTicks, type Pick, savePicks, saveTicks, type Tick, withTicks } from "../../src/web/fix/picks";
import { buildThreads } from "../../src/web/pr/threads";
import { runningText } from "../../src/web/review/model";

// src/web/api.ts reads the session token from the page when it loads. The components import it, so they load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { JudgeSheet, JudgeWithField } = await import("../../src/web/fix/FixPicker");
const { FixCard } = await import("../../src/web/fix/FixCard");
const { JudgeButton, VerdictRow } = await import("../../src/web/fix/Verdicts");
const { talkKey } = await import("../../src/web/review/Discuss");
if (stub) delete g.document;

console.log(`judge.test.tsx imported from ${Bun.resolveSync("../../src/web/fix/judge", import.meta.dir)}`);

const ME = "jdoe";
const comment = (id: number, o: Partial<CommentDto> = {}): CommentDto => ({
  id,
  version: 0,
  parentId: null,
  rootId: id,
  authorSlug: "asmith",
  authorName: "Alex Smith",
  authorLogin: "asmith",
  text: `Point ${id}.`,
  anchor: null,
  threadResolved: false,
  createdAt: id,
  updatedAt: id,
  unread: false,
  deleted: false,
  ...o,
});
const build = (cs: CommentDto[]) => buildThreads(cs, new Set(), ME, { role: "AUTHOR", authorSlug: ME, authorName: "Jordan Doe" });
// A current draft that answers the newest message of its thread (replyTo: the root), so it is not out of date.
const reply = (thread: number, p: Partial<ReplyPayload> = {}, o: Partial<ReviewItemDto> = {}): ReviewItemDto => ({
  id: thread + 1000,
  run: 1,
  kind: "reply",
  body: `Reply ${thread}.`,
  payload: {
    thread,
    action: "reply",
    body: `Reply ${thread}.`,
    reason: `Reason ${thread}.`,
    evidenceStatus: "code",
    replyTo: thread,
    ...p,
  },
  anchor: null,
  status: "new",
  revision: 1,
  edited: false,
  ...o,
});
const found = (line: number) => ({ path: "src/cache/flush.ts", line, quote: "lock.release();", found: true });
const missing = { path: "src/cache/flush.ts", line: 9, quote: "nothing like this", found: false };
const run = (id: number, o: Partial<RunDto> = {}): RunDto => ({
  id,
  pr: 7,
  kind: "reply",
  profile: "general",
  profileName: "General",
  explain: false,
  note: "",
  status: "completed",
  errorKind: null,
  errorText: null,
  sourceHead: "a".repeat(40),
  targetHead: "b".repeat(40),
  mergeBase: "c".repeat(40),
  via: "pull-request-ref",
  sessionId: null,
  cliVersion: "2.1.295",
  model: "m",
  effort: null,
  effortDefault: null,
  effortNow: false,
  usage: null,
  summary: null,
  startedAt: 1_000,
  finishedAt: 2_000,
  stale: null,
  hasRaw: true,
  since: null,
  question: null,
  findings: 0,
  ...o,
});
const edit = (id: number, thread: number): FixEditDto => ({ id, thread, path: `src/${id}.ts`, added: 1, removed: 1, rows: [] });
const note = (thread: number, o: Partial<FixNote> = {}): FixNote => ({
  thread,
  fixed: true,
  reason: `Fixed ${thread}.`,
  why: null,
  reply: "",
  ...o,
});
const fixRun = (id: number, o: Partial<FixDto> = {}): FixDto => ({
  run: run(id, { kind: "fix" }),
  threads: [],
  edits: [],
  commits: [],
  ...o,
});

// Reviewer threads 10 to 16, my own thread 20, and a resolved thread 30.
const threads = build([
  comment(10),
  comment(11),
  comment(12),
  comment(13),
  comment(14),
  comment(15),
  comment(16),
  comment(20, { authorSlug: ME, authorName: "Jordan Doe", authorLogin: ME }),
  comment(30, { threadResolved: true }),
]);
const replies = [
  reply(10, { judgement: "valid", proof: found(5) }),
  reply(11, { judgement: "invalid", proof: found(5) }),
  reply(12, { judgement: "invalid", verdict: "already", proof: missing }),
  reply(13, { judgement: null, verdict: "decision", proof: null }),
  reply(14, { judgement: "question" }),
  // Out of date: a newer message came after the draft.
  reply(15, { judgement: "valid", replyTo: 1 }),
  reply(20, { judgement: "settled" }),
];
const rowsOf = (o: { fixes?: FixDto[]; chain?: Parameters<typeof judgeRows>[0]["chain"] } = {}) =>
  judgeRows({ threads, replies, fixes: o.fixes, chain: o.chain ?? null });

describe("the Verdicts rows", () => {
  test("one row per reviewer comment with a verdict; your own and resolved threads are absent; 16 has none yet", () => {
    const { rows, need } = rowsOf();
    expect(rows.map((r) => r.thread).sort()).toEqual([10, 11, 12, 13, 14, 15]);
    // N: no verdict yet (16), or an out-of-date one (15).
    expect(need.sort()).toEqual([15, 16]);
  });

  test("criterion 4: a missing quote shows Proof not found and has no default choice; a found quote preselects Push back", () => {
    const by = new Map(rowsOf().rows.map((r) => [r.thread, r]));
    expect(by.get(12)).toMatchObject({ verdict: "already", proof: "missing", at: null, choice: null });
    expect(by.get(11)).toMatchObject({ verdict: "invalid", proof: "found", at: "src/cache/flush.ts:5", choice: "pushback" });
    expect(by.get(10)).toMatchObject({ verdict: "valid", choice: "fix", reason: "Reason 10." });
    // Needs your decision preselects nothing. A question preselects Reply only. Without a proof field (switch off) nothing is pushed back.
    expect(by.get(13)).toMatchObject({ verdict: "decision", choice: null });
    expect(by.get(14)).toMatchObject({ verdict: "question", proof: null, choice: "reply" });
    const html = renderToStaticMarkup(
      <ul>
        <VerdictRow r={by.get(12) as never} choice={null} open={false} onChoice={() => {}} onOpen={() => {}} />
      </ul>,
    );
    expect(html).toContain("Proof not found");
    expect(html).toContain("Already done");
    expect(html).not.toContain('aria-pressed="true"');
    const pushed = renderToStaticMarkup(
      <ul>
        <VerdictRow r={by.get(11) as never} choice="pushback" open={false} onChoice={() => {}} onOpen={() => {}} />
      </ul>,
    );
    expect(pushed.replace(/<[^>]+>/g, "")).toContain("Quote found at src/cache/flush.ts:5");
    expect(pushed).toMatch(/aria-pressed="true"[^>]*>Push back</);
  });

  test("a fix note with edits keeps the reply verdict; a no-fix note gives its own verdict and proof", () => {
    const fixes = [
      fixRun(50, {
        threads: [note(10), note(16, { fixed: false, why: "scope", proof: found(3) })],
        edits: [edit(1, 10)],
      }),
    ];
    const nofix = reply(16, { judgement: "invalid", origin: "nofix" }, { run: 50 });
    const { rows, need } = judgeRows({ threads, replies: [...replies, nofix], fixes, chain: null });
    const by = new Map(rows.map((r) => [r.thread, r]));
    expect(by.get(10)).toMatchObject({ verdict: "valid", edits: 1, fix: 50, outcome: "Fix proposed", choice: "fix" });
    expect(by.get(16)).toMatchObject({ verdict: "scope", proof: "found", at: "src/cache/flush.ts:3", choice: "pushback" });
    expect(need).toEqual([15]);
  });

  test("a no-fix note without a verdict word keeps its row in its own state, with no choice and no batch button", () => {
    const fixes = [fixRun(51, { threads: [note(16, { fixed: false, why: "dropped" })] })];
    const { rows, need } = judgeRows({ threads, replies, fixes, chain: null });
    const r = rows.find((x) => x.thread === 16);
    expect(r).toMatchObject({ verdict: null, choice: null, item: { state: "dropped" } });
    expect(need).not.toContain(16);
    const b = judgeBatch(rows, new Map([[16, "fix" as const]]));
    expect([...b.propose, ...b.apply]).not.toContain(16);
  });

  test("Code changed: the row can be judged again, but it does not count in N", () => {
    const moved = build([comment(10, { orphanedAt: 500 })]);
    const draft = reply(10, { judgement: "valid" }, { drafted: { kind: "reply", startedAt: 100, finishedAt: 200, head: "a".repeat(40) } });
    const { rows, need, again } = judgeRows({ threads: moved, replies: [draft], fixes: undefined, chain: null, prHead: "d".repeat(40) });
    expect(rows[0]).toMatchObject({ code: true, stale: false, item: { markers: ["code"] } });
    expect(need).toEqual([]);
    expect(again).toEqual([10]);
  });
});

describe("the batch buttons", () => {
  test("criterion 7: Fix on two refused rows starts one run with Fix anyway; a valid Fix row joins it", () => {
    const { rows } = rowsOf();
    const picks = new Map([
      [11, "fix" as const],
      [13, "fix" as const],
    ]);
    const b = judgeBatch(rows, picks);
    expect(b.propose.sort()).toEqual([10, 11, 13]);
    expect(b.anyway).toBe(true);
    // Without a refused row, the run is a plain fix run.
    expect(judgeBatch(rows, new Map()).anyway).toBe(false);
  });

  test("criterion 7: Push back on a valid comment needs the reason first; its Won't fix draft then joins Accept", () => {
    const { rows } = rowsOf();
    const valid = rows.find((r) => r.thread === 10);
    expect(valid && needsReason(valid, "pushback")).toBe(true);
    expect(judgeBatch(rows, new Map([[10, "pushback" as const]])).accept.map((d) => d.id)).not.toContain(1010);
    // fix-routes.ts decline: the "Won't fix" draft replaces the draft with the verdict, and it has no verdict of its own.
    const declined = reply(
      10,
      { judgement: null, origin: "nofix", reason: "You declined the fix.", declined: { run: 50 } },
      { run: 50, body: "Won't fix: on purpose." },
    );
    const fixes = [fixRun(50, { threads: [note(10, { declined: { reason: "On purpose.", draft: 1010 } })], edits: [edit(1, 10)] })];
    const after = judgeRows({ threads, replies: [declined, ...replies.slice(1)], fixes, chain: null }).rows;
    const wont = after.find((r) => r.thread === 10);
    expect(wont).toMatchObject({ choice: "pushback", done: true, item: { state: "wont" } });
    expect(judgeBatch(after, new Map()).accept.map((d) => d.id)).toContain(1010);
    // Won't fix has only Accept (section 5), so the row locks its choice. It stays on the screen after Accept and after the post.
    const locked = renderToStaticMarkup(
      <ul>
        <VerdictRow r={wont as never} choice="pushback" open={false} onChoice={() => {}} onOpen={() => {}} />
      </ul>,
    );
    expect(locked).toMatch(/aria-pressed="true"[^>]*>Push back</);
    expect(locked.match(/<button[^>]*aria-pressed[^>]*>/g)?.every((b) => b.includes("disabled"))).toBe(true);
    for (const status of ["accepted", "posted"] as const) {
      const later = judgeRows({ threads, replies: [{ ...declined, status }, ...replies.slice(1)], fixes, chain: null }).rows;
      expect(later.find((r) => r.thread === 10)).toMatchObject({ choice: "pushback", declined: true });
    }
  });

  test("Accept takes the open drafts of Push back and Reply only; Apply takes the Fix rows with edits", () => {
    const fixes = [fixRun(50, { threads: [note(10)], edits: [edit(1, 10)] })];
    const b = judgeBatch(rowsOf({ fixes }).rows, new Map());
    expect(b.apply).toEqual([10]);
    expect(b.propose).toEqual([]);
    expect(b.accept.map((d) => d.id).sort()).toEqual([1011, 1014]);
  });

  test("criterion 10: an out-of-date row joins no batch button and counts in N", () => {
    const { rows, need } = rowsOf();
    const stale = rows.find((r) => r.thread === 15);
    expect(stale).toMatchObject({ stale: true, verdict: "valid" });
    expect(need).toContain(15);
    const b = judgeBatch(rows, new Map([[15, "fix" as const]]));
    expect([...b.propose, ...b.apply, ...b.accept.map((d) => (d.payload as ReplyPayload).thread)]).not.toContain(15);
  });

  test("an accepted draft is in Ready to post already, so Accept leaves it out", () => {
    const accepted = reply(14, { judgement: "question" }, { status: "accepted" });
    const rows = judgeRows({ threads, replies: [...replies.filter((r) => r.id !== 1014), accepted], fixes: undefined, chain: null }).rows;
    expect(judgeBatch(rows, new Map()).accept.map((d) => d.id)).toEqual([1011]);
  });

  // docs/plans/ux-audit-2026-12-22.md finding 18. fix-routes.ts: the "Fixed in" draft takes the place of the draft with the verdict.
  describe("a fix commit", () => {
    const commit = (edits: number[]) =>
      ({ id: 5, state: "committed", mode: "clone", commit: "c".repeat(40), short: "ccccccc", edits }) as unknown as FixCommitDto;
    const fixedIn = (thread: number, o: Partial<ReviewItemDto> = {}) =>
      reply(
        thread,
        { judgement: null, origin: "fix", fix: { id: 5, commit: "c".repeat(40) } },
        { run: 50, body: "Fixed in ccccccc.", ...o },
      );
    const at = (o: { edits?: FixEditDto[]; done?: number[]; drafts?: ReviewItemDto[] } = {}) =>
      judgeRows({
        threads,
        replies: [fixedIn(10), fixedIn(12), fixedIn(15), ...replies.filter((r) => [1011, 1013].includes(r.id)), ...(o.drafts ?? [])].filter(
          (r, i, all) => all.findLastIndex((x) => x.id === r.id) === i,
        ),
        fixes: [
          fixRun(50, {
            threads: [note(10), note(12), note(15)],
            edits: o.edits ?? [edit(1, 10), edit(2, 12), edit(3, 15)],
            commits: [commit(o.done ?? [1, 2, 3])],
          }),
        ],
        chain: null,
      }).rows;
    const accepts = (rows: ReturnType<typeof at>) =>
      judgeBatch(rows, new Map())
        .accept.map((d) => d.id)
        .sort();

    test("keeps its rows on the screen, and Accept takes the Fixed in replies with the others", () => {
      const rows = at();
      expect(rows.find((r) => r.thread === 10)).toMatchObject({ outcome: "Fixed in ccccccc", choice: "fix", item: { state: "fixed" } });
      expect(accepts(rows)).toEqual([1010, 1011, 1012, 1015]);
      expect(verdictsText(judgeBatch(rows, new Map()), rows, new Map())).toContain("4 replies to accept");
    });

    test("an accepted or posted Fixed in reply keeps its row and leaves the count", () => {
      const rows = at({ drafts: [fixedIn(10, { status: "accepted" }), fixedIn(12, { status: "posted" })] });
      expect(rows.map((r) => r.thread)).toEqual(expect.arrayContaining([10, 12]));
      expect(accepts(rows)).toEqual([1011, 1015]);
    });

    test("edits that no commit holds, a new message, and a draft of your own keep the row out", () => {
      expect(accepts(at({ edits: [edit(1, 10), edit(2, 12), edit(3, 15), edit(4, 10)] }))).toEqual([1011, 1012, 1015]);
      expect(accepts(at({ drafts: [reply(12, { fix: { id: 5, commit: "c".repeat(40) }, replyTo: 1 }, { run: 50 })] }))).toEqual([
        1010, 1011, 1015,
      ]);
      // The "Fixed in" text waits as a revision of the edited draft, so you choose the text first.
      expect(accepts(at({ drafts: [reply(15, { judgement: null }, { edited: true, revised: fixedIn(15) })] }))).toEqual([1010, 1011, 1012]);
    });
  });
});

// docs/plans/ux-audit-2026-12-22.md finding 1.
describe("the bottom bar takes the same edits as the panel", () => {
  const chain = { judge: { root: 1, step: "fix" as const } };
  const fix = fixRun(50, {
    run: run(50, { kind: "fix", ...chain }),
    threads: [note(10), note(12), note(20)],
    edits: [edit(1, 10), edit(2, 12), edit(3, 20)],
  });
  const at = (picks: ReadonlyMap<number, "fix" | "pushback" | "reply" | null>, fixes = [fix], drafts = replies) => {
    const { rows } = judgeRows({ threads, replies: drafts, fixes, chain: null });
    const out = new Set(rows.filter((r) => !takesEdits(r, picks)).map((r) => r.thread));
    return { bar: selection(fixes, fixes[0] as FixDto, new Map(), null, out).threads, panel: judgeBatch(rows, picks).apply.sort(), rows };
  };

  test("Push back, Reply only, and no choice leave the edits out; a comment without a row stays in", () => {
    // 12 has no default choice, because its proof is not found. 20 is my own thread, so it has no row.
    expect(at(new Map())).toMatchObject({ bar: [10, 20], panel: [10] });
    expect(verdictsText(judgeBatch(at(new Map()).rows, new Map()), at(new Map()).rows, new Map())).toContain("1 fix to apply");
    for (const c of ["pushback", "reply"] as const) expect(at(new Map([[10, c]]))).toMatchObject({ bar: [20], panel: [] });
    expect(at(new Map([[12, "fix"]]))).toMatchObject({ bar: [10, 12, 20], panel: [10, 12] });
  });

  test("an accepted reply and a partly applied fix stay in both; an out-of-date row is in neither", () => {
    const accepted = replies.map((r) => (r.id === 1010 ? { ...r, status: "accepted" as const } : r));
    expect(at(new Map(), [fix], accepted)).toMatchObject({ bar: [10, 20], panel: [10] });
    const stale = fixRun(51, { run: run(51, { kind: "fix", ...chain }), threads: [note(15)], edits: [edit(4, 15)] });
    expect(at(new Map([[15, "fix"]]), [stale])).toMatchObject({ bar: [], panel: [] });
  });

  test("a fix run that you started after the verdict starts its row on Fix; a later verdict wins again", () => {
    const own = fixRun(50, { threads: [note(14)], edits: [edit(1, 14)] });
    expect(at(new Map(), [own])).toMatchObject({ bar: [14], panel: [14] });
    const later = replies.map((r) => (r.id === 1014 ? { ...r, run: 60 } : r));
    expect(at(new Map(), [own], later)).toMatchObject({ bar: [], panel: [] });
  });
});

describe("the stored choices", () => {
  const store = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };
  const g = globalThis as { sessionStorage?: unknown };

  test("they come back per pull request; broken text and wrong shapes are ignored", () => {
    const was = g.sessionStorage;
    const s = store();
    Object.defineProperty(g, "sessionStorage", { value: s, configurable: true });
    try {
      const picks = new Map<number, Pick>([
        [10, { choice: "pushback", at: 10 }],
        [11, { choice: null, at: 11 }],
      ]);
      savePicks(7, picks);
      expect(loadPicks(7)).toEqual(picks);
      expect(loadPicks(8).size).toBe(0);
      s.setItem(
        "rl:judge-picks:7",
        '[[10,{"choice":"drop","at":1}],[11,{"choice":"fix"}],["x",{"choice":"fix","at":1}],[12,{"choice":"fix","at":12}],3]',
      );
      expect([...loadPicks(7).keys()]).toEqual([12]);
      for (const bad of ["{", "null", '{"a":1}']) {
        s.setItem("rl:judge-picks:7", bad);
        expect(loadPicks(7).size).toBe(0);
      }
      savePicks(7, new Map());
      expect(s.getItem("rl:judge-picks:7")).toBeNull();
    } finally {
      Object.defineProperty(g, "sessionStorage", { value: was, configurable: true });
    }
  });

  test("an unknown thread and a thread with a newer message of another person lose the choice; my own reply keeps it", () => {
    const now = build([
      comment(10),
      comment(100, { parentId: 10, rootId: 10, authorSlug: ME, authorName: "Jordan Doe", authorLogin: ME }),
      comment(11),
      comment(101, { parentId: 11, rootId: 11 }),
    ]);
    const picks = new Map<number, Pick>([
      [10, { choice: "reply", at: 10 }],
      [11, { choice: "pushback", at: 11 }],
      [99, { choice: "fix", at: 99 }],
    ]);
    expect([...livePicks(picks, now)]).toEqual([[10, "reply"]]);
  });

  test("the ticks of the first screen come back per pull request; broken entries are ignored", () => {
    const was = g.sessionStorage;
    const s = store();
    Object.defineProperty(g, "sessionStorage", { value: s, configurable: true });
    try {
      const ticks = new Map<string, Tick>([
        ["10", { on: false, seen: "10//" }],
        ["f3", { on: true, seen: "" }],
      ]);
      saveTicks(7, ticks);
      expect(loadTicks(7)).toEqual(ticks);
      expect(loadTicks(8).size).toBe(0);
      s.setItem("rl:judge-ticks:7", '[["10",{"on":1,"seen":"1"}],[11,{"on":true,"seen":"1"}],["12",{"on":true,"seen":"12"}],3]');
      expect([...loadTicks(7).keys()]).toEqual(["12"]);
    } finally {
      Object.defineProperty(g, "sessionStorage", { value: was, configurable: true });
    }
  });

  test("a tick of a gone or fixed row does not come back, and a new state of the row gives the default tick again", () => {
    const on = { on: true, seen: "5//" };
    const ticks = new Map<string, Tick>([
      ["1", { on: false, seen: "5//" }],
      ["2", on],
      ["3", on],
      ["4", on],
      ["5", { on: false, seen: "5//" }],
    ]);
    const rows = [
      { key: "1", fixed: false, seen: "5//" },
      { key: "2", fixed: false, seen: "5//" },
      { key: "3", fixed: true, seen: "5//" },
      { key: "5", fixed: false, seen: "6//" },
    ];
    expect([...withTicks(["1", "5"], ticks, rows)].sort()).toEqual(["2", "5"]);
  });
});

// docs/plans/judge-feedback.md FB3.
describe("Tell Claude", () => {
  const COMMIT = {
    id: 9,
    run: 50,
    mode: "clone" as const,
    edits: [1],
    branch: "b",
    before: "d".repeat(40),
    commit: "e".repeat(40),
    short: "eeeeeee",
    state: "committed" as const,
    fetch: null,
    createdAt: 1,
  };
  const TELL = { text: "The build fails now.", output: 12_288, threads: [10], findings: [], anyway: false };
  const told = (id: number, o: Partial<RunDto> = {}) => run(id, { kind: "fix", tell: TELL, ...o });
  const first = fixRun(50, { threads: [note(10)], edits: [edit(1, 10)], commits: [COMMIT] });
  const at = (fixes: FixDto[], rework: RunDto["tell"] | null = null) =>
    judgeRows({ threads, replies, fixes, chain: null, rework }).rows.find((r) => r.thread === 10);
  const html = (r: unknown, open = false) =>
    renderToStaticMarkup(
      <ul>
        <VerdictRow r={r as never} choice="fix" open={open} onChoice={() => {}} onOpen={() => {}} acts={{ tell: ACTS }} />
      </ul>,
    );
  const ACTS = {
    pr: 1,
    short: "Claude",
    drafts: new Map(),
    outputs: new Map(),
    send: async () => null,
    resend: () => {},
  };

  test("a fixed row with follow-up edits joins Apply", () => {
    const more = fixRun(51, { run: told(51), base: 9, threads: [note(10)], edits: [edit(2, 10)] });
    const r = at([more, first]);
    expect(r).toMatchObject({
      outcome: "Fixed in eeeeeee",
      done: true,
      edits: 1,
      fix: 51,
      item: { state: "fixed", markers: ["followup"] },
    });
    expect(judgeBatch([r as never], NONE)).toMatchObject({ apply: [10], propose: [], accept: [] });
    expect(judgeBatch([at([first]) as never], NONE).apply).toEqual([]);
    expect(html(r)).toContain("Fixed in eeeeeee. Follow-up proposed");
  });

  test("a running follow-up marks its rows Reworking, also after a reload: no button, no batch, and the same outcome", () => {
    const open = { ...first, commits: [] };
    const r = at([fixRun(51, { run: told(51, RUNNING) }), open], TELL);
    expect(r).toMatchObject({ outcome: "Fix proposed", item: { state: "proposed", markers: ["reworking"] } });
    expect(judgeBatch([r as never], NONE)).toMatchObject({ apply: [], propose: [], accept: [] });
    expect(html(r)).toContain("Fix proposed. Reworking…");
    expect(html(r)).not.toContain("Tell Claude…");
    expect(html(at([open]))).toContain("Tell Claude…");
  });

  test("new edits for a refused row start on Fix and join Apply; a row without a verdict word stays on the screen", () => {
    const tell = { ...TELL, threads: [11, 16] };
    const fixes = [
      fixRun(52, { run: told(52, { tell }), threads: [note(11), note(16)], edits: [edit(3, 11), edit(4, 16)] }),
      fixRun(51, { threads: [note(16, { fixed: false, why: "dropped" })] }),
    ];
    const { rows } = judgeRows({ threads, replies, fixes, chain: null });
    for (const t of [11, 16]) expect(rows.find((r) => r.thread === t)).toMatchObject({ choice: "fix", item: { state: "proposed" } });
    expect(judgeBatch(rows, NONE).apply.sort()).toEqual([11, 16]);
  });

  test("the box takes every row in Fix proposed or Fixed in X that no run reworks", () => {
    const two = fixRun(50, { threads: [note(10), note(14)], edits: [edit(1, 10), edit(2, 14)], commits: [COMMIT] });
    const rows = (rework: RunDto["tell"] | null) => judgeRows({ threads, replies, fixes: [two], chain: null, rework }).rows;
    expect(tellAll(rows(null)).sort()).toEqual([10, 14]);
    expect(tellAll(rows(TELL))).toEqual([14]);
  });

  test("the row shows the last turn, and all turns with the details open; a kept answer offers Change it anyway, a lost one Send again", () => {
    const kept = fixRun(51, {
      run: told(51),
      base: 9,
      threads: [note(10, { fixed: false, kept: true, answer: "src/a.ts:3 declares it." })],
    });
    const lost = fixRun(52, { run: told(52, { status: "cancelled", tell: { ...TELL, text: "Look again.", output: 0 } }) });
    const one = html(at([kept, first]));
    expect(one).toContain("The build fails now.");
    expect(one).toContain("pasted output 12 KB");
    expect(one).not.toContain("without the pasted output");
    expect(one).toContain("Claude kept its fix:");
    expect(one).toContain("src/a.ts:3 declares it.");
    expect(one).toContain("Change it anyway");
    const last = html(at([lost, kept, first]));
    expect(last).toContain("No answer: you cancelled it.");
    expect(last).toContain("Send again");
    expect(last).not.toContain("Change it anyway");
    expect(last).not.toContain("The build fails now.");
    expect(html(at([lost, kept, first]), true)).toContain("The build fails now.");
  });

  test("the fix card: both commits with one Undo, the kept answer, and no action while a run reworks it", () => {
    const more = fixRun(51, {
      run: told(51),
      base: 9,
      threads: [note(10, { answer: "Uses a map." })],
      edits: [edit(2, 10)],
      commits: [{ ...COMMIT, id: 10, run: 51, edits: [2], short: "fffffff", commit: "f".repeat(40) }],
    });
    const card = (fixes: FixDto[], reworking = false) => {
      const target = { kind: "thread" as const, id: 10 };
      return renderToStaticMarkup(
        <FixCard
          state={fixState(fixes, target, null) as never}
          target={target}
          ticks={new Map()}
          busy={false}
          draft={null}
          undecline={false}
          turns={conversation(fixes, target)}
          reworking={reworking}
          tellable
          ctx={{ meta: { runner: { short: "Claude" } }, tell: ACTS } as never}
        />,
      );
    };
    const both = card([more, first]);
    expect(both).toContain("Committed eeeeeee");
    expect(both).toContain("Committed fffffff");
    expect(both.split("Undo</button>")).toHaveLength(2);
    expect(both).toContain("Claude: 1 new edit. ");
    const free = card([{ ...more, commits: [] }, first]);
    expect(free).toContain("Follow-up proposed, 1 edit");
    expect(free).toContain("Tell Claude…");
    expect(free).not.toContain("Don&#x27;t fix…");
    const kept = fixRun(52, { run: told(52), base: 9, threads: [note(10, { fixed: false, kept: true, answer: "It builds." })] });
    expect(card([kept, first])).toContain("Change it anyway");
    const busy = card([{ ...first, commits: [] }], true);
    expect(busy).toContain("Reworking…");
    for (const no of ["Tell Claude…", "Don&#x27;t fix…"]) expect(busy).not.toContain(no);
  });

  test("the run record names a follow-up", () => {
    expect(runningText(told(51, RUNNING))).toBe("Reworking fixes…");
  });
});

// docs/plans/review-v2/verdict-talk.md sections 4.1 and 6, VT3.
describe("Ask Claude about a verdict", () => {
  const draft = replies[1] as ReviewItemDto;
  // The new verdict that waits on the draft of thread 11.
  const waiting = (p: Partial<ReplyPayload> = {}) =>
    reply(
      11,
      { judgement: "valid", proof: found(5), origin: "discuss", revises: draft.id, ...p },
      { id: 2011, run: 60, status: "discarded" },
    );
  const rowAt = (it: ReviewItemDto, fixes?: FixDto[]) =>
    judgeRows({ threads, replies: [it], fixes, chain: null }).rows.find((r) => r.thread === 11) as ReturnType<
      typeof rowsOf
    >["rows"][number];
  const turn = (o: Partial<DiscussTurnDto> = {}): DiscussTurnDto => ({
    run: 60,
    status: "completed",
    message: "Is the lock needed?",
    answer: "Yes.",
    verdict: "revised",
    reason: null,
    revision: null,
    at: 1_000,
    error: null,
    cites: [],
    notes: [],
    applied: { revision: 2011 },
    changed: false,
    ...o,
  });
  const html = (r: ReturnType<typeof rowAt>, turns: DiscussTurnDto[], open = false) => {
    const qc = new QueryClient();
    qc.setQueryData(talkKey(7, "t7-11"), turns);
    const nothing = () => {};
    const ctx = {
      ...{
        pr: 7,
        meta: { runner: { short: "Claude" }, profiles: [] },
        announce: nothing,
        onLog: nothing,
        onBrief: nothing,
        toDraft: nothing,
      },
      ...{ notes: { busy: new Set(), choose: nothing }, cite: { name: () => null, go: nothing } },
    };
    const talk = { ctx, open: new Set(open ? [11] : []), busy: new Set(), onToggle: nothing, onTake: nothing, onKeep: nothing };
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <ul>
          <VerdictRow r={r} choice={r.choice} open={false} onChoice={nothing} onOpen={nothing} acts={{ talk: talk as never }} />
        </ul>
      </QueryClientProvider>,
    );
  };

  test("a judged comment offers the talk; a fixed, posted, or judging one does not", () => {
    expect(takesTalk(rowAt(draft))).toBe(true);
    expect(html(rowAt(draft), [])).toContain("Ask Claude about this");
    expect(takesTalk(rowAt(reply(11, { judgement: "invalid" }, { status: "posted" })))).toBe(false);
    expect(takesTalk({ ...rowAt(draft), judging: true })).toBe(false);
    expect(takesTalk(rowAt(reply(11, { judgement: "valid", fix: { id: 1, commit: "e".repeat(40) } })))).toBe(false);
  });

  test("a closed talk still shows its running turn with the time, Log, and Cancel", () => {
    const page = html(rowAt(draft), [turn({ run: 59, message: "First one" }), turn({ status: "running", verdict: null, answer: null })]);
    for (const w of ["Claude is reading the code.", "Started ", "Log", "Cancel"]) expect(page).toContain(w);
    expect(page).not.toContain("First one");
    expect(page).not.toContain("<textarea");
  });

  test("a waiting verdict shows the old and the new one with its two buttons, and the row leaves the batch buttons", () => {
    const r = rowAt({ ...draft, revised: waiting() });
    const page = html(r, [turn()]);
    for (const w of ["Not valid", "Valid", "Use this verdict", "Keep mine"]) expect(page).toContain(w);
    expect(r).toMatchObject({ verdict: "invalid", choice: "pushback", proposal: { live: true } });
    expect(judgeBatch([r], new Map())).toMatchObject({ propose: [], apply: [], accept: [] });
    expect(judgeBatch([r], new Map([[11, "fix" as const]])).propose).toEqual([]);
    expect(verdictsText(judgeBatch([r], new Map()), [r], new Map())).toBe("Verdicts: 1 comment without a choice");
  });

  test("a new message ends the wait: the reason shows, and the buttons leave", () => {
    const r = rowAt({ ...draft, revised: waiting({ replyTo: 1 }) });
    expect(r.proposal?.live).toBe(false);
    const page = html(r, [turn()]);
    expect(page).toContain("The comment changed. Nothing was applied.");
    expect(page).not.toContain("Use this verdict");
  });

  test("the choice that a used verdict sets; a missing proof sets none", () => {
    const of = (p: Partial<ReplyPayload>) => verdictChoice(waiting(p).payload as ReplyPayload);
    expect(of({})).toBe("fix");
    expect(of({ judgement: "partly" })).toBe("fix");
    expect(of({ judgement: "invalid" })).toBe("pushback");
    expect(of({ judgement: null, verdict: "scope" })).toBe("pushback");
    expect(of({ judgement: "question", proof: undefined })).toBe("reply");
    expect(of({ judgement: null, verdict: "decision", proof: undefined })).toBe(null);
    expect(of({ proof: missing })).toBe(null);
  });

  test("a used verdict is newer than the fix note, so its row follows the verdict", () => {
    const used = (p: Partial<ReplyPayload>) => ({ ...waiting({ ...p, revises: undefined }), status: "new" as const });
    // A note without a verdict word gives way to Valid, so the row can get a fix.
    const unclear = fixRun(50, { threads: [note(11, { fixed: false, why: "unclear" })] });
    expect(rowAt(used({}), [unclear])).toMatchObject({ choice: "fix", item: { state: "valid" } });
    // Edits of a follow-up do not hold a Not valid verdict at Fix. The reply can be accepted without a decline reason.
    const edits = fixRun(50, {
      run: run(50, { kind: "fix", tell: { text: "x", output: 0, threads: [11], findings: [], anyway: false } }),
      threads: [note(11)],
      edits: [edit(1, 11)],
    });
    const r = rowAt(used({ judgement: "invalid" }), [edits]);
    expect(r).toMatchObject({ choice: "pushback", item: { state: "invalid" } });
    expect(judgeBatch([r], new Map()).accept.map((x) => x.id)).toEqual([2011]);
    // A later fix run wins again.
    expect(rowAt(used({}), [{ ...unclear, run: run(70, { kind: "fix" }) }]).item.state).toBe("unclear");
  });
});

describe("the chain", () => {
  const chain = (o: Partial<JudgeChainDto> = {}): JudgeChainDto => ({
    threads: [10, 16],
    fix: true,
    state: "done",
    runs: { second: 61, fix: null },
    notJudged: [{ thread: 16, reason: "the second run gave no verdict." }],
    stopped: null,
    ...o,
  });

  test("the started judge run shows as judging before GET runs lists it; its rows wait", () => {
    const v = chainView([], judgeRun(chain({ state: "judging", runs: { second: null, fix: null }, notJudged: [] }), RUNNING));
    expect(v).toMatchObject({ root: 60, run: 60, running: "judge", failed: null, stopped: null });
    expect(chainText(v)).toBe("Judging 2 comments…");
    const rows = rowsOf({ chain: v }).rows;
    expect(rows.find((r) => r.thread === 16)).toMatchObject({ judging: true, choice: null, notJudged: null });
  });

  // docs/plans/judge-panel.md WP3: a reload has no started run, so the running judge step comes from the run row alone.
  test("chainView(runs, null) gives the threads of a running judge step", () => {
    const v = chainView([judgeRun(chain({ state: "judging", threads: [10, 15, 16], notJudged: [] }), RUNNING)], null);
    expect(v?.chain?.threads).toEqual([10, 15, 16]);
    expect(v?.running).toBe("judge");
    // Judge again on an out-of-date comment hides its old verdict while the step runs, and N does not count it.
    const { rows, need } = rowsOf({ chain: v });
    expect(rows.filter((r) => r.judging).map((r) => r.thread)).toEqual(expect.arrayContaining([10, 15, 16]));
    expect(rows.find((r) => r.thread === 15)).toMatchObject({ verdict: null, reason: null, stale: false });
    expect(need).toEqual([]);
  });

  test("the state line names the salvage of a judge step that was cut", () => {
    const v = chainView([judgeRun(chain({ state: "salvage", notJudged: [] }), RUNNING)], null);
    expect(v?.running).toBe("judge");
    expect(chainText(v)).toBe("The judge step reached its limit. Collecting its verdicts from the run notes…");
  });

  test("second pass: only the comments without a verdict wait; the verdicts of step 1 show", () => {
    const v = chainView(
      [
        run(61, { status: "running", finishedAt: null, judge: { root: 60, step: "second" } }),
        judgeRun(chain({ state: "second", notJudged: [{ thread: 16, reason: "the first run gave no verdict." }] })),
      ],
      null,
    );
    expect(v).toMatchObject({ running: "second", run: 61 });
    expect(chainText(v)).toBe("Second pass for 1 comment without a verdict…");
    const { rows } = rowsOf({ chain: v });
    expect(rows.find((r) => r.thread === 16)).toMatchObject({ judging: true, notJudged: null });
    expect(rows.find((r) => r.thread === 10)).toMatchObject({ judging: false, verdict: "valid" });
  });

  test("criterion 5 in the UI: a thread without a verdict after the second pass reads Not judged with the reason", () => {
    const v = chainView([run(61, { judge: { root: 60, step: "second" } }), judgeRun(chain())], null);
    expect(v).toMatchObject({ root: 60, running: null });
    expect(chainText(v)).toBeNull();
    const { rows, need } = rowsOf({ chain: v });
    expect(rows.find((r) => r.thread === 16)).toMatchObject({ judging: false, notJudged: "the second run gave no verdict." });
    expect(need).toContain(16);
  });

  test("a running fix step and a stopped chain give their lines; a row without a verdict does not wait for the fix step", () => {
    const fixing = [
      run(62, { kind: "fix", status: "running", finishedAt: null, judge: { root: 60, step: "fix" } }),
      judgeRun(chain({ state: "fixing", runs: { second: 61, fix: 62 } })),
    ];
    const v = chainView(fixing, null);
    expect(v?.run).toBe(62);
    expect(chainText(v)).toBe("Proposing fixes for the valid comments…");
    expect(rowsOf({ chain: v }).rows.find((r) => r.thread === 16)).toMatchObject({
      judging: false,
      notJudged: "the second run gave no verdict.",
    });
    const stopped = [judgeRun(chain({ stopped: "The app stopped during the run." }))];
    expect(chainText(chainView(stopped, null))).toBe("Stopped. The app stopped during the run.");
  });

  test("a judge step that an app restart ended is failed and stopped: it reads Stopped, and its rows read Not judged", () => {
    const v = chainView(
      [
        judgeRun(chain({ runs: { second: null, fix: null }, notJudged: [], stopped: "The app stopped during the run." }), {
          status: "failed",
          errorKind: "restart",
          errorText: "The app stopped during the run.",
        }),
      ],
      null,
    );
    expect(v).toMatchObject({ failed: null, stopped: "The app stopped during the run." });
    expect(chainText(v)).toBe("Stopped. The app stopped during the run.");
    expect(rowsOf({ chain: v }).rows.find((r) => r.thread === 16)).toMatchObject({ notJudged: "the run did not finish." });
  });

  test("a cancelled step stops the chain and names the step", () => {
    const none = { second: null, fix: null };
    const judge = judgeRun(chain({ runs: none }), { status: "cancelled" });
    expect(chainText(chainView([judge], null))).toBe("Stopped. The judge step was cancelled.");
    const second = [run(61, { status: "cancelled", judge: { root: 60, step: "second" } }), judgeRun(chain())];
    expect(chainText(chainView(second, null))).toBe("Stopped. The second pass was cancelled.");
    const fix = [
      run(62, { kind: "fix", status: "cancelled", judge: { root: 60, step: "fix" } }),
      judgeRun(chain({ runs: { second: null, fix: 62 } })),
    ];
    expect(chainText(chainView(fix, null))).toBe("Stopped. The fix step was cancelled.");
  });

  test("a judge run that failed names the error; its rows read Not judged until you answer the thread", () => {
    const failed = judgeRun(
      chain({ runs: { second: null, fix: null }, notJudged: [{ thread: 16, reason: "the first run failed (process)." }] }),
      {
        status: "failed",
        errorText: "The CLI exited with code 1.",
      },
    );
    const v = chainView([failed], null);
    expect(v).toMatchObject({ stopped: null, failed: "The CLI exited with code 1." });
    expect(chainText(v)).toBe("The judge run did not finish: The CLI exited with code 1.");
    expect(rowsOf({ chain: v }).rows.find((r) => r.thread === 16)).toMatchObject({ notJudged: "the first run failed (process)." });
    const answered = build([
      comment(16),
      comment(17, { parentId: 16, rootId: 16, authorSlug: ME, authorName: "Jordan Doe", authorLogin: ME }),
    ]);
    expect(judgeRows({ threads: answered, replies: [], fixes: undefined, chain: v }).rows).toEqual([]);
  });

  test("a chain step reads Judging comments, Second pass, and Proposing fixes in the run record", () => {
    const text = (step: "judge" | "second" | "fix") =>
      runningText(run(60, { kind: step === "fix" ? "fix" : "reply", judge: { root: 60, step } }));
    expect(text("judge")).toBe("Judging comments…");
    expect(text("second")).toBe("Second pass…");
    expect(text("fix")).toBe("Proposing fixes…");
    expect(runningText(run(1))).toBe("Drafting replies…");
  });

  test("the steps of the strip: Second pass shows only when it runs or ran, Propose fixes only with the option", () => {
    const names = (v: ReturnType<typeof chainView>, flow: FlowState) =>
      chainSteps(v, flow)?.map((s) => `${s.label}${s.current ? "*" : ""}${s.done ? "+" : ""}`) ?? null;
    const at = (o: Partial<JudgeChainDto>) =>
      chainView([judgeRun(chain({ runs: { second: null, fix: null }, notJudged: [], ...o }))], null);
    expect(names(at({ state: "judging" }), "judging")).toEqual(["Judge*", "Propose fixes"]);
    expect(names(at({ state: "judging", fix: false }), "judging")).toEqual(["Judge*"]);
    expect(names(at({ state: "second", runs: { second: 61, fix: null } }), "second")).toEqual(["Judge+", "Second pass*", "Propose fixes"]);
    expect(names(at({ state: "fixing", runs: { second: 61, fix: 62 } }), "fixing")).toEqual(["Judge+", "Second pass+", "Propose fixes*"]);
    expect(names(at({ state: "fixing", runs: { second: null, fix: 62 } }), "fixing")).toEqual(["Judge+", "Propose fixes*"]);
    // A plain fix run after a chain without the fix option.
    expect(names(at({ fix: false }), "fixing")).toEqual(["Judge+", "Propose fixes*"]);
    expect(names(at({}), "ready")).toBeNull();
  });

  test("Now names the newest call that still runs, with the display name of its tool", () => {
    const call = (seq: number, tool: string, target: string, status: RunEvent["status"]) => ({ seq, tool, target, status }) as RunEvent;
    const tools = { Read: "Read file" };
    expect(
      nowText(
        [call(1, "Agent", "Check the lock", "running"), call(2, "Read", "src/a.ts", "running"), call(3, "Grep", "lock", "ok")],
        tools,
      ),
    ).toBe("Read file src/a.ts");
    expect(nowText([call(1, "Grep", "lock", "running")], tools)).toBe("Grep lock");
    expect(nowText([call(1, "Grep", "lock", "ok")], tools)).toBeNull();
  });

  test("the words of the bar part count each open batch action and each row without a choice", () => {
    const { rows } = rowsOf();
    // 10 is valid, 11 is refused with a found quote, 12 and 13 have no default choice, 14 is a question, 15 is out of date.
    expect(verdictsText(judgeBatch(rows, NONE), rows, NONE)).toBe(
      "Verdicts: 1 fix to propose, 2 replies to accept, 2 comments without a choice",
    );
  });
});

describe("the entry and screen 1", () => {
  test("the panel has aria-modal false and no overlay", () => {
    const html = renderToStaticMarkup(
      <JudgeSheet
        opened={1}
        instant={false}
        prKey="PROJ/repo #7"
        view="pick"
        body={<p>The rows.</p>}
        footer={null}
        note="The fix waits. Finding 3 is already in the fix that waits."
        onAct={() => {}}
        initialFocus={{ current: null }}
        onPrimary={() => {}}
        onClose={() => {}}
      />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="false"');
    expect(html).toContain('aria-labelledby="judge-panel-title"');
    expect(html).toContain('id="judge-panel-title"');
    expect(html).toContain("The rows.");
    expect(html).toContain("Finding 3 is already in the fix that waits.");
    expect(html).not.toContain("dialog-overlay");
    expect(html).not.toContain("backdrop");
  });

  test("criterion 13: a reviewer gets no button; a live task PR opens its Task view; your own PR opens the sheet", () => {
    expect(judgeEntry("REVIEWER", false)).toBe("none");
    expect(judgeEntry(null, false)).toBe("none");
    expect(judgeEntry("AUTHOR", true)).toBe("task");
    expect(judgeEntry("AUTHOR", false)).toBe("sheet");
    const html = renderToStaticMarkup(<JudgeButton count={2} onClick={() => {}} />);
    expect(html).toContain("Judge comments");
    expect(html).toContain('aria-label="Judge comments, 2 comments without a current verdict"');
    expect(html).toContain('aria-keyshortcuts="Shift+F"');
    expect(html).not.toContain(">Fix<");
    // The outline is the default. The main button of the pull request fills it (pr/lead.ts).
    expect(html).not.toContain("bg-primary");
    expect(renderToStaticMarkup(<JudgeButton count={2} variant="default" />)).toContain("bg-primary");
    // A zero has no badge. The accessible name keeps the count.
    const none = renderToStaticMarkup(<JudgeButton count={0} />);
    expect(none).toContain('aria-label="Judge comments, 0 comments without a current verdict"');
    expect(none.replace(/<[^>]+>/g, "")).toBe("Judge comments");
    // The PR of a live task: the button has another name when the click only opens the task.
    const sorts = renderToStaticMarkup(<JudgeButton task="sort" count={1} />);
    expect(sorts).toContain('aria-label="Judge comments, 1 comment waits for you"');
    const task = renderToStaticMarkup(<JudgeButton task="open" count={1} />);
    expect(task).toContain('aria-label="Comments in the task, 1 comment waits for you"');
    expect(task).not.toContain("Judge comments");
  });

  test("criterion 11: with the session opt-in off, Judge with offers only the app run", () => {
    const off = judgeWith("Review", false, { id: "s1", title: "Flush lock" });
    expect(off).toEqual([{ kind: "app", label: "PR Review Inbox run · Review" }]);
    const html = renderToStaticMarkup(<JudgeWithField options={off} value="app" onChange={() => {}} />);
    expect(html).toContain("PR Review Inbox run · Review");
    expect(html).not.toContain("Your session");
    const on = judgeWith("Review", true, { id: "s1", title: "Flush lock" });
    expect(on.map((o) => o.label)).toEqual(["PR Review Inbox run · Review", "Your session · Flush lock"]);
    expect(renderToStaticMarkup(<JudgeWithField options={on} value="session" onChange={() => {}} />)).toContain(
      "Your session · Flush lock",
    );
  });

  test("the reason under the Judge button: sync, Explain with the fix option, a busy slot, no tick, the cap, and ok", () => {
    const base = {
      ticked: 2,
      synced: true,
      profile: { name: "Review", explain: false },
      fix: true,
      busy: null as string | null,
      waits: null as string | null,
    };
    const kind = (o: Partial<typeof base> & { max?: number }) => judgeReason({ ...base, ...o }).kind;
    expect(kind({ synced: false })).toBe("sync");
    expect(kind({ profile: { name: "Explain", explain: true } })).toBe("explain");
    // Without the fix option, the Explain profile only judges.
    expect(kind({ profile: { name: "Explain", explain: true }, fix: false })).toBe("ok");
    expect(kind({ busy: "A review runs on this pull request." })).toBe("busy");
    expect(kind({ waits: "Your judge run starts when the review ends." })).toBe("ok");
    expect(kind({ ticked: 0 })).toBe("none");
    expect(kind({ ticked: 26 })).toBe("many");
    expect(kind({ ticked: 26, max: 500 })).toBe("ok");
    expect(judgeReason(base).text).toBe(
      "A read-only run judges each comment, then proposes edits for the valid ones. You pick what to do with each verdict. Nothing posts. Profile: Review.",
    );
  });

  test("a session run asks the consult groups of its ticked rows; a posted finding is in the group findings", () => {
    expect(sessionGroups({ reviewers: 2, own: [], findings: 0 })).toEqual(["reviewers"]);
    expect(sessionGroups({ reviewers: 0, own: ["own", "posted"], findings: 0 })).toEqual(["own", "findings"]);
    expect(sessionGroups({ reviewers: 1, own: ["posted"], findings: 0 })).toEqual(["reviewers", "findings"]);
  });

  test("a session run that left picked items out because of the size cap names them", () => {
    expect(overLimit(["T10", "T11", "F3"], { T10: "k", F3: "k" })).toEqual(["T11"]);
    expect(OVER_LIMIT).toBe("Not judged: over the size limit.");
  });
});

const RUNNING: Partial<RunDto> = { status: "running", finishedAt: null };
const NONE: ReadonlyMap<number, null> = new Map();
function judgeRun(c: JudgeChainDto, o: Partial<RunDto> = {}): RunDto {
  return run(60, { judge: { root: 60, step: "judge", chain: c }, ...o });
}
