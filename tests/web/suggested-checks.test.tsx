// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Settings, suggested checks (docs/plans/review-v2/suggested-checks.md sections 5, 6, and 8): the texts of the states, the lists with open
// edits, the focus target, and the static markup of the block. No DOM.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { CheckSearchDto, CheckSource, MetaDto, RepoCheckDto, RepoChecksDto, RunSlotsDto } from "../../src/shared/dto";
import { checkRows, countsText, type Edit, nextCard, oneLine, searchLine, sourcesText } from "../../src/web/settings/checks-model";

const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { SuggestedChecks } = await import("../../src/web/settings/SuggestedChecks");
if (stub) delete g.document;
console.log(`suggested-checks.test.tsx imported from ${Bun.resolveSync("../../src/web/settings/SuggestedChecks", import.meta.dir)}`);

const zero: CheckSearchDto["counts"] = { toRead: 0, read: 0, unread: 0, threads: 0, prs: 0, covered: 0, found: 0, left: 0 };
const search = (
  state: CheckSearchDto["state"],
  counts: Partial<CheckSearchDto["counts"]> = {},
  o: Partial<CheckSearchDto> = {},
): CheckSearchDto => ({
  state,
  errorKind: null,
  error: null,
  counts: { ...zero, ...counts },
  log: [],
  usage: null,
  startedAt: 1,
  finishedAt: state === "running" ? null : 2,
  ...o,
});
const source = (o: Partial<CheckSource> = {}): CheckSource => ({
  pr: 7,
  comment: 70,
  path: "src/a.ts",
  line: 4,
  state: "missed",
  quote: "Close the file.",
  url: "https://bitbucket.example.test/projects/DEMO/repos/shop/pull-requests/7/overview?commentId=70",
  ...o,
});
const check = (id: number, o: Partial<RepoCheckDto> = {}): RepoCheckDto => ({
  id,
  text: `Check ${id}`,
  why: "",
  sources: [],
  decidedAt: null,
  ...o,
});
const lists = (o: Partial<RepoChecksDto> = {}): RepoChecksDto => ({ search: null, proposed: [], kept: [], dismissed: [], ...o });
const at = (s: CheckSearchDto | null) => searchLine(s, "Claude")?.text;

describe("state of the search (section 5.2)", () => {
  test("running: the list, the comments with their counts, then the run", () => {
    expect(at(search("running"))).toBe("Reading the list of pull requests.");
    expect(at(search("running", { toRead: 50, read: 23 }))).toBe("Reading comments: 23 of 50 pull requests.");
    expect(at(search("running", { toRead: 50, read: 50 }))).toBe("Claude looks for a point that came up twice.");
    // The words for a screen reader do not change with each pull request.
    expect(searchLine(search("running", { toRead: 50, read: 23 }), "Claude")?.spoken).toBe("Reading comments.");
  });
  test("done without a suggestion names the reason", () => {
    expect(at(search("done"))).toBe("No pull request merged in the last 180 days.");
    expect(at(search("done", { toRead: 9, read: 9, threads: 3, prs: 1 }))).toBe(
      "Not enough comments yet: 3 comments in 1 pull request led to a change. A check needs the same point in two.",
    );
    expect(at(search("done", { toRead: 9, read: 9, threads: 1, prs: 1, covered: 4 }))).toEndWith(
      "Claude had shown the point of 4 more already.",
    );
    expect(at(search("done", { toRead: 9, read: 9 }))).toStartWith("Not enough comments yet: no comment led to a change.");
    expect(at(search("done", { toRead: 9, read: 9, threads: 5, prs: 3 }))).toBe("No suggestion. No point came up in two pull requests.");
    expect(at(search("done", { toRead: 9, read: 9, threads: 5, prs: 3, left: 2 }))).toBe(
      "No suggestion. The app left out 2 of Claude's proposals. The run log says why.",
    );
  });
  test("done with suggestions never says No suggestion, also after the user decided on each one", () => {
    expect(at(search("done", { toRead: 9, read: 9, unread: 1, threads: 5, prs: 3, found: 2, left: 1 }))).toBe(
      "The search found 2 suggestions. The app left out 1 more. The run log says why. The app could not read 1 pull request.",
    );
  });
  test("stopped, failed, and the usage limit", () => {
    expect(at(search("stopped"))).toBe("You stopped the search.");
    const restart = search("failed", {}, { error: "The app restarted during the search. Start it again." });
    expect(searchLine(restart, "Claude")).toMatchObject({
      text: "The search for checks failed. The app restarted during the search. Start it again.",
      failed: true,
    });
    expect(at(search("failed", {}, { errorKind: "usage_limit", error: "Limit until 15:00." }))).toContain("Claude: Limit until 15:00.");
    expect(at(null)).toBeUndefined();
  });
});

