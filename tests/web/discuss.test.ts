// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md sections 2.1 and 2.20: the pure rules of a talk about a finding or a question. The state and the chip of
// each turn, the line under the box, the 100-message cap, what a run stored, the threads of posted findings, the new text of a changed
// item, and the withdrawn mark.
import { describe, expect, test } from "bun:test";
import {
  DISCUSS_CHANGED,
  DISCUSS_CHANGED_QUESTION,
  DISCUSS_OVERTAKEN,
  type DiscussTurnDto,
  PLAN_MISSING,
  type PostDto,
  type ReviewItemDto,
  type RunDto,
} from "../../src/shared/dto";
import type { FindingPayload, QuestionPayload, ReplyPayload } from "../../src/shared/review";
import {
  busyLine,
  outcomeLines,
  pendingTurn,
  refusedLine,
  revisionParts,
  startedText,
  talkHint,
  talkLeft,
  talkName,
  talkThreads,
  turnAgain,
  turnView,
  turnWaitsText,
  verdictChip,
  withdrawnNote,
} from "../../src/web/review/discuss-model";
import { closedLabel, evidenceLead, triageText } from "../../src/web/review/model";

const turn = (o: Partial<DiscussTurnDto> = {}): DiscussTurnDto => ({
  run: 40,
  status: "completed",
  message: "The caller holds the lock. Is this still a blocker?",
  answer: "The timer calls `flush()` without the lock.",
  verdict: "upheld",
  reason: "The timer path has no lock.",
  revision: null,
  at: 1_000,
  error: null,
  cites: [],
  notes: [],
  applied: {},
  changed: false,
  ...o,
});

const payload = (o: Partial<FindingPayload> = {}): FindingPayload => ({
  path: "src/cache/flush.ts",
  side: "new",
  line: 3,
  lineEnd: null,
  severity: "blocker",
  category: "Concurrency",
  body: "Take the lock once, before the loop.",
  evidenceStatus: "code",
  confidence: "high",
  agent: null,
  evidence: "",
  anchorText: "const lock = cache.lock();",
  anchor: { state: "exact", path: "src/cache/flush.ts", oldPath: null, line: 3, lineEnd: 3, excerpt: [] },
  ...o,
});
const finding = (o: Partial<ReviewItemDto> = {}, p: Partial<FindingPayload> = {}): ReviewItemDto => ({
  id: 7,
  run: 3,
  kind: "finding",
  body: "Take the lock once, before the loop.",
  payload: payload(p),
  anchor: null,
  status: "new",
  revision: 2,
  edited: false,
  ...o,
});
const question = (o: Partial<ReviewItemDto> = {}, p: Partial<QuestionPayload> = {}): ReviewItemDto => ({
  id: 8,
  run: 3,
  kind: "question",
  body: "Must flush() keep the order of the batch?",
  payload: { text: "Must flush() keep the order of the batch?", why: "The reader expects one batch.", ...p },
  anchor: null,
  status: "new",
  revision: 1,
  edited: false,
  ...o,
});

