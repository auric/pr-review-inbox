// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Plan r2 UI-DIFF: the pure diff viewer rules. Thread and draft placement, the gap rows, and the focus targets.
import { describe, expect, test } from "bun:test";
import { parseDiff } from "../../src/server/review/diffmap";
import type { CommentDto, ReviewItemDto } from "../../src/shared/dto";
import { commentLines } from "../../src/shared/types";
import {
  DRAFT_OUTSIDE,
  draftItem,
  fileOf,
  hidden,
  type Item,
  nextFixed,
  OLD_LINE,
  offId,
  olderHead,
  outsideText,
  place,
  rangeItem,
  rowId,
  THREAD_OUTDATED,
  targetOf,
  threadItem,
  threadSpot,
  UNCHANGED,
} from "../../src/web/diff/model";
import { activities, findComment } from "../support/scenarios";

// Gate v3 U4 (activities-v3-after-write.json, comment 1000005): the CONTEXT anchor line 7 is the row source 7, destination 9.
const DIFF = [
  "diff --git a/sample1.md b/sample1.md",
  "--- a/sample1.md",
  "+++ b/sample1.md",
  "@@ -4,7 +4,9 @@",
  " line 4",
  " line 5",
  "+added 6",
  "+added 7",
  " line 6",
  " line 7",
  " line 8",
  "-line 9",
  "+changed 11",
  " line 10",
  "@@ -20,2 +22,2 @@",
  " line 20",
  "-line 21",
  "+changed 23",
  "",
].join("\n");
const rows = parseDiff(DIFF)[0]?.rows ?? [];
const at = (side: "old" | "new", n: number) => rows.findIndex((r) => r.kind !== (side === "new" ? "del" : "add") && r[side] === n);

const root = (anchor: unknown, excerpt?: CommentDto["excerpt"]) => ({ id: 5, root: { anchor, excerpt } });
const U4 = { path: "sample1.md", line: 7, lineType: "CONTEXT", fileType: "TO", diffType: "COMMIT", orphaned: false };

const draft = (o: Partial<ReviewItemDto> = {}, anchor: Partial<NonNullable<ReviewItemDto["anchor"]>> = {}): ReviewItemDto => ({
  id: 40,
  run: 3,
  kind: "finding",
  body: "Take the lock once, before the loop.",
  payload: {} as ReviewItemDto["payload"],
  anchor: { state: "exact", path: "sample1.md", oldPath: null, line: 6, lineEnd: 7, excerpt: [], side: "new", ...anchor },
  status: "new",
  revision: 1,
  edited: false,
  ...o,
});

describe("thread lines", () => {
  test("the excerpt hit wins; a ctx hit counts on the fileType side", () => {
    expect(threadSpot({ anchor: U4, excerpt: [{ n: 9, kind: "ctx", text: "line 7", hit: true }] })).toMatchObject({ side: "new", line: 9 });
    expect(threadSpot({ anchor: { ...U4, fileType: "FROM" }, excerpt: [{ n: 7, kind: "ctx", text: "line 7", hit: true }] })).toMatchObject({
      side: "old",
      line: 7,
    });
    expect(threadSpot({ anchor: U4, excerpt: [{ n: 9, kind: "del", text: "line 9", hit: true }] })).toMatchObject({ side: "old", line: 9 });
    expect(threadSpot({ anchor: U4, excerpt: [{ n: 6, kind: "add", text: "added 6", hit: true }] })).toMatchObject({
      side: "new",
      line: 6,
    });
  });

  test("without an excerpt, CONTEXT and REMOVED anchors count on the old side (Gate v3 U4)", () => {
    expect(threadSpot({ anchor: U4 })).toMatchObject({ side: "old", line: 7 });
    expect(threadSpot({ anchor: { ...U4, lineType: "REMOVED", line: 9 } })).toMatchObject({ side: "old", line: 9 });
    expect(threadSpot({ anchor: { ...U4, lineType: "ADDED", line: 6 } })).toMatchObject({ side: "new", line: 6 });
    // The excerpt and the anchor name the same row: source 7, destination 9.
    const viaAnchor = place(rows, true, [threadItem(root(U4)) as Item]);
    const viaExcerpt = place(rows, true, [threadItem(root(U4, [{ n: 9, kind: "ctx", text: "line 7", hit: true }])) as Item]);
    expect([...viaAnchor.at.keys()]).toEqual([at("old", 7)]);
    expect([...viaExcerpt.at.keys()]).toEqual([at("old", 7)]);
    expect(rows[at("old", 7)]).toMatchObject({ kind: "ctx", old: 7, new: 9 });
  });

  test("a general comment has no item; an orphaned or whole-file comment goes to the list", () => {
    expect(threadItem(root(null))).toBeNull();
    const p = place(rows, true, [
      threadItem(root({ ...U4, orphaned: true })) as Item,
      threadItem({ id: 6, root: { anchor: { path: "sample1.md" } } }) as Item,
    ]);
    expect(p.at.size).toBe(0);
    expect(p.off).toEqual([
      { kind: "thread", id: 5, why: THREAD_OUTDATED },
      { kind: "thread", id: 6, why: "A comment on the whole file." },
    ]);
  });

  test("a line without a row goes to the list; the reason depends on the loaded pages", () => {
    const item = threadItem(root({ ...U4, lineType: "ADDED", line: 15 })) as Item;
    expect(place(rows, true, [item]).off[0]?.why).toBe("Line 15 is not in the diff.");
    expect(place(rows, false, [item]).off[0]?.why).toBe("Line 15 is not in the lines shown.");
  });
});

