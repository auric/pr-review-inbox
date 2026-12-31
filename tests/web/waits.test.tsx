// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The starts that wait on the page (docs/plans/review-v2/wait-for-slot.md section 7, A15 to A18).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewQueueDto, RunKind, RunSlotsDto } from "../../src/shared/dto";
import { type BoxFacts, type Sent, settleBox, startOff, startsText, waitLines } from "../../src/web/review/wait-model";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown; localStorage?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { WaitNote } = await import("../../src/web/review/Waits");
const { loadDraft, loadSent, moveDraft, saveDraft, saveSent } = await import("../../src/web/ask/data");
if (stub) delete g.document;

console.log(`waits.test.tsx imported from ${Bun.resolveSync("../../src/web/review/wait-model", import.meta.dir)}`);

type Waiting = ReviewQueueDto["waiting"][number] & { judge?: true };
const wait = (id: number, kind: RunKind, o: Partial<Waiting> = {}): Waiting => ({ id, pr: 1, kind, at: id, ...o });
const slots = (waiting: Waiting[], left: ReviewQueueDto["left"] = []): RunSlotsDto => ({
  limit: 3,
  running: [],
  questions: { limit: 3, running: [] },
  stops: 0,
  queue: { waiting, left },
});
const texts = (s: RunSlotsDto, pr = 1) => waitLines(s, pr, "Claude").map((l) => l.text);
const spoken = (s: RunSlotsDto, pr = 1) => waitLines(s, pr, "Claude").map((l) => l.spoken);

describe("waitLines", () => {
  test("a start that waits for its PR names the run, and a start that waits for a slot names its place and the limit", () => {
    expect(texts(slots([wait(1, "fix", { holds: "review" })]))).toEqual(["The fix waits. It starts when the review ends."]);
    expect(texts(slots([wait(1, "review", { holds: "reply" })]))).toEqual(["The review waits. It starts when the reply drafts end."]);
    expect(texts(slots([wait(1, "reply", { holds: "review" })]))).toEqual(["The reply drafts wait. They start when the review ends."]);
    expect(texts(slots([wait(1, "reply", { holds: "fix", judge: true })]))).toEqual([
      "The judge run waits. It starts when the fix run ends.",
    ]);
    expect(texts(slots([wait(1, "review", { pr: 2 }), wait(2, "fix"), wait(3, "review", { pr: 3 })]))).toEqual([
      "The fix waits, place 2 of 3. It starts when a run ends. Claude runs 3 runs at once, your limit.",
    ]);
  });
  test("a question counts only the questions and the messages", () => {
    const s = slots([wait(1, "review", { pr: 2 }), wait(2, "discuss", { pr: 2, text: "Why?" }), wait(3, "ask", { text: "How?" })]);
    expect(texts(s)).toEqual(["The question waits, place 2 of 2. It starts when a question ends. Claude answers 3 questions at once."]);
    expect(spoken(s)).toEqual(["The question waits for a free question slot."]);
  });
  test("an older start of the same PR goes first, and the line says so", () => {
    expect(texts(slots([wait(1, "fix", { holds: "review" }), wait(2, "discuss", { holds: "review", text: "Why?" })]))[1]).toBe(
      "The message waits. It starts after the review and the fix.",
    );
    expect(texts(slots([wait(1, "fix"), wait(2, "reply")]))[1]).toBe("The reply drafts wait. They start after the fix.");
    // Beside it: Explain does not wait for the fix.
    expect(texts(slots([wait(1, "fix"), wait(2, "explain")]))[1]).toStartWith("The walkthrough waits, place 2 of 2.");
  });
  test("a start that did not start gives the reason, and a start without some of its points says so", () => {
    const left = [
      { id: 5, pr: 1, kind: "fix" as const, why: "finding 12 is fixed." },
      { id: 6, pr: 1, kind: "fix" as const, why: "finding 12 is fixed.", run: 9 },
      { id: 7, pr: 2, kind: "ask" as const, why: "Claude is not signed in.", text: "Why?" },
    ];
    expect(texts(slots([], left))).toEqual([
      "The fix did not start: finding 12 is fixed.",
      "The fix started, but not for each point: finding 12 is fixed.",
    ]);
    expect(waitLines(slots([], left), 2, "Claude")[0]).toMatchObject({ state: "left", said: "Why?" });
  });
  test("a box and a button beside the note show the state only", () => {
    const [waits, left] = waitLines(slots([wait(1, "fix")], [{ id: 5, pr: 1, kind: "discuss", why: "it merged." }]), 1, "Claude");
    expect(waits?.short).toBe("The fix waits.");
    expect(left?.short).toBe("The message did not start. The reason stands at the top.");
  });
  test("a new place gives no announcement (A18)", () => {
    const [far, near] = [slots([wait(1, "review", { pr: 2 }), wait(2, "fix")]), slots([wait(2, "fix")])];
    expect(texts(far)).not.toEqual(texts(near));
    expect(spoken(far)).toEqual(spoken(near));
  });
});