describe("turns", () => {
  test("the chip says in plain words what the runner did with the point", () => {
    expect(verdictChip("upheld", "Claude")).toBe("Claude keeps this point");
    expect(verdictChip("revised", "Claude")).toBe("Claude changed this point");
    expect(verdictChip("withdrawn", "Claude")).toBe("Claude withdrew this point");
  });

  test("AC-B460: the chip of a question talk names the question", () => {
    expect(verdictChip("upheld", "Claude", "question")).toBe("Claude keeps this question");
    expect(verdictChip("revised", "Claude", "question")).toBe("Claude reworded this question");
    expect(verdictChip("withdrawn", "Claude", "question")).toBe("Claude withdrew this question");
    expect(turnView(turn({ verdict: "withdrawn" }), "Claude", "question")).toMatchObject({ chip: "Claude withdrew this question" });
  });

  test("each run state gives one view; a failed turn names its cause", () => {
    expect(turnView(turn({ status: "running", answer: null, verdict: null }), "Claude")).toEqual({ kind: "running", startedAt: 1_000 });
    expect(turnView(turn({ status: "cancelled" }), "Claude")).toEqual({ kind: "cancelled" });
    expect(turnView(turn({ status: "failed", error: "The CLI exited with code 1." }), "Claude")).toEqual({
      kind: "failed",
      text: "The answer about the draft failed. The CLI exited with code 1.",
    });
    expect(turnView(turn({ status: "failed", error: null }), "Claude")).toEqual({
      kind: "failed",
      text: "The answer about the draft failed. No reason was recorded.",
    });
    expect(turnView(turn({ verdict: "revised" }), "Claude")).toEqual({
      kind: "answered",
      chip: "Claude changed this point",
      answer: "The timer calls `flush()` without the lock.",
      reason: "The timer path has no lock.",
    });
    // An incomplete run without a valid result has no chip.
    expect(turnView(turn({ status: "incomplete", verdict: null, answer: null, reason: null }), "Claude")).toEqual({
      kind: "answered",
      chip: null,
      answer: null,
      reason: null,
    });
  });

  test("the running line counts seconds, then minutes", () => {
    expect(startedText(1_000, 1_000)).toBe("Started 0 s ago.");
    expect(startedText(1_000, 21_000)).toBe("Started 20 s ago.");
    expect(startedText(1_000, 60_000)).toBe("Started 59 s ago.");
    expect(startedText(1_000, 61_000)).toBe("Started 1 min ago.");
    expect(startedText(1_000, 126_000)).toBe("Started 2 min ago.");
    // A clock behind the server start never shows a negative time.
    expect(startedText(5_000, 1_000)).toBe("Started 0 s ago.");
  });

  test("AC-B491: a turn whose item changed during the run offers Ask again, as a failed or cancelled turn does", () => {
    expect(turnAgain(turn({ changed: true }))).toBe(true);
    expect(turnAgain(turn({ status: "failed" }))).toBe(true);
    expect(turnAgain(turn({ status: "cancelled" }))).toBe(true);
    expect(turnAgain(turn())).toBe(false);
    expect(turnAgain(turn({ status: "running", changed: true }))).toBe(false);
  });

  test("a start gives a running turn with the message until the next fetch", () => {
    const run = { id: 41, status: "running", startedAt: 9_000 } as RunDto;
    expect(pendingTurn(run, "Why?")).toEqual(
      turn({ run: 41, status: "running", message: "Why?", answer: null, verdict: null, reason: null, at: 9_000 }),
    );
  });
});

describe("the box and the cap", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => turn({ run: i + 1 }));

  test("the line under the box names the keys, then the messages left; a run-slot note wins", () => {
    expect(talkHint([], null)).toBe("Ctrl+Enter asks. Esc closes the talk.");
    expect(talkHint(many(3), null)).toBe("Ctrl+Enter asks. Esc closes the talk. 97 messages left.");
    expect(talkHint(many(99), null)).toBe("Ctrl+Enter asks. Esc closes the talk. 1 message left.");
    expect(talkHint(many(3), "Claude is reviewing this pull request.")).toBe("Claude is reviewing this pull request.");
  });

  test("AC-B452: a running turn of the talk waits the next message", () => {
    expect(turnWaitsText("Claude")).toBe("Claude is still answering your last message. Send the next one when the answer comes.");
    expect(talkHint(many(2), turnWaitsText("Claude"))).toBe(turnWaitsText("Claude"));
  });

  test("every turn counts toward the 100 messages, a failed one too", () => {
    expect(talkLeft([])).toBe(100);
    expect(talkLeft([...many(98), turn({ run: 300, status: "failed" })])).toBe(1);
    expect(talkLeft(many(100))).toBe(0);
    expect(talkLeft(many(101))).toBe(0);
  });

  test("a refused start names the run of the pull request, or the limit of a full pool (W4)", () => {
    expect(busyLine("review", "PROJ/repo #12")).toBe("Another run is working: Review of PROJ/repo #12. Ask again when it ends.");
    expect(busyLine("discuss", "this pull request")).toBe(
      "Another run is working: Ask about a draft of this pull request. Ask again when it ends.",
    );
    const where = (pr: number | null) => (pr === 7 ? "this pull request" : "PROJ/repo #12");
    const running = { run: 5, pr: 7, kind: "explain" as const };
    expect(refusedLine("Claude", { error: "x", running }, where)).toBe(
      "Another run is working: Explain of this pull request. Ask again when it ends.",
    );
    expect(refusedLine("Claude", { error: "x", running: { ...running, pr: 12 }, full: 2 }, where)).toBe(
      "Claude runs 2 runs at once, your limit. Ask again when one ends.",
    );
  });
});