describe("range threads (Gate A U2)", () => {
  const U2 = findComment(activities("activities-u2-range.json"), 1000001).anchor as Record<string, unknown>;
  const span = (dstSpanStart: number, dstSpanEnd: number) => ({ srcSpanStart: 4, srcSpanEnd: 7, dstSpanStart, dstSpanEnd });

  test("a range spot is dstSpanStart to dstSpanEnd on the new side, before any excerpt hit", () => {
    const hit = [{ n: 12, kind: "ctx" as const, text: "x", hit: true }];
    expect(threadSpot({ anchor: U2, excerpt: hit })).toEqual({ path: "sample1.md", side: "new", line: 3, lineEnd: 12, orphaned: false });
  });

  // Rule: a REMOVED end line, or a span without new-side lines (0, absent, or reversed), places the end line alone.
  test("a range without new-side lines falls back to the end line", () => {
    const end = { side: "old", line: 10, lineEnd: 10 };
    expect(threadSpot({ anchor: { ...U2, multilineSpan: span(0, 0) } })).toMatchObject(end);
    expect(threadSpot({ anchor: { ...U2, multilineSpan: span(9, 8) } })).toMatchObject(end);
    expect(threadSpot({ anchor: { ...U2, multilineSpan: { srcSpanStart: 3, srcSpanEnd: 10 } } })).toMatchObject(end);
    expect(threadSpot({ anchor: { ...U2, lineType: "REMOVED", multilineSpan: span(6, 9) } })).toMatchObject(end);
    expect(commentLines({ anchor: { ...U2, multilineSpan: span(0, 0) } })).toEqual({ line: 10, lineEnd: 10 });
  });

  test("the diff marks each line of the range and focuses its first line", () => {
    const item = threadItem(root({ ...U2, multilineSpan: span(6, 9) })) as Item;
    const p = place(rows, true, [item]);
    expect([...p.marked].sort((a, b) => a - b)).toEqual([at("new", 6), at("new", 7), at("new", 8), at("new", 9)]);
    expect([...p.at.keys()]).toEqual([at("new", 9)]);
    const first = rows[at("new", 6)];
    expect(first && targetOf(0, rows, p, item.card)).toBe(first ? rowId(0, first) : null);
  });

  test("an orphaned range stays off the diff", () => {
    const u12 = findComment(activities("activities-u12-orphaned-range.json"), 1000001).anchor;
    expect(place(rows, true, [threadItem(root(u12)) as Item]).off).toEqual([{ kind: "thread", id: 5, why: THREAD_OUTDATED }]);
  });
});

