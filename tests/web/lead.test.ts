// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ui-polish-design.md section 3: the one main button of the PR header. One case for each row of the state table.
import { describe, expect, test } from "bun:test";
import type { ReviewItemDto, RunSummary } from "../../src/shared/dto";
import { undecided } from "../../src/shared/outcome";
import { type Lead, type LeadInput, leadAttrs, leadOf } from "../../src/web/pr/lead";
import { draftGroups } from "../../src/web/review/model";

console.log(`lead.test.ts imported from ${Bun.resolveSync("../../src/web/pr/lead", import.meta.dir)}`);

const NOTHING: LeadInput = { open: 0, posts: 0, reviewing: false, own: false, edits: false, need: 0, rereview: false };
const own = { own: true };

const ROWS: [row: string, input: Partial<LeadInput>, lead: Lead][] = [
  ["No review yet, another author", {}, "review"],
  ["No review yet, your own, comments wait", { ...own, need: 2 }, "judge"],
  ["No review yet, drafts of Explain, Ask, or replies", { open: 3 }, "check"],
  ["Review runs", { reviewing: true }, "none"],
  ["Review runs, your own, comments and edits wait", { ...own, reviewing: true, need: 2, edits: true }, "none"],
  ["Review runs, open drafts", { reviewing: true, open: 1, posts: 1 }, "check"],
  ["Review runs, accepted drafts", { reviewing: true, posts: 1 }, "post"],
  ["Done, open drafts", { open: 4 }, "check"],
  ["Done, open and accepted drafts", { open: 4, posts: 2 }, "check"],
  ["Done, accepted drafts only", { posts: 2 }, "post"],
  ["Done, nothing waits, another author", {}, "review"],
  ["Done, new commits", { rereview: true }, "rereview"],
  ["Done, new commits, open drafts", { rereview: true, open: 1 }, "check"],
  ["Failed, limit, or cancelled", {}, "review"],
  ["Failed, an earlier result, new commits", { rereview: true }, "rereview"],
  ["Failed, open drafts of an earlier run", { open: 2 }, "check"],
  ["Failed, accepted drafts of an earlier run", { posts: 2 }, "post"],
  // The post plan has no post. The blocked drafts are not in the input, so they never make Post the lead.
  ["Only blocked drafts", { posts: 0 }, "review"],
  ["Only blocked drafts, new commits", { posts: 0, rereview: true }, "rereview"],
  ["Reply drafts open", { open: 2 }, "check"],
  // Draft replies N and the strip name these threads. They are not in the input.
  ["Threads wait for a reply without a draft", {}, "review"],
  ["Proposed edits", { ...own, edits: true, need: 1 }, "apply"],
  ["Proposed edits, open drafts", { ...own, edits: true, open: 1 }, "check"],
  ["Proposed edits, accepted drafts", { ...own, edits: true, posts: 1 }, "post"],
  ["Judge or fix run works, comments wait", { ...own, need: 1 }, "judge"],
  ["Judge or fix run works, no comment waits", own, "review"],
  ["Your own, comments wait, new commits", { ...own, need: 1, rereview: true }, "judge"],
  // The runner state and the state of the pull request are not in the input: the note and the server decide what a click can do.
  ["Runner not ready", {}, "review"],
  ["Runner not ready, open drafts", { open: 1 }, "check"],
  ["Runner not ready, accepted drafts", { posts: 1 }, "post"],
  ["The post plan does not load", { posts: 0, open: 0 }, "review"],
  ["A post failed", { posts: 1 }, "post"],
  ["Merged, declined, or archived", { open: 1 }, "check"],
];

describe("leadOf", () => {
  test.each(ROWS)("%s", (_, input, lead) => {
    expect(leadOf({ ...NOTHING, ...input })).toBe(lead);
  });

  test("the edits and the comments of another author's pull request never lead", () => {
    expect(leadOf({ ...NOTHING, edits: true, need: 3 })).toBe("review");
  });
});

describe("leadAttrs", () => {
  const all: Lead[] = ["check", "post", "none", "apply", "judge", "rereview", "review"];

  test("only the lead is filled and has the mark", () => {
    for (const lead of all) {
      const marked = all.filter((id) => id !== "none" && leadAttrs(id, lead, true)["data-pr-primary"] !== undefined);
      expect(marked).toEqual(lead === "none" ? [] : [lead]);
      for (const id of all) if (id !== "none") expect(leadAttrs(id, lead, true).variant).toBe(id === lead ? "default" : "outline");
    }
  });

  test("while the confirm is open, the lead keeps its mark and is an outline button", () => {
    expect(leadAttrs("post", "post", false)).toEqual({ variant: "outline", "data-pr-primary": "post" });
  });
});

describe("undecided: the drafts that Check N drafts counts", () => {
  const item = (o: Partial<ReviewItemDto>): ReviewItemDto =>
    ({ id: 1, kind: "question", status: "new", body: "B", payload: {}, ...o }) as ReviewItemDto;
  const reply = (payload: object, o: Partial<ReviewItemDto> = {}) =>
    item({ kind: "reply", payload: { thread: 7, replyTo: 9, reason: "r", ...payload } as ReviewItemDto["payload"], ...o });

  test("only the status new counts", () => {
    expect((["new", "accepted", "discarded", "posted"] as const).filter((status) => undecided(item({ status })))).toEqual(["new"]);
    expect(undecided(reply({}))).toBe(true);
    expect(undecided(reply({}, { status: "accepted" }))).toBe(false);
  });

  // The card "No reply needed" has no Accept and no Discard, so a count of it would never go away.
  test("a thread that needs no reply does not count, and a proposed resolve without a text does", () => {
    expect(undecided(reply({ action: "none" }, { body: "" }))).toBe(false);
    expect(undecided(reply({ resolve: true }, { body: "" }))).toBe(true);
  });

  test("the folds More and Pre-existing do not count", () => {
    const finding = (id: number, p: object) =>
      item({
        id,
        kind: "finding",
        payload: { category: "logic", severity: "major", title: "T", ...p } as unknown as ReviewItemDto["payload"],
      });
    const summary = { volume: "quiet", verify: {} } as unknown as RunSummary;
    const g = draftGroups(
      [
        finding(1, { severity: "blocker", verify: { verdict: "confirmed" } }),
        finding(2, { severity: "nit" }),
        finding(3, { preexisting: true }),
      ],
      summary,
    );
    expect([g.fold.length, g.preexisting.length]).toEqual([1, 1]);
    expect(g.main.filter(undecided).map((d) => d.id)).toEqual([1]);
  });
});