describe("what a run stored", () => {
  const o = { posted: false, waiting: undefined, runner: "Claude" };

  test("a finding that changed during the run gets the note, and nothing else", () => {
    expect(outcomeLines(turn({ verdict: "revised", changed: true, applied: {} }), o)).toEqual([DISCUSS_CHANGED]);
  });

  test("AC-B460: a question talk names the question in its outcome lines", () => {
    const q = { ...o, kind: "question" as const };
    expect(outcomeLines(turn({ verdict: "revised", changed: true }), q)).toEqual([DISCUSS_CHANGED_QUESTION]);
    expect(outcomeLines(turn({ verdict: "withdrawn", applied: { discarded: true } }), q)).toEqual([
      "The question moved to the discarded drafts. Restore brings it back.",
    ]);
    expect(outcomeLines(turn({ verdict: "revised", applied: { revision: 91 } }), { ...q, waiting: 91 })).toEqual([
      "The new text waits on the card. Use it, or keep your text.",
    ]);
  });

  test("a new text that waits on the card says so; an older or a dropped one says nothing", () => {
    const revised = turn({ verdict: "revised", applied: { revision: 90 } });
    expect(outcomeLines(revised, { ...o, waiting: 90 })).toEqual(["The new text waits on the card. Use it, or keep your text."]);
    expect(outcomeLines(revised, { ...o, waiting: 91 })).toEqual([]);
    expect(outcomeLines(revised, o)).toEqual([]);
  });

  test("a withdrawn finding names Restore; a kept point adds nothing", () => {
    expect(outcomeLines(turn({ verdict: "withdrawn", applied: { discarded: true } }), o)).toEqual([
      "The finding moved to the discarded drafts. Restore brings it back.",
    ]);
    expect(outcomeLines(turn(), o)).toEqual([]);
  });

  test("a posted finding gets a reply draft in its thread, and nothing posts", () => {
    expect(outcomeLines(turn({ verdict: "withdrawn", applied: { draft: 12 } }), { ...o, posted: true })).toEqual([
      "Claude drafted a reply in this thread. Nothing posts until you accept it.",
    ]);
    expect(outcomeLines(turn({ verdict: "revised" }), { ...o, posted: true })).toEqual([]);
  });
});

describe("posted findings", () => {
  const post = (o: Partial<PostDto> = {}): PostDto => ({
    id: 1,
    pr: 7,
    run: 3,
    destination: { kind: "inline", path: "src/cache/flush.ts", srcPath: null, line: 3, lineEnd: 3, lineType: "add" },
    body: "Take the lock once.",
    items: [{ id: 7, revision: 3 }],
    state: "confirmed",
    remoteId: 5000,
    remoteVersion: 0,
    attempts: 1,
    lastError: null,
    checking: false,
    createdAt: 1,
    updatedAt: 2,
    ...o,
  });

  test("AC-B495: a confirmed inline post with one finding and a confirmed general post start talks from their thread", () => {
    const m = talkThreads([
      post(),
      post({
        id: 2,
        remoteId: 5001,
        destination: { kind: "general" },
        items: [
          { id: 8, revision: 1 },
          { id: 12, revision: 0 },
        ],
      }),
      post({ id: 3, remoteId: 5002, state: "pending", items: [{ id: 9, revision: 1 }] }),
      post({ id: 4, remoteId: null, state: "failed" }),
      post({ id: 5, remoteId: 5003, destination: { kind: "reply", parentId: 5000 }, items: [{ id: 10, revision: 1 }] }),
      post({ id: 6, remoteId: 5004, destination: { kind: "general" }, items: [] }),
    ]);
    expect([...m]).toEqual([
      [5000, { items: [7], run: 3, shared: false }],
      [5001, { items: [8, 12], run: 3, shared: true }],
    ]);
    expect(talkThreads(undefined).size).toBe(0);
  });

  test("two confirmed posts with one comment keep the newer finding", () => {
    const m = talkThreads([post({ items: [{ id: 11, revision: 1 }] }), post({ id: 2, items: [{ id: 7, revision: 1 }], run: 2 })]);
    expect(m.get(5000)).toEqual({ items: [11], run: 3, shared: false });
  });
});