describe("one check", () => {
  test("the line of the comments counts the pull requests and what the reviews missed", () => {
    expect(sourcesText([source(), source({ pr: 8, state: "unknown" }), source({ pr: 8, comment: 71, state: "unknown" })], "Claude")).toBe(
      "3 comments in 2 pull requests. Claude missed 1 of them. Not known for 2: this app has no finished review that shows it.",
    );
    expect(sourcesText([source(), source({ pr: 8 })], "Claude")).toEndWith("Claude missed the point each time.");
    expect(sourcesText([source({ state: "unknown" })], "Claude")).toEndWith(
      "Not known if Claude missed the point: this app has no finished review that shows it.",
    );
  });
  test("the counts of a kept check, and the line of a weak one", () => {
    const now = new Date(2026, 5, 1).getTime();
    const since = new Date(2026, 0, 3).getTime();
    const c = (o: object) => countsText({ reviews: 14, since, found: 3, posted: 2, discarded: 1, ...o }, now);
    expect(c({}).line).toMatch(/^In 14 reviews since .*3.*: 3 findings, 2 posted, 1 discarded\.$/);
    expect(c({}).weak).toBeNull();
    expect(c({ found: 0, posted: 0, discarded: 0 })).toMatchObject({ weak: null });
    expect(c({ reviews: 20, found: 0, posted: 0, discarded: 0 }).weak).toBe("No finding in 20 reviews.");
    expect(c({ posted: 0, discarded: 3 }).weak).toBe("You posted none of its 3 findings.");
    expect(c({ found: 1, posted: 0, discarded: 1 }).weak).toBe("You did not post its finding.");
    // A finding that waits for the click of the user says nothing about the check.
    expect(c({ posted: 0, discarded: 2 }).weak).toBeNull();
  });
  test("a pasted line break becomes a space", () => expect(oneLine("a\r\nb\tc")).toBe("a b c"));
});

describe("an open edit", () => {
  const edit = (id: number, o: Partial<Edit> = {}): Edit => ({ check: check(id), group: "proposed", at: 1, text: "mine", ...o });
  const ids = (dto: RepoChecksDto, edits: Edit[]) => checkRows(dto, edits).proposed.map((r) => [r.check.id, r.gone]);
  test("stays in its place when a new search takes its suggestion away", () => {
    expect(ids(lists({ proposed: [check(11), check(12)] }), [edit(2)])).toEqual([
      [11, false],
      [2, true],
      [12, false],
    ]);
    expect(ids(lists(), [edit(2)])).toEqual([[2, true]]);
  });
  test("stays in its list when another tab dismissed the suggestion, and shows once", () => {
    const rows = checkRows(lists({ proposed: [check(1)], dismissed: [check(2)] }), [edit(2)]);
    expect(rows.proposed.map((r) => [r.check.id, r.gone])).toEqual([
      [1, false],
      [2, false],
    ]);
    expect(rows.dismissed).toEqual([]);
  });
  test("a check of the list keeps the place of the server", () => {
    expect(ids(lists({ proposed: [check(2), check(3)] }), [edit(2)])).toEqual([
      [2, false],
      [3, false],
    ]);
  });
});

test("the focus goes to the next card, else to the one before, else to none", () => {
  expect(nextCard([1, 2, 3], 2, [1, 3])).toBe(3);
  expect(nextCard([1, 2, 3], 3, [1, 2])).toBe(2);
  expect(nextCard([1, 2, 3], 1, [3])).toBe(3);
  expect(nextCard([1], 1, [])).toBeNull();
  expect(nextCard([1, 2], 1, [8, 9])).toBeNull();
});