describe("the note of a start button", () => {
  const where = () => "this pull request";
  const run = (kind: RunKind) => ({ kind: "pr" as const, run: { run: 1, pr: 1, kind } });
  test("it says what runs and when the start comes", () => {
    expect(startsText("Claude", run("review"), { kind: "fix", where })).toBe(
      "Claude is reviewing this pull request. Your fix starts when the review ends.",
    );
    expect(startsText("Claude", { kind: "full", limit: 1, running: [] }, { kind: "reply", where })).toBe(
      "Claude runs 1 run at once, your limit. Your reply drafts start when a run ends.",
    );
    expect(startsText("Claude", { kind: "full", limit: 3, running: [] }, { kind: "ask", where })).toBe(
      "Claude answers 3 questions at once. Your question starts when a question ends.",
    );
  });
  test("a button is off only for a second review, walkthrough, or description of the PR, and for a session", () => {
    for (const kind of ["review", "explain", "describe"] as const) expect(startOff(run(kind), kind)).toBe(true);
    for (const kind of ["fix", "reply", "discuss"] as const) expect(startOff(run("review"), kind)).toBe(false);
    expect(startOff(run("fix"), "fix")).toBe(false);
    expect(startOff({ kind: "full", limit: 1, running: [] }, "review")).toBe(false);
    expect(startOff({ kind: "full", limit: 1, running: [] }, "session")).toBe(true);
  });
});

describe("the text of a box whose start waits", () => {
  const T = "Which callers break?";
  const facts = (o: Partial<BoxFacts> = {}): BoxFacts => ({ wait: undefined, runs: [], ...o });
  const waits = { at: 100, text: T };
  const sent: Sent = { at: 100, text: T };
  const asked = (at: number, text = T) => ({ at, text });

  test("while it waits, the box shows it, also after a reload and in another browser (A15)", () => {
    const held = { text: T, sent, held: true };
    expect(settleBox(T, sent, facts({ wait: waits }))).toEqual(held);
    expect(settleBox(T, null, facts({ wait: waits }))).toEqual(held);
    expect(settleBox("", null, facts({ wait: waits }))).toEqual(held);
  });
  test("a server restart leaves the text in the box, and the box opens (A15)", () => {
    expect(settleBox(T, sent, facts())).toEqual({ text: T, sent, held: false });
    // The other browser had an empty box before the wait. Its record gives the text back.
    expect(settleBox("", sent, facts())).toEqual({ text: T, sent, held: false });
  });
  test("a run with the text and a later start clears the box, also when the page was closed (A16)", () => {
    expect(settleBox(T, sent, facts({ runs: [asked(100)] }))).toEqual({ text: "", sent: null, held: false });
    // The slots refetch after the asks, so the entry can still be in the old list.
    expect(settleBox(T, sent, facts({ wait: waits, runs: [asked(101)] }))).toEqual({ text: "", sent: null, held: false });
    expect(settleBox("", null, facts({ wait: waits, runs: [asked(101)] }))).toEqual({ text: "", sent: null, held: false });
  });
  test("an older run with the same text does not clear the box (A17)", () => {
    expect(settleBox(T, sent, facts({ wait: waits, runs: [asked(50)] })).held).toBe(true);
    expect(settleBox(T, sent, facts({ runs: [asked(50)] })).text).toBe(T);
  });
  test("the same question typed again after its answer stays (A17)", () => {
    const after = settleBox(T, sent, facts({ runs: [asked(120)] }));
    expect(settleBox(T, after.sent, facts({ runs: [asked(120)] }))).toEqual({ text: T, sent: null, held: false });
  });
  test("a text that the user changed after the click never goes", () => {
    const own = "And the tests?";
    expect(settleBox(own, sent, facts({ wait: waits }))).toEqual({ text: own, sent, held: false });
    expect(settleBox(own, sent, facts({ runs: [asked(120)] }))).toEqual({ text: own, sent: null, held: false });
    expect(settleBox(own, sent, facts())).toEqual({ text: own, sent, held: false });
    // The first text comes back when the box is empty: no run took it.
    expect(settleBox("", sent, facts())).toEqual({ text: T, sent, held: false });
  });
  test("another text of the list does not hold the box", () => {
    expect(settleBox("", null, facts({ runs: [asked(1, "Other")] }))).toEqual({ text: "", sent: null, held: false });
  });
});