describe("a changed finding", () => {
  test("the severity, the title, and the text show as word diffs against the current text", () => {
    const it = finding({}, { title: "Lock per entry" });
    const rev = finding(
      { id: 90, body: "Take the lock once, before the loop, when readers need whole batches." },
      { severity: "major", title: "Lock per entry", revises: 7 },
    );
    expect(revisionParts(it, rev)).toEqual({
      severity: [
        { kind: "del", text: "Blocker" },
        { kind: "add", text: "Major" },
      ],
      title: null,
      body: [
        { kind: "same", text: "Take the lock once, before the " },
        { kind: "del", text: "loop." },
        { kind: "add", text: "loop, when readers need whole batches." },
      ],
      why: null,
    });
  });

  test("AC-B460: a reworded question shows the text and the why as word diffs; an unchanged why shows nothing", () => {
    const it = question();
    const rev = question(
      { id: 91, body: "Must flush() keep the order of each batch?" },
      { why: "The reader reads whole batches.", revises: 8 },
    );
    expect(revisionParts(it, rev)).toEqual({
      severity: null,
      title: null,
      body: [
        { kind: "same", text: "Must flush() keep the order of " },
        { kind: "del", text: "the" },
        { kind: "add", text: "each" },
        { kind: "same", text: " batch?" },
      ],
      why: [
        { kind: "same", text: "The reader " },
        { kind: "del", text: "expects one batch." },
        { kind: "add", text: "reads whole batches." },
      ],
    });
    expect(revisionParts(it, question({ id: 92, body: "Is the order kept?" }, { revises: 8 })).why).toBe(null);
  });

  test("a finding from before review v2 has no title, so the new title is added text; your edited text is the base", () => {
    const it = finding({ body: "My own words.", edited: true });
    const rev = finding({ id: 90, body: "My own words." }, { title: "A writer runs between two entries", revises: 7 });
    const p = revisionParts(it, rev);
    expect(p.severity).toBe(null);
    expect(p.title).toEqual([{ kind: "add", text: "A writer runs between two entries" }]);
    expect(p.body).toEqual([{ kind: "same", text: "My own words." }]);
  });
});

describe("a withdrawn finding", () => {
  const mark = { run: 40, reason: "The caller holds the lock", was: "accepted" as const };

  test("the discarded finding names the reason; the restored one keeps the mark and says so", () => {
    expect(withdrawnNote(finding({ status: "discarded" }, { withdrawn: mark }))).toBe(
      "Withdrawn after your talk: The caller holds the lock.",
    );
    expect(withdrawnNote(finding({ status: "accepted" }, { withdrawn: { ...mark, restored: true } }))).toBe(
      "Withdrawn after your talk: The caller holds the lock. You restored it.",
    );
    // A discard by the user after the restore is the user's own discard.
    expect(withdrawnNote(finding({ status: "discarded" }, { withdrawn: { ...mark, restored: true } }))).toBe(null);
    expect(withdrawnNote(finding({ status: "discarded" }))).toBe(null);
  });

  test("AC-B457: a withdrawn question shows the same mark, and the row says Withdrawn", () => {
    const q = question({ status: "discarded" }, { withdrawn: { ...mark, reason: "flush() sorts the batch" } });
    expect(withdrawnNote(q)).toBe("Withdrawn after your talk: flush() sorts the batch.");
    expect(closedLabel(q)).toBe("Withdrawn");
  });

  test("the row says Withdrawn only while the talk's discard holds", () => {
    expect(closedLabel(finding({ status: "discarded" }, { withdrawn: mark }))).toBe("Withdrawn");
    expect(closedLabel(finding({ status: "discarded" }, { withdrawn: { ...mark, restored: true } }))).toBe("Discarded");
  });

  test("the live region says what Use the new text and Keep mine did to the finding", () => {
    const rev = finding({ id: 90 }, { revises: 7 });
    expect(triageText(rev, finding(), "use-revision")).toBe("The new text is the finding now. Accept it to post.");
    expect(triageText(rev, finding(), "keep-mine")).toBe("Kept your text. The new text is gone.");
    expect(triageText(question({ id: 91 }, { revises: 8 }), question(), "use-revision")).toBe(
      "The new text is the question now. Accept it to post.",
    );
  });
});