describe("the block", () => {
  const repo = { project: "DEMO", repo: "shop" };
  const noSlots: RunSlotsDto = { limit: 1, running: [], questions: { limit: 2, running: [] }, stops: 0 };
  const html = (dto: RepoChecksDto | null, slots: RunSlotsDto = noSlots) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["meta"], { forge: { name: "Bitbucket" }, runner: { short: "Claude" } } as unknown as MetaDto);
    if (dto) qc.setQueryData(["checks", "DEMO", "shop"], dto, { updatedAt: 1 });
    qc.setQueryData(["runs", "slots"], slots, { updatedAt: 2 });
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <SuggestedChecks r={repo} id="x" open />
      </QueryClientProvider>,
    );
  };
  const words = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
  // The names of the buttons, and if each one is on.
  const buttons = (h: string) =>
    [...h.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(
      (m) => `${/aria-disabled="true"/.test(m[1] ?? "") ? "off: " : ""}${words(m[2] ?? "")}`,
    );

  test("before the first search: what it does, what it costs, and one button", () => {
    const h = html(lists());
    expect(buttons(h)).toEqual(["Suggest checks for DEMO/shop"]);
    for (const t of ["uses some of your Claude limit", "only reads from Bitbucket", "next reviews and task builds of this repository"])
      expect(words(h)).toContain(t);
  });
  test("a search that waits shows the line of the waiting list and Cancel", () => {
    const h = html(lists(), {
      ...noSlots,
      running: [{ run: 5, pr: 1, kind: "review" }],
      queue: {
        waiting: [
          { id: 1, pr: 2, kind: "review", at: 1 },
          { id: 2, pr: null, repo: { project: "demo", repo: "Shop" }, kind: "checks", at: 2 },
          { id: 3, pr: null, repo: { project: "DEMO", repo: "other" }, kind: "checks", at: 3 },
        ],
        left: [],
      },
    });
    expect(words(h)).toContain(
      "The search for checks waits, place 2 of 3. It starts when a run ends. Claude runs 1 run at once, your limit.",
    );
    expect(buttons(h)).toEqual(["Cancel the search for checks of DEMO/shop"]);
  });
  test("full slots: the button stays on and says when the search starts", () => {
    const h = html(lists(), { ...noSlots, running: [{ run: 5, pr: 1, kind: "review" }] });
    expect(buttons(h)).toEqual(["Suggest checks for DEMO/shop"]);
    expect(words(h)).toContain("Claude runs 1 run at once, your limit. Your search for checks starts when a run ends.");
  });
  test("a search that did not start stays with its reason and OK", () => {
    const h = html(lists(), {
      ...noSlots,
      queue: { waiting: [], left: [{ id: 4, pr: null, repo, kind: "checks", why: "your Claude usage limit is reached." }] },
    });
    expect(words(h)).toContain("The search for checks did not start: your Claude usage limit is reached.");
    expect(buttons(h)).toEqual(["Suggest checks for DEMO/shop", "OK"]);
  });
  test("a run slot newer than the checks means that the search starts, and the older suggestions stay", () => {
    const h = html(lists({ search: search("stopped"), proposed: [check(1)] }), {
      ...noSlots,
      running: [{ run: 0, pr: null, repo, kind: "checks" }],
    });
    expect(words(h)).toContain("Reading the list of pull requests.");
    expect(buttons(h)).toEqual([
      "Stop the search for checks of DEMO/shop",
      "Keep suggestion 1",
      "Edit suggestion 1",
      "Dismiss suggestion 1",
    ]);
  });
  test("a failed search shows its text and Search again", () => {
    const h = html(lists({ search: search("failed", {}, { error: "You changed the Bitbucket account, so the search ended." }) }));
    expect(words(h)).toContain("You changed the Bitbucket account, so the search ended.");
    expect(buttons(h)).toEqual(["Search again for DEMO/shop"]);
  });
  test("the quote of a colleague is plain text, and a source without a link is text", () => {
    const quote = "Use **bold** <img src=x onerror=alert(1)> [a](https://evil.example.test)";
    const h = html(lists({ proposed: [check(1, { sources: [source({ quote }), source({ comment: 71, url: null, line: 0 })] })] }));
    expect(h).not.toContain("<img");
    expect(h).not.toContain("<strong>");
    expect(h).toContain("Use **bold** &lt;img");
    expect([...h.matchAll(/<a /g)]).toHaveLength(1);
    expect(h).toContain('href="https://bitbucket.example.test/projects/DEMO/repos/shop/pull-requests/7/overview?commentId=70"');
    expect(html(lists({ proposed: [check(1, { sources: [source({ url: "javascript:alert(1)" })] })] }))).not.toContain("<a ");
  });
  test("10 kept checks: the page says so, and only Keep is off", () => {
    const kept = Array.from({ length: 10 }, (_, i) => check(20 + i, { decidedAt: 1 }));
    const h = html(lists({ proposed: [check(1)], kept }));
    expect(words(h)).toContain("This repository has 10 checks, the most it can have. Remove one before you keep another.");
    expect(words(h)).toContain("Checks in use (10 of 10)");
    expect(buttons(h).filter((b) => b.startsWith("off"))).toEqual(["off: Keep suggestion 1"]);
    expect(buttons(h)).toContain("Edit check 10");
    expect(buttons(h)).toContain("Remove check 10");
    expect(words(html(lists({ proposed: [check(1)], kept: kept.slice(1) })))).not.toContain("the most it can have");
  });
  test("a dismissed check can come back", () => {
    expect(buttons(html(lists({ dismissed: [check(1, { decidedAt: 1 })] })))).toEqual([
      "Suggest checks for DEMO/shop",
      "Keep dismissed check 1",
      "Edit dismissed check 1",
    ]);
  });
});
