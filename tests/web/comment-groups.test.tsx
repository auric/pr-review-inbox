// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/build-record.md section 6 (BR3): the verdict word, the proof state, and the basis of each sorted comment on the
// Task view. One element tree per case.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiscussTurnDto, PartCommentsDto } from "../../src/shared/dto";
import { VERDICT, VERDICTS } from "../../src/shared/outcome";
import type { CommentPicks } from "../../src/web/tasks/model";
import { prComments, draft as sampleDraft, thread } from "../support/task-samples";

// src/web/api.ts reads the session token of the page at import.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { CommentGroups } = await import("../../src/web/tasks/CommentGroups");
const { talkKey } = await import("../../src/web/review/Discuss");
if (stub) delete g.document;

console.log(`comment-groups.test.tsx imported from ${Bun.resolveSync("../../src/web/tasks/CommentGroups", import.meta.dir)}`);

type Thread = PartCommentsDto["groups"][number]["threads"][number];
type Payload = NonNullable<Parameters<typeof sampleDraft>[0]>["payload"];
const draftOf = (body: string, o: Parameters<typeof sampleDraft>[0] = {}) => sampleDraft({ body, ...o });
const OLD = thread(101, { draft: draftOf("A reply.") });
const of = (pr: number, repo: string, o: Partial<Thread> = {}) =>
  prComments({ pr, repo, groups: [{ key: `${pr * 10}:1`, n: 1, threads: [{ ...OLD, ...o }] }] });
// live: the part and the task take a talk and a plan change. open: the rows with an open talk. turns: the talk of thread 101.
type Opts = { live?: boolean; disabled?: boolean; open?: string[]; turns?: DiscussTurnDto[]; error?: { row: string; text: string } };
const markup = (c: PartCommentsDto, named: boolean, picks: CommentPicks = {}, o: Opts = {}) => {
  const qc = new QueryClient();
  qc.setQueryData(talkKey(c.pr, `t${c.pr}-101`), o.turns ?? []);
  const nothing = () => {};
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <CommentGroups
        of={c}
        named={named}
        runner="Claude"
        picks={picks}
        onPick={nothing}
        onDraft={nothing}
        onAct={async () => {}}
        disabled={o.disabled ?? false}
        error={o.error ?? null}
        talk={{
          meta: { runner: { short: "Claude" }, profiles: [] } as never,
          live: o.live ?? true,
          open: new Set(o.open),
          onOpen: nothing,
          onLog: nothing,
          onPr: nothing,
          announce: nothing,
          onChangePlan: async () => {},
          onUndo: async () => {},
        }}
      />
    </QueryClientProvider>,
  );
};
const buttonsOf = (o: Partial<Thread>, picks: CommentPicks = {}) =>
  [...markup(of(5, "app", o), false, picks).matchAll(/<button.*?<\/button>/gs)].map((m) => m[0].replace(/<[^>]*>/g, ""));
// The text of the row without its tags.
const text = (o: Partial<Thread>) =>
  markup(of(5, "app", o), false)
    .replace(/^.*<li id="comment-row-5-101"/s, "<li")
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|");

