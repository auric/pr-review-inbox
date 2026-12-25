// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The hint on your own PR that Claude never reviewed (docs/plans/review-v2/review-queue.md D16 and T15). Static markup.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { BriefDto, MetaDto, PrRow, RunDto } from "../../src/shared/dto";
import type { ThreadModel } from "../../src/web/pr/threads";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { ReviewHint, hintDue, hintProfile, hintText } = await import("../../src/web/review/ReviewNote");
if (stub) delete g.document;

console.log(`review-hint.test.tsx imported from ${Bun.resolveSync("../../src/web/review/ReviewNote", import.meta.dir)}`);

const FIRST = { kind: "review", taskReviewed: false } as const;
const pr = (o: Partial<PrRow> = {}) =>
  ({
    id: 7,
    role: "AUTHOR",
    archivedAt: null,
    followed: true,
    onDashboard: true,
    reviewers: [],
    toReview: FIRST,
    ...o,
  }) as unknown as PrRow;
const run = (o: Partial<RunDto>) => ({ kind: "review", status: "completed", summary: null, profile: "general", ...o }) as unknown as RunDto;
const summary = {} as RunDto["summary"];
const profile = (id: string, explain = false) => ({ id, name: id.toUpperCase(), explain }) as unknown as MetaDto["profiles"][number];
const ALL = [profile("explain", true), profile("general"), profile("security")];
const brief = (o: Partial<BriefDto> = {}) => ({ profile: "general", note: "", updatedAt: null, ...o }) as BriefDto;
const thread = (me: boolean, deleted = false) => ({ msgs: [{ who: { me }, deleted }] }) as unknown as ThreadModel;

describe("hintDue", () => {
  const cases: [string, PrRow, RunDto[] | undefined, boolean][] = [
    ["own PR, runs still load", pr(), undefined, true],
    ["own PR without a run", pr(), [], true],
    ["a failed review", pr(), [run({ status: "failed" })], true],
    ["an Explain result", pr(), [run({ profile: "explain", summary })], true],
    ["a running Ask", pr(), [run({ kind: "ask", status: "running" })], true],
    ["a running review", pr(), [run({ status: "running" })], false],
    ["a result before the PR refetches", pr(), [run({ summary })], false],
    ["the PR of another person", pr({ role: "REVIEWER" }), [], false],
    ["nothing to review", pr({ toReview: null }), [], false],
    ["new commits after a review", pr({ toReview: { kind: "rereview", taskReviewed: false } }), [], false],
    ["its task reviewed this commit", pr({ toReview: { kind: "review", taskReviewed: true } }), [], false],
    ["archived", pr({ archivedAt: 1 }), [], false],
  ];
  test.each(cases)("%s", (_, p, runs, want) => expect(hintDue(p, runs)).toBe(want));
});

test("hintText: a comment or a status of another person changes the text", () => {
  const before = "Review it before your colleagues do.";
  const after = "Claude has not reviewed this pull request.";
  const who = (status: string) => ({ reviewers: [{ status }] }) as unknown as PrRow;
  expect(hintText("Claude", who("UNAPPROVED"), [])).toBe(before);
  expect(hintText("Claude", who("UNAPPROVED"), [thread(true), thread(false, true)])).toBe(before);
  expect(hintText("Claude", who("UNAPPROVED"), [thread(false)])).toBe(after);
  expect(hintText("Claude", who("APPROVED"), [])).toBe(after);
});

test("hintProfile: the profile of the brief, else the last used one, never an Explain profile", () => {
  expect(hintProfile(brief(), null, ALL)?.id).toBe("general");
  expect(hintProfile(brief(), "security", ALL)?.id).toBe("security");
  expect(hintProfile(brief({ updatedAt: 1 }), "security", ALL)?.id).toBe("general");
  expect(hintProfile(brief(), "explain", ALL)?.id).toBe("general");
  expect(hintProfile(brief({ updatedAt: 1, profile: "gone" }), null, ALL)?.id).toBe("general");
});

describe("ReviewHint", () => {
  const html = (b: BriefDto | undefined, profiles = ALL, starting = false, refusal: string | null = null) =>
    renderToStaticMarkup(
      <ReviewHint
        pr={pr()}
        meta={{ runner: { short: "Claude" }, profiles } as unknown as MetaDto}
        runs={[]}
        threads={[]}
        brief={b}
        starting={starting}
        refusal={refusal}
        onStart={() => {}}
        onDismissed={() => {}}
      />,
    );
  test("it names the profile and offers both buttons", () => {
    const text = html(brief())
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    expect(text).toBe("Review it before your colleagues do. Profile: GENERAL. Review now Dismiss for this pull request");
    expect(html(brief())).not.toContain('aria-disabled="true"');
  });
  test("the reason of a refused start stays at Review now, and the button names it", () => {
    const h = html(brief(), ALL, false, "The review did not start: The disk is full.");
    expect(h).toContain('role="alert" id="hint-refusal"');
    expect(h).toContain("The review did not start: The disk is full.");
    expect(h).toContain('aria-describedby="hint-refusal"');
    expect(html(brief())).not.toContain("hint-refusal");
  });
  test("while the brief loads or a review starts, it keeps its place and Review now is off", () => {
    expect(html(undefined)).toMatch(/Profile: (<!-- -->)?…/);
    expect(html(undefined)).toContain('aria-disabled="true"');
    expect(html(brief(), ALL, true)).toContain('aria-disabled="true"');
  });
  test("without a review profile it does not show", () => expect(html(brief(), [profile("explain", true)])).toBe(""));
});