// docs/plans/review-v2/verdict-talk.md section 4.1.
describe("a talk about a verdict", () => {
  const draft = (o: Partial<ReviewItemDto> = {}, p: Partial<ReplyPayload> = {}): ReviewItemDto => ({
    ...finding(),
    id: 12,
    kind: "reply",
    body: "The lock is per entry on purpose.",
    payload: {
      thread: 5,
      action: "reply",
      body: "",
      reason: "The title asks for it.",
      evidenceStatus: "code",
      judgement: "invalid",
      replyTo: 5,
      origin: "reply",
      ...p,
    } as ReviewItemDto["payload"],
    ...o,
  });
  const o = { posted: false, waiting: undefined, runner: "Claude" };

  test("the chip names the verdict", () => {
    expect(verdictChip("upheld", "Claude", "reply")).toBe("Claude keeps this verdict");
    expect(verdictChip("revised", "Claude", "reply")).toBe("Claude proposes a change");
  });

  test("an overtaken turn names its reason; only a changed comment or draft offers Ask again", () => {
    for (const k of ["message", "draft", "sent", "resolved"] as const) {
      const t = turn({ changed: true, overtaken: k });
      expect(outcomeLines(t, o)).toEqual([DISCUSS_OVERTAKEN[k]]);
      expect(turnAgain(t)).toBe(k === "message" || k === "draft");
    }
  });

  test("a turn without a plan says nothing about a plan; a plan text that the app did not find has its line", () => {
    expect(outcomeLines(turn({ verdict: "revised", applied: { revision: 91 } }), { ...o, waiting: 91, kind: "reply" })).toEqual([]);
    expect(outcomeLines(turn({ planMissing: true }), { ...o, kind: "reply" })).toEqual([PLAN_MISSING]);
  });

  test("the proposal shows the old and the new verdict and reply", () => {
    const rev = draft({ id: 91, body: "Fixed." }, { judgement: null, verdict: "already", revises: 12, origin: "discuss" });
    expect(revisionParts(draft(), rev)).toMatchObject({
      severity: [
        { kind: "del", text: "Not valid" },
        { kind: "add", text: "Already done" },
      ],
      title: null,
      body: [
        { kind: "del", text: "The lock is per entry on purpose." },
        { kind: "same", text: "\n" },
        { kind: "add", text: "Fixed." },
      ],
      why: null,
    });
    // A push-back of a fix run stores no verdict word.
    expect(revisionParts(draft({}, { judgement: null, origin: "nofix" }), rev).severity).toEqual([{ kind: "add", text: "Already done" }]);
  });

  test("the talk belongs to the thread, so a used verdict keeps the turns and the unsent text", () => {
    expect(talkName(3, draft())).toBe("t3-5");
    expect(talkName(3, draft({ id: 91 }))).toBe("t3-5");
    expect(talkName(3, finding())).toBe("7");
  });

  test("a used verdict states its evidence as the draft of a reply run does", () => {
    const p = { origin: "discuss" as const, evidenceStatus: "code" as const };
    expect(evidenceLead({ ...p, judgement: "valid" })).toBe("Shown in code. ");
    expect(evidenceLead({ ...p, judgement: null })).toBe("");
    expect(evidenceLead({ ...p, judgement: "settled" })).toBe("");
  });
});