describe("the sorted PR comments of a task part", () => {
  test("a decision thread shows Needs your decision", () => {
    expect(text({ verdict: "decision" })).toContain("|Needs your decision|");
  });

  test("each verdict shows the word of the PR view", () => {
    // already and scope store the judgement invalid (review.ts judgementOf), so the word comes from the verdict.
    for (const v of VERDICTS) expect(text({ verdict: v, judgement: "invalid" })).toContain(`|src/a.ts:3|${VERDICT[v]}|`);
  });

  test("a missing proof shows Proof not found, and a found proof shows its place", () => {
    const missing = text({ verdict: "invalid", judgement: "invalid", proof: "missing" });
    expect(missing).toContain("|Proof not found|");
    expect(missing).not.toContain("Quote found");
    const found = text({ verdict: "invalid", judgement: "invalid", proof: "found", at: "src/b.ts:12" });
    expect(found).toContain("|Quote found at |src/b.ts:12|");
    expect(found).not.toContain("Proof not found");
  });

  test("the basis line names the source and the quote, and says when the app did not find the quote", () => {
    const quote = "Keep the name of the flag.";
    const line = (source: "plan" | "answers" | "task", found: boolean) => text({ verdict: "invalid", basis: { source, quote, found } });
    expect(line("plan", true)).toContain(`|Based on the plan: “${quote}”|`);
    expect(line("answers", true)).toContain(`|Based on your answers: “${quote}”|`);
    expect(line("task", true)).toContain(`|Based on the task text: “${quote}”|`);
    expect(line("plan", true)).not.toContain("Quote not found");
    expect(line("task", false)).toContain(`|Based on the task text: “${quote}”|Quote not found|`);
  });

  // build-record.md section 15 (BR5): the two PRs of a part can have the same number, group number, and thread ID.
  test("the groups of two PRs have their own headings and no ID twice", () => {
    const html = markup(of(5, "lib"), true) + markup(of(6, "app"), true);
    expect([...html.matchAll(/<h3[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual([
      "Sorted comments of PR #7 of PROJ/lib",
      "Sorted comments of PR #7 of PROJ/app",
    ]);
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1] as string);
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, id] of html.matchAll(/aria-labelledby="([^"]+)"/g)) expect(ids).toContain(id as string);
    // One PR keeps the short heading.
    expect(markup(of(5, "app"), false)).toContain(">Sorted PR comments</h3>");
  });

  test("an old reply without the fields shows its place, its word, and its text only", () => {
    expect(text({ verdict: "valid", judgement: "valid" })).toBe("|src/a.ts:3|Valid|Reply draft:|A reply.|Edit|Discard|");
    expect(text({ judgement: "settled" })).toBe("|src/a.ts:3|Settled|Reply draft:|A reply.|Resolve after posting|Edit|Discard|");
    expect(text({})).toBe("|src/a.ts:3|Reply draft:|A reply.|Resolve after posting|Edit|Discard|");
  });

  // The user picks Fix or Reply for the comment, so the comment comes before the draft. Its text is no markup.
  test("the author and the comment come first, and the draft of the run has its label", () => {
    const comment = { author: "Alex Smith", text: "Rename <b>it</b>." };
    expect(text({ comment, verdict: "valid" })).toBe(
      "|Alex Smith|src/a.ts:3|Rename &lt;b&gt;it&lt;/b&gt;.|Valid|Reply draft:|A reply.|Resolve after posting|Edit|Discard|",
    );
    expect(text({ comment, draft: draftOf("") })).toBe(
      "|Alex Smith|src/a.ts:3|Rename &lt;b&gt;it&lt;/b&gt;.|Reply draft:|No reply text.|Resolve after posting|Edit|Discard|",
    );
  });

  test("a thread that came back says why", () => {
    const comment = { author: "Alex Smith", text: "Rename it." };
    expect(text({ comment, state: "again" })).toContain("|Rename it.|Alex Smith wrote again after this draft.|");
    expect(text({ back: "no-change" })).toContain("|The last run changed no file.|");
    expect(text({ back: "no-answer" })).toContain("|The last run gave no answer for this comment.|");
    expect(text({ back: "stopped" })).not.toContain("The last run");
    const no = { comment, back: "cannot", backReason: "A generated file holds the name." } as const;
    expect(text(no)).toContain("|Rename it.|Claude could not fix this: A generated file holds the name.|");
    expect(text({ ...no, state: "again" })).toContain("holds the name.|Alex Smith wrote again after this draft.|");
    // No choice is pressed, and the draft of the sort still shows. A stopped send keeps Fix.
    for (const back of ["cannot", "no-change", "no-answer"] as const) {
      const html = markup(of(5, "app", { ...no, back, judgement: "valid" }), false);
      expect(html).not.toContain('aria-pressed="true"');
      expect(html).toContain("A reply.");
    }
    expect(markup(of(5, "app", { back: "stopped" }), false)).toContain('aria-pressed="true"');
  });

  // task-comments.md section 3.8: the tick follows the Edit button.
  test("the resolve box shows the tick for a reply that you can edit, and never for a comment that goes to Claude as Fix", () => {
    const box = (o: Partial<Thread>, disabled = false) =>
      markup(of(5, "app", o), false, {}, { disabled }).match(/<input id="comment-row-5-101-resolve"[^>]*>/)?.[0];
    const ticked = draftOf("A reply.", { payload: { resolveTick: true } });
    for (const state of ["ready", "choose", "again"] as const) {
      expect(box({ state })).not.toContain("checked");
      expect(box({ state, draft: ticked })).toContain('checked=""');
      expect(box({ state }, true)).toContain('disabled=""');
    }
    expect(box({ judgement: "valid", draft: ticked })).toBeUndefined();
    expect(text({ judgement: "valid", draft: ticked })).toContain("|Resolves the thread after the post.|");
    for (const state of ["claude", "none"] as const) expect(box({ state })).toBeUndefined();
    expect(box({ state: "again", draft: draftOf("") })).toBeUndefined();
  });

  // task-comments.md section 3.1: what the user can do with each row without the PR view.
  test("each state has its own controls", () => {
    expect(buttonsOf({ judgement: "valid" })).toEqual(["Fix", "Reply", "Edit", "Discard"]);
    expect(buttonsOf({ state: "again" })).toEqual(["Fix", "Reply", "Edit", "Discard"]);
    expect(buttonsOf({ state: "ready" })).toEqual(["Edit", "Discard"]);
    expect(text({ state: "ready" })).toBe("|src/a.ts:3|Final reply:|A reply.|Resolve after posting|Edit|Discard|");
    expect(text({ state: "ready", draft: draftOf("", { payload: { resolveTick: true } }) })).toContain(
      "|Resolves the thread without a reply.|Resolve after posting|",
    );
    expect(text({ state: "claude" })).toBe("|src/a.ts:3|The reply comes with the commit.|");
    const gone = (discardedBy: "ai" | "user") =>
      ({ state: "none", draft: draftOf("A reply.", { status: "discarded", payload: { discardedBy } }) }) as const;
    expect(text(gone("user"))).toBe("|src/a.ts:3|You discarded the reply.|Restore|");
    expect(text(gone("ai"))).toBe("|src/a.ts:3|Claude found that no reply is needed.|Restore|");
  });

  test("a post on its way and a failed post show the text that posts, and only a failed one can go back to the draft", () => {
    const post = { id: 4, body: "Posted text.", error: "HTTP 500", unknown: false };
    expect(text({ state: "posting", post: { ...post, error: null } })).toBe(
      "|src/a.ts:3|Final reply:|Posted text.|The reply is on its way.|",
    );
    expect(text({ state: "failed", post })).toBe(
      "|src/a.ts:3|Final reply:|Posted text.|This reply did not go out: HTTP 500|Back to the draft|",
    );
    // A second draft could post twice, so an unknown post only goes on through its check.
    expect(text({ state: "failed", post: { ...post, unknown: true } })).toBe(
      "|src/a.ts:3|Final reply:|Posted text.|The app does not know if this reply went out. The next post checks that first.|",
    );
  });

  test("a post that cannot go again says why, and a failed resolve says that the reply went out", () => {
    const post = { id: 4, body: "Posted text.", error: "HTTP 500.", unknown: false };
    expect(text({ state: "late", post })).toBe(
      "|src/a.ts:3|Final reply:|Posted text.|This reply did not go out: HTTP 500. The thread has a newer message, so the reply cannot post.|Back to the draft|",
    );
    expect(text({ state: "late", post: { ...post, unknown: true } })).toBe(
      "|src/a.ts:3|Final reply:|Posted text.|The app does not know if this reply went out. “Back to the draft” checks that first.|Back to the draft|",
    );
    expect(text({ state: "unresolved", post })).toBe(
      "|src/a.ts:3|Final reply:|Posted text.|The reply went out. Only the resolve of the thread failed: HTTP 500.|Resolve again|",
    );
    expect(text({ state: "unresolved", post: { ...post, body: "" } })).toBe(
      "|src/a.ts:3|The resolve of the thread failed: HTTP 500.|Resolve again|",
    );
    // The server moves only a text to the newest message, so an edit would fail.
    const tick = draftOf("", { payload: { resolveTick: true } });
    expect(text({ state: "again", draft: tick })).toContain("|No reply text. Discard it, then sort the comment again.|Discard|");
  });

  test("a waiting revision hides the choice and offers its text", () => {
    const revised = draftOf("Another reply.", { id: 10, payload: { reason: "New proof.", revises: 9 } });
    const draft = { ...draftOf("A reply."), revised };
    expect(buttonsOf({ state: "decide", draft })).toEqual(["Use revision", "Keep mine"]);
  });

  // verdict-talk.md section 3: the page says before the send what Fix changes.
  test("Fix on a push-back that rests on the plan or an answer names the change, and a replaced text has the guard line", () => {
    const row = (plan: Thread["plan"], picks: CommentPicks = {}) =>
      markup(of(5, "app", { verdict: "invalid", judgement: "invalid", plan }), false, picks);
    const fix: CommentPicks = { "50:1": "fix" };
    const plan = { source: "plan", changedAt: null } as const;
    expect(row(plan)).not.toContain("Fix goes against");
    expect(row(plan, fix)).toContain("Fix goes against the plan. Claude gets your choice as a change of the plan.");
    expect(row({ ...plan, source: "answers" }, fix)).toContain(
      "Fix goes against your earlier answer. Claude gets your choice as a change of that answer.",
    );
    expect(row({ ...plan, source: "decision" }, fix)).toContain("Claude left this point to you.");
    expect(row(null, fix)).not.toContain("Fix goes against");
    // Undo takes the choice back. Nothing is stored before the send.
    expect(row(plan, fix)).toContain("Undo</button>");
    expect(row(plan)).not.toContain("Undo</button>");
    const old = row({ ...plan, changedAt: Date.UTC(2026, 11, 22, 12) });
    expect(old).toMatch(/You changed this plan text on [^.]*22[^.]*\. Claude used the old text\./);
    expect(old).not.toContain('aria-pressed="true"');
  });

  // task-comments.md section 3.7.
  test("a reason against the fix shows its proof with Fix anyway and Use the reply, and never a reply that agrees with the comment", () => {
    const back = {
      back: "objection",
      backReason: "Another module needs it.",
      objection: { cite: "src/b.ts:4", quote: "use(name);", found: true },
    } as const;
    const buttons = (o: Partial<Thread>, picks: CommentPicks = {}) => buttonsOf({ ...back, ...o }, picks);
    const row = text({ ...back, judgement: "invalid" });
    expect(row).toContain("|Claude found a reason against this fix: Another module needs it.|");
    expect(row).toContain("|src/b.ts:4: “use(name);”|");
    expect(row).not.toContain("Quote not found");
    expect(row).toContain("|Reply draft:|A reply.|");
    expect(text({ ...back, objection: { ...back.objection, found: false } })).toContain("“use(name);”|Quote not found|");
    expect(text({ ...back, objection: { cite: "", quote: "", found: false } })).toContain("|No place given|Quote not found|");
    expect(buttons({ judgement: "invalid" })).toEqual(["Fix anyway", "Use the reply", "Edit", "Discard"]);
    expect(buttons({ judgement: "valid" })).toEqual(["Fix anyway", "Draft reply"]);
    expect(buttons({ judgement: "invalid", draft: draftOf("") })).toEqual(["Fix anyway", "Draft reply"]);
    expect(text({ ...back, judgement: "valid" })).not.toContain("A reply.");
    expect(markup(of(5, "app", { ...back, judgement: "invalid" }), false, { "50:1": "fix" })).not.toContain("A reply.");
  });
});