describe("draft lines", () => {
  test("a range marks its rows and puts the card after the last one", () => {
    const p = place(rows, true, [draftItem(draft(), "h1", "h1") as Item]);
    expect([...p.marked].sort()).toEqual([at("new", 6), at("new", 7)]);
    expect([...p.at.keys()]).toEqual([at("new", 7)]);
    expect(targetOf(0, rows, p, { kind: "draft", id: 40 })).toBe("dl-0-n6");
  });

  test("an old-side draft sits on the removed row", () => {
    const p = place(rows, true, [draftItem(draft({}, { side: "old", line: 9, lineEnd: 9 }), "h1", "h1") as Item]);
    expect([...p.at.keys()]).toEqual([at("old", 9)]);
    expect(targetOf(0, rows, p, { kind: "draft", id: 40 })).toBe("dl-0-o9");
  });

  test("outside, older head, discarded, and anchorless drafts", () => {
    const outside = draftItem(draft({}, { state: "outside" }), "h1", "h1") as Item;
    const older = draftItem(draft({ id: 41 }), "a".repeat(40), "b".repeat(40)) as Item;
    const p = place(rows, true, [outside, older]);
    expect(p.off).toEqual([
      { kind: "draft", id: 40, why: DRAFT_OUTSIDE },
      { kind: "draft", id: 41, why: olderHead("a".repeat(40)) },
    ]);
    expect(olderHead("a".repeat(40))).toContain("aaaaaaa.");
    expect(targetOf(2, rows, p, { kind: "draft", id: 41 })).toBe(offId(2, { kind: "draft", id: 41 }));
    expect(draftItem(draft({ status: "discarded" }), "h1", "h1")).toBeNull();
    expect(draftItem(draft({ anchor: null }), "h1", "h1")).toBeNull();
  });
});