describe("the record of a click in the browser", () => {
  const was = g.localStorage;
  beforeEach(() => {
    const m = new Map<string, string>();
    g.localStorage = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  });
  afterEach(() => {
    if (was === undefined) delete g.localStorage;
    else g.localStorage = was;
  });
  test("it survives the page, and a broken record counts as none", () => {
    saveSent("rl:ask:7", { at: 5, text: "Why?" });
    expect(loadSent("rl:ask:7")).toEqual({ at: 5, text: "Why?" });
    saveDraft("rl:sent:ask:7", "{");
    expect(loadSent("rl:ask:7")).toBeNull();
    saveSent("rl:ask:7", null);
    expect(loadDraft("rl:sent:ask:7")).toBe("");
  });
  test("the text of a finding follows it to its re-review copy, and the copy keeps its own text", () => {
    saveDraft("rl:talk:1", "Why?");
    saveSent("rl:talk:1", { at: 5, text: "Why?" });
    moveDraft("rl:talk:1", "rl:talk:2");
    expect([loadDraft("rl:talk:1"), loadSent("rl:talk:1")]).toEqual(["", null]);
    expect([loadDraft("rl:talk:2"), loadSent("rl:talk:2")]).toEqual(["Why?", { at: 5, text: "Why?" }]);
    saveDraft("rl:talk:1", "Old");
    moveDraft("rl:talk:1", "rl:talk:2");
    expect([loadDraft("rl:talk:1"), loadDraft("rl:talk:2")]).toEqual(["Old", "Why?"]);
  });
});

test("what a start leaves out stands under its own line", () => {
  const s = slots([wait(1, "review", { pr: 1 }), wait(2, "fix", { holds: "review" })]);
  const text = "Finding 3 is already in the fix that waits.";
  const note = (id: number) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <WaitNote lines={waitLines(s, 1, "Claude")} without={{ id, text }} onDone={() => {}} />
      </QueryClientProvider>,
    );
  const row = note(2).split("<li ")[2] ?? "";
  expect(row).toContain(`<p class="m-0 text-sm text-ink-2">${text}</p>`);
  expect(note(2).split(text)).toHaveLength(2);
  // The start went, so its sentence goes with it.
  expect(note(9)).not.toContain(text);
});

test("the note has one line and one named button for each start, and the typed text (A18)", () => {
  const s = slots(
    [wait(1, "fix", { holds: "review" }), wait(2, "ask", { text: "Why <b>?" })],
    [{ id: 3, pr: 1, kind: "review", why: "it merged." }],
  );
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <WaitNote lines={waitLines(s, 1, "Claude")} onDone={() => {}} />
    </QueryClientProvider>,
  );
  expect(html.match(/<li /g)).toHaveLength(3);
  for (const id of [1, 2, 3]) expect(html).toMatch(new RegExp(`<button[^>]*aria-describedby="wait-${id}"`));
  expect([...html.matchAll(/<button[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(["Cancel", "Cancel", "OK"]);
  expect(html).toContain("Why &lt;b&gt;?");
  // Only a new line is read, not the whole region.
  expect(html).toMatch(/role="status" aria-atomic="false"/);
});
