// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/build-record.md section 6 (BR3): the verdict word, the proof state, and the basis of each sorted comment on the
// Task view. One element tree per case.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PartCommentsDto, ReviewItemDto } from "../../src/shared/dto";
import { VERDICT, VERDICTS } from "../../src/shared/outcome";
import type { CommentPicks } from "../../src/web/tasks/model";

// src/web/api.ts reads the session token of the page at import.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { CommentGroups } = await import("../../src/web/tasks/CommentGroups");
if (stub) delete g.document;

console.log(`comment-groups.test.tsx imported from ${Bun.resolveSync("../../src/web/tasks/CommentGroups", import.meta.dir)}`);

type Thread = PartCommentsDto["groups"][number]["threads"][number];
const draftOf = (body: string) => ({ body, status: "new" }) as ReviewItemDto;
const OLD: Thread = {
  thread: 101,
  state: "choose",
  back: null,
  backReason: null,
  objection: null,
  comment: null,
  place: "src/a.ts:3",
  judgement: null,
  verdict: null,
  proof: null,
  at: null,
  basis: null,
  plan: null,
  draft: draftOf("A reply."),
};
const of = (pr: number, repo: string, o: Partial<Thread> = {}): PartCommentsDto => ({
  pr,
  project: "PROJ",
  repo,
  prId: 7,
  sort: null,
  accepted: 0,
  fresh: [],
  groups: [{ key: `${pr * 10}:1`, n: 1, threads: [{ ...OLD, ...o }] }],
});
const markup = (c: PartCommentsDto, named: boolean, picks: CommentPicks = {}) =>
  renderToStaticMarkup(
    <CommentGroups of={c} named={named} runner="Claude" picks={picks} onPick={() => {}} onDraft={() => {}} disabled={false} />,
  );
// The text of the row without its tags.
const text = (o: Partial<Thread>) =>
  markup(of(5, "app", o), false)
    .replace(/^.*<li data-thread="101"/s, "<li")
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
    expect(text({ verdict: "valid", judgement: "valid" })).toBe("|src/a.ts:3|Valid|Reply draft:|A reply.|");
    expect(text({ judgement: "settled" })).toBe("|src/a.ts:3|Settled|Reply draft:|A reply.|");
    expect(text({})).toBe("|src/a.ts:3|Reply draft:|A reply.|");
  });

  // The user picks Fix, Push back, or Reply only for the comment, so the comment comes before the draft. Its text is no markup.
  test("the author and the comment come first, and the draft of the run has its label", () => {
    const comment = { author: "Alex Smith", text: "Rename <b>it</b>." };
    expect(text({ comment, verdict: "valid" })).toBe("|Alex Smith|src/a.ts:3|Rename &lt;b&gt;it&lt;/b&gt;.|Valid|Reply draft:|A reply.|");
    expect(text({ comment, draft: draftOf("") })).toBe("|Alex Smith|src/a.ts:3|Rename &lt;b&gt;it&lt;/b&gt;.|");
  });

  test("a thread that came back says why, and a final reply is no group", () => {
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
    for (const state of ["ready", "claude"] as const) expect(text({ state })).not.toContain("A reply.");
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
    const buttons = (o: Partial<Thread>, picks: CommentPicks = {}) =>
      [...markup(of(5, "app", { ...back, ...o }), false, picks).matchAll(/<button[^>]*>([^<]*)</g)].map((m) => m[1]);
    const row = text({ ...back, judgement: "invalid" });
    expect(row).toContain("|Claude found a reason against this fix: Another module needs it.|");
    expect(row).toContain("|src/b.ts:4: “use(name);”|");
    expect(row).not.toContain("Quote not found");
    expect(row).toContain("|Reply draft:|A reply.|");
    expect(text({ ...back, objection: { ...back.objection, found: false } })).toContain("“use(name);”|Quote not found|");
    expect(text({ ...back, objection: { cite: "", quote: "", found: false } })).toContain("|No place given|Quote not found|");
    expect(buttons({ judgement: "invalid" })).toEqual(["Fix anyway", "Use the reply"]);
    expect(buttons({ judgement: "valid" })).toEqual(["Fix anyway", "Draft reply"]);
    expect(buttons({ judgement: "invalid", draft: draftOf("") })).toEqual(["Fix anyway", "Draft reply"]);
    expect(text({ ...back, judgement: "valid" })).not.toContain("A reply.");
    expect(markup(of(5, "app", { ...back, judgement: "invalid" }), false, { "50:1": "fix" })).not.toContain("A reply.");
  });
});