// docs/plans/diff-since-review.md sections 3 and 5.
describe("since your review", () => {
  const HEAD = "a".repeat(40);
  const TREE = "c".repeat(40);
  const self = { head: HEAD, base: HEAD };
  const added = (line: number, o: object = {}) => threadItem(root({ ...U4, lineType: "ADDED", line, ...o })) as Item;
  const put = (it: Item, r = self, complete = true) => place(rows, complete, [rangeItem(it, r)]);

  test("a new-side comment keeps its line; without a row it says that the line did not change", () => {
    expect([...put(added(6)).at.keys()]).toEqual([at("new", 6)]);
    expect(put(added(15)).off[0]?.why).toBe(UNCHANGED);
    // The line can be on a page that is not loaded.
    expect(put(added(15), self, false).off[0]?.why).toBe("Line 15 is not in the lines shown.");
  });

  test("an old-side line number never names a row, because the old side is another version", () => {
    const p = put(threadItem(root(U4)) as Item);
    expect(p.at.size).toBe(0);
    expect(p.off).toEqual([{ kind: "thread", id: 5, why: OLD_LINE }]);
    const old = draftItem(draft({}, { side: "old", line: 9, lineEnd: 9 }), "h1", "h1") as Item;
    expect(put(old).off[0]?.why).toBe(OLD_LINE);
  });

  test("an outdated comment made on the reviewed commit sits on its old line, only when that commit is the left side", () => {
    // Line 9 of the reviewed commit is the removed row. New line 9 is another row.
    const made = added(9, { orphaned: true, toHash: HEAD });
    expect([...put(made).at.keys()]).toEqual([at("old", 9)]);
    expect(put(made, { head: HEAD, base: TREE }).off[0]?.why).toBe(THREAD_OUTDATED);
    expect(put(added(9, { orphaned: true, toHash: TREE })).off[0]?.why).toBe(THREAD_OUTDATED);
    expect(put(added(9, { orphaned: true })).off[0]?.why).toBe(THREAD_OUTDATED);
    // An old line of an outdated comment counts in the merge base of that time.
    expect(put(added(9, { orphaned: true, toHash: HEAD, lineType: "REMOVED" })).off[0]?.why).toBe(THREAD_OUTDATED);
    // The range leaves the line out.
    expect(put(added(15, { orphaned: true, toHash: HEAD })).off[0]?.why).toBe(THREAD_OUTDATED);
    // The full diff keeps every outdated comment in the list.
    expect(place(rows, true, [made]).off[0]?.why).toBe(THREAD_OUTDATED);
  });

  test("a whole-file comment, and a draft of an older run, keep their place in the list", () => {
    expect(put(threadItem({ id: 6, root: { anchor: { path: "sample1.md" } } }) as Item).off[0]?.why).toBe("A comment on the whole file.");
    expect(put(draftItem(draft(), HEAD, TREE) as Item).off[0]?.why).toBe(olderHead(HEAD));
  });

  test("a comment on several lines sits on the lines that the range has, when its first line did not change", () => {
    const p = put(draftItem(draft({}, { line: 18, lineEnd: 23 }), "h1", "h1") as Item);
    expect([...p.marked]).toEqual([at("new", 22), at("new", 23)]);
    expect([...p.at.keys()]).toEqual([at("new", 23)]);
  });

  test("the reviewed commit stays fixed while its range shows, and moves when no range shows", () => {
    const next = (since: string | null, reviewed: string, head: string, firm = true) =>
      nextFixed({ since, firm }, reviewed, head, true).since;
    expect(next(null, "r1", "h1")).toBe("r1");
    // A post at the new head keeps the range.
    expect(next("r1", "h2", "h2")).toBe("r1");
    // The review equals the head, so no range shows.
    expect(next("h2", "h3", "h2")).toBe("h3");
    // The push after the review starts the range.
    expect(next("h1", "h1", "h2")).toBe("h1");
    // The cache of an earlier visit held r1. The first read gives the newer review.
    expect(next("r1", "r2", "h2", false)).toBe("r2");
    expect(nextFixed({ since: "r1", firm: false }, "r1", "h2", false).firm).toBe(false);
    // The same object: the hook sets no state.
    const same = { since: "r1", firm: true };
    expect(nextFixed(same, "r2", "h2", true)).toBe(same);
  });

  test("the line under the list counts the threads and drafts of the files that did not change", () => {
    const f = (path: string) => ({ path, oldPath: path, binary: false, added: 1, removed: 0, rows: 1 });
    const on = (path: string) => added(6, { path });
    const files = [f("a.ts"), f("b.ts")];
    const text = (t: Item[], d: Item[] = []) => outsideText(files, [f("a.ts")], t, d);
    expect(text([on("a.ts")])).toBeNull();
    // A path outside the full diff has no place there either.
    expect(text([on("gone.ts")])).toBeNull();
    expect(text([on("a.ts"), on("b.ts")])).toBe("1 open thread is in files that did not change since your review.");
    expect(text([on("b.ts"), on("b.ts")], [on("b.ts")])).toBe(
      "2 open threads and 1 draft are in files that did not change since your review.",
    );
  });
});

describe("rows", () => {
  test("gap rows count the unchanged lines before a hunk", () => {
    expect(hidden(undefined, rows[0] as (typeof rows)[number])).toBe(3);
    const second = rows.findIndex((r) => r.old === 20);
    expect(hidden(rows[second - 1], rows[second] as (typeof rows)[number])).toBe(9);
    for (let k = 1; k < second; k++) expect(hidden(rows[k - 1], rows[k] as (typeof rows)[number])).toBe(0);
    expect(hidden(rows[second], rows[second + 1] as (typeof rows)[number])).toBe(0);
  });

  test("row IDs take the new line, a removed row its old line", () => {
    expect(rows.map((r) => rowId(1, r)).slice(-3)).toEqual(["dl-1-n22", "dl-1-o21", "dl-1-n23"]);
  });

  test("a path finds its file by the new path, else by the old path", () => {
    const files = [
      { path: "b.ts", oldPath: "a.ts", binary: false, added: 1, removed: 1, rows: 2 },
      { path: null, oldPath: "gone.ts", binary: false, added: 0, removed: 3, rows: 3 },
    ];
    expect(fileOf(files, "b.ts")).toBe(0);
    expect(fileOf(files, "a.ts")).toBe(0);
    expect(fileOf(files, "gone.ts")).toBe(1);
    expect(fileOf(files, "other.ts")).toBe(-1);
  });
});