// docs/plans/review-v2/verdict-talk.md, VT4.
describe("the talk about a verdict in the task", () => {
  const PUSH = { judgement: "invalid", thread: 101, replyTo: 101 } as const;
  const push = draftOf("We keep it.", { kind: "reply", payload: PUSH });
  const basis = { source: "plan", quote: "Keep the old name.", found: true } as const;
  const ROW: Partial<Thread> = { verdict: "invalid", judgement: "invalid", basis, plan: { source: "plan", changedAt: null }, draft: push };
  const waiting = (p: Payload = {}) =>
    draftOf("You are right.", { id: 10, payload: { ...PUSH, judgement: "valid", origin: "discuss", revises: 9, ...p } });
  const PLAN = { quote: "Keep the old name.", now: "Use the new name." };
  const turn = (o: Partial<DiscussTurnDto> = {}): DiscussTurnDto => ({
    run: 60,
    status: "completed",
    message: "Why?",
    answer: "It is wrong.",
    verdict: "revised",
    reason: null,
    revision: null,
    at: 1,
    error: null,
    cites: [],
    notes: [],
    applied: {},
    changed: false,
    ...o,
  });
  const page = (o: Partial<Thread>, m: Opts = {}, picks: CommentPicks = {}) =>
    markup(of(5, "app", { ...ROW, ...o }), false, picks, m)
      .replace(/<[^>]+>/g, "|")
      .replace(/\|+/g, "|");

  test("a push-back that rests on the plan says so before a choice, and offers the question once", () => {
    const LINE = "This push-back rests on the plan. Check it before you choose.";
    expect(page({})).toContain(LINE);
    expect(page({})).toContain("|Ask Claude about this|Is the plan wrong here?|");
    expect(page({}, {}, { "50:1": "reply" })).not.toContain(LINE);
    const free = page({ basis: null, plan: null });
    expect(free).toContain("Ask Claude about this");
    for (const w of [LINE, "Is the plan wrong here?"]) expect(free).not.toContain(w);
    expect(page({}, { turns: [turn({ verdict: "upheld" })] })).not.toContain("Is the plan wrong here?");
  });

  test("a row that takes no talk offers none, and a stopped turn on it offers no Ask again", () => {
    const turns = [turn({ status: "cancelled" })];
    const no = (o: Partial<Thread>, live = true) => {
      const h = page(o, { turns, live });
      for (const w of ["Ask Claude about this", "Is the plan wrong here?", "Ask again"]) expect(h).not.toContain(w);
      return h;
    };
    expect(no({ state: "claude" })).toContain("You cancelled this message.");
    no({}, false);
    no({ draft: draftOf("We keep it.", { payload: { ...PUSH, fix: { id: 1, commit: "c" } } }) });
    no({ draft: { ...push, status: "discarded" }, state: "none" });
    expect(page({}, { turns })).toContain("Ask again");
  });

  test("a closed talk shows its running turn with Log and Cancel, and an open one has its box", () => {
    const turns = [turn({ run: 59, message: "First one" }), turn({ status: "running", verdict: null, answer: null })];
    const shut = page({}, { turns });
    for (const w of ["Claude is reading the code.", "|Log|", "|Cancel|"]) expect(shut).toContain(w);
    expect(shut).not.toContain("First one");
    const open = page({}, { turns, open: ["comment-row-5-101"] });
    expect(open).toContain("First one");
    expect(open).toContain("|Ask|Close|");
  });

  test("a waiting verdict shows the old and the new one, and only its buttons take it", () => {
    const row: Partial<Thread> = { state: "decide", draft: { ...push, revised: waiting() } };
    const h = page(row);
    expect(h).toContain("Claude proposes a new verdict");
    for (const w of ["Not valid", "Valid", "We keep it.", "You are right.", "|Use this verdict|Keep mine|"]) expect(h).toContain(w);
    expect(h).not.toContain("|Fix|Reply|");
    // A colleague wrote after it, so nobody can take it.
    const old = page({ ...row, state: "again" });
    expect(old).toContain("The comment changed. Nothing was applied.");
    expect(old).not.toContain("Use this verdict");
    expect(page({ ...row, state: "claude" })).not.toContain("Use this verdict");
    expect(page(row, { live: false })).not.toContain("Use this verdict");
  });

  test("a waiting plan change shows the old and the new text, and only its buttons take it", () => {
    const h = page({ state: "decide", draft: { ...push, revised: waiting({ plan: PLAN }) } });
    expect(h).toContain("Claude thinks the plan is wrong here.");
    for (const w of ["Keep the old name.", "Use the new name.", "|Change the plan and fix|Keep the plan|"]) expect(h).toContain(w);
    expect(h).not.toContain("Use this verdict");
  });

  test("a plan change says what it replaced in each state, with Undo until Claude has it", () => {
    const change = { id: 3, source: "plan", ...PLAN, undo: true, file: null } as const;
    const o: Partial<Thread> = { change, verdict: "valid", judgement: "valid", basis: null, plan: null };
    const h = page(o);
    expect(h).toContain("|You changed the plan here.|Undo|");
    expect(h).toContain("|The plan said: “Keep the old name.”|What applies now: Use the new name.|");
    expect(h).not.toContain("The plan change stays.");
    expect(page(o, {}, { "50:1": "reply" })).toContain("The plan change stays.");
    const sent = { ...o, change: { ...change, undo: false } };
    expect(page(sent)).not.toContain("|Undo|");
    expect(page({ ...sent, state: "claude" })).toContain("You changed the plan here.");
    expect(page(o, { live: false })).not.toContain("|Undo|");
    const answer = page({ ...o, change: { ...change, source: "answers" } });
    expect(answer).toContain("|You changed your earlier answer here.|Undo|Your answer was: “");
    const own = page({ ...o, change: { ...change, source: "decision", quote: "" } });
    expect(own).toContain("|You decided this point here.|Undo|What applies now: ");
    // Section 4.3: the plan file of the branch.
    expect(h).not.toContain("plan file");
    const file = (f: Partial<NonNullable<NonNullable<Thread["change"]>["file"]>>, more: Partial<Thread> = {}, live = true) =>
      page({ ...o, ...more, change: { ...change, file: { path: null, why: null, push: false, ...f } } }, { live });
    const WAITS = "|Before Claude starts, the app also changes this text in the plan file.|";
    expect(file({})).toContain(WAITS);
    expect(file({}, {}, false)).not.toContain("plan file");
    const path = "specs/K-1/brief.md";
    expect(file({ path })).toContain("|The app changed the plan file too.|");
    expect(file({ path }, { back: "cannot", backReason: "No." })).toContain(
      "|The app changed the plan file too. The change stays, also without this fix. To take it back, tell Claude.|",
    );
    expect(file({ why: "many" })).toContain("|The plan file keeps the old text, because the plan holds this text more than once.|");
  });

  test("a refusal shows in its own row only", () => {
    const error = { row: "comment-row-5-101", text: "Claude started with this change already." };
    expect(markup(of(5, "app", ROW), false, {}, { error })).toMatch(/role="alert"[^>]*>Claude started with this change already/);
    expect(markup(of(5, "app", ROW), false, {}, { error: { ...error, row: "comment-row-5-102" } })).not.toContain(error.text);
  });
});
