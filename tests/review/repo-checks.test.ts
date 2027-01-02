// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/suggested-checks.md section 5: each row of the two state tables that the storage decides.
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  countSearch,
  dismissCheck,
  dismissedThreads,
  endSearch,
  keepCheck,
  keptChecks,
  logSearch,
  type NewCheck,
  recoverSearches,
  repoChecks,
  startSearch,
  threadKey,
} from "../../src/server/review/repo-checks";
import { openDb } from "../../src/server/storage/db";
import { CHECKS_MAX, type CheckSource } from "../../src/shared/dto";

const K = { project: "PROJ", repo: "repo" };
const OTHER = { project: "PROJ", repo: "other" };
let db: Database;
beforeEach(() => {
  db = openDb(":memory:");
});
afterEach(() => db.close());

const source = (pr: number, comment: number, o: Partial<CheckSource> = {}): CheckSource => ({
  ...{ pr, comment, path: "src/a.ts", line: 5, state: "missed", quote: "Sample.", url: null },
  ...o,
});
// A check from the threads n1 and n2 of the PRs 1 and 2.
const check = (n: number, text = `When ${n} changes, check that it holds.`): NewCheck => ({
  text,
  why: `Why ${n}.`,
  sources: [source(1, n * 10 + 1), source(2, n * 10 + 2)],
});
const begin = (now: number, k = K) => startSearch(db, k, now) as number;
// One search from now to now + 1.
function search(now: number, checks: NewCheck[], k = K) {
  const id = begin(now, k);
  expect(endSearch(db, id, { status: "done", checks }, now + 1)).toBe(true);
  return repoChecks(db, k);
}
const texts = (l: { text: string }[]) => l.map((c) => c.text);
const idOf = (list: "proposed" | "kept" | "dismissed", i = 0) => repoChecks(db, K)[list][i]?.id as number;
const lists = () => {
  const { proposed, kept, dismissed } = repoChecks(db, K);
  return { proposed: texts(proposed), kept: texts(kept), dismissed: texts(dismissed) };
};
const [A, B, C] = [check(1), check(2), check(3)];

describe("a search", () => {
  test("a repository without a search has empty lists", () => {
    expect(repoChecks(db, K)).toEqual({ search: null, proposed: [], kept: [], dismissed: [] });
  });

  test("a second start while it runs gives no ID and changes nothing, and another repository has its own search", () => {
    const id = begin(10);
    countSearch(db, id, { toRead: 50, read: 23 });
    expect(startSearch(db, K, 20)).toBeNull();
    expect(repoChecks(db, K).search).toMatchObject({ state: "running", startedAt: 10, finishedAt: null, counts: { toRead: 50, read: 23 } });
    expect(begin(20, OTHER)).not.toBe(id);
  });

  test("counts and log lines add up, and both stop at the end of the search", () => {
    const id = begin(10);
    countSearch(db, id, { toRead: 3 });
    countSearch(db, id, { read: 1 });
    logSearch(db, id, 'A "quoted" line.', 11);
    logSearch(db, id, "Second.", 12);
    const usage = { costUsd: 0.5, turns: 4, durationMs: 9, tokens: {} };
    endSearch(db, id, { status: "failed", kind: "usage_limit", text: "Limit.", usage }, 13);
    countSearch(db, id, { read: 2 });
    logSearch(db, id, "Late.", 14);
    expect(repoChecks(db, K).search).toEqual({
      state: "failed",
      errorKind: "usage_limit",
      error: "Limit.",
      counts: { toRead: 3, read: 1, unread: 0, threads: 0, prs: 0, covered: 0, found: 0, left: 0 },
      log: [
        { at: 11, text: 'A "quoted" line.' },
        { at: 12, text: "Second." },
      ],
      usage,
      startedAt: 10,
      finishedAt: 13,
    });
  });

  test("done replaces the older suggestions and keeps the order of Claude; failed, stopped, and a restart keep them", () => {
    search(10, [A, B]);
    expect(lists().proposed).toEqual(texts([A, B]));
    endSearch(db, begin(20), { status: "stopped" }, 21);
    expect(repoChecks(db, K).search?.state).toBe("stopped");
    endSearch(db, begin(30), { status: "failed", kind: "process", text: "No." }, 31);
    begin(40);
    begin(40, OTHER);
    recoverSearches(db, 41);
    for (const k of [K, OTHER])
      expect(repoChecks(db, k).search).toMatchObject({
        ...{ state: "failed", errorKind: "restart", finishedAt: 41 },
        error: "The app restarted during the search. Start it again.",
      });
    expect(lists().proposed).toEqual(texts([A, B]));
    expect(search(50, [C]).proposed).toMatchObject([{ text: C.text, why: C.why, sources: C.sources, decidedAt: null }]);
    expect(search(60, [])).toMatchObject({ search: { state: "done", error: null, counts: { found: 0 } }, proposed: [] });
  });

  test("the end of an old search changes nothing after a stop, a new search, or a restart", () => {
    const old = begin(10);
    endSearch(db, old, { status: "stopped" }, 11);
    expect(endSearch(db, old, { status: "done", checks: [A] }, 12)).toBe(false);
    const next = begin(20);
    expect(next).toBeGreaterThan(old);
    expect(endSearch(db, old, { status: "done", checks: [A] }, 21)).toBe(false);
    recoverSearches(db, 22);
    expect(endSearch(db, next, { status: "done", checks: [A] }, 23)).toBe(false);
    expect(lists().proposed).toEqual([]);
  });

  test("a long quote is cut, and a short one stays", () => {
    const long = { ...A, sources: [source(1, 11, { quote: "word ".repeat(100) }), source(2, 12)] };
    const [cut, same] = search(10, [long]).proposed[0]?.sources ?? [];
    expect(cut?.quote.length).toBeLessThanOrEqual(200);
    expect(cut?.quote).toEndWith("[cut]");
    expect(same?.quote).toBe("Sample.");
  });
});

describe("a decision during a search", () => {
  test("a text that the user kept, dismissed, or edited before does not come back, also not twice from one search", () => {
    search(10, [A, B, C]);
    keepCheck(db, idOf("proposed"), undefined, 12);
    dismissCheck(db, idOf("proposed"), 13);
    keepCheck(db, idOf("proposed"), "When z changes, check z.", 14);
    const again = [A, B, C].map((c, i) => ({ ...c, sources: [source(1, 900 + i), source(2, 950 + i)] }));
    const fresh = check(7);
    const r = search(20, [...again, fresh, { ...fresh }]);
    expect(texts(r.proposed)).toEqual([fresh.text]);
    expect(r.search?.counts).toMatchObject({ found: 1, left: 4 });
    expect(r.search?.log[0]?.text).toBe(`Left out: "${A.text}" You decided about this text before.`);
  });

  test("the threads of a check that he decided about during the search support no new one", () => {
    search(10, [A, B, C]);
    // Before the search: a kept check does not block its threads, and a dismissed one does.
    keepCheck(db, idOf("proposed"), undefined, 12);
    dismissCheck(db, idOf("proposed"), 12);
    const id = begin(20);
    keepCheck(db, idOf("proposed"), undefined, 25);
    const other = (c: NewCheck) => ({ ...c, text: `${c.text} Again.` });
    const mixed = { ...other(C), text: "Three threads.", sources: [...C.sources, source(3, 99), source(4, 98)] };
    countSearch(db, id, { left: 2 });
    endSearch(db, id, { status: "done", checks: [other(A), other(B), other(C), mixed] }, 30);
    const r = repoChecks(db, K);
    expect(texts(r.proposed)).toEqual([`${A.text} Again.`, "Three threads."]);
    expect(r.proposed[1]?.sources.map((s) => s.pr)).toEqual([3, 4]);
    expect(r.search?.counts).toMatchObject({ found: 2, left: 4 });
    expect(r.search?.log[0]?.text).toContain("You decided about its comments during the search.");
  });
});

describe("a check", () => {
  test("Keep and Dismiss move it, a second click changes nothing, and Keep brings a dismissed one back", () => {
    search(10, [A, B]);
    const id = idOf("proposed");
    expect(keepCheck(db, id, undefined, 20)).toEqual({ status: 200, repo: K });
    expect(keepCheck(db, id, A.text, 30)).toEqual({ status: 200, repo: K });
    expect(repoChecks(db, K).kept).toMatchObject([{ id, decidedAt: 20 }]);
    expect(keptChecks(db, K)).toEqual([{ id, text: A.text }]);
    expect(dismissedThreads(db, K).size).toBe(0);
    dismissCheck(db, id, 40);
    dismissCheck(db, id, 50);
    expect(repoChecks(db, K).dismissed).toMatchObject([{ id, decidedAt: 40 }]);
    expect(dismissedThreads(db, K)).toEqual(new Set([threadKey(1, 11), threadKey(2, 12)]));
    keepCheck(db, id, undefined, 60);
    expect(lists()).toEqual({ proposed: [B.text], kept: [A.text], dismissed: [] });
    expect(keptChecks(db, OTHER)).toEqual([]);
  });

  test("an edit gives a new check with the same sources, and a click on the old one from another page gets 409", () => {
    search(10, [A]);
    const first = idOf("proposed");
    keepCheck(db, first, "When y changes, check y.", 20);
    const second = idOf("kept");
    expect(second).not.toBe(first);
    expect(repoChecks(db, K).kept).toMatchObject([{ text: "When y changes, check y.", why: A.why, sources: A.sources, decidedAt: 20 }]);
    keepCheck(db, second, "When x changes, check x.", 30);
    expect(lists()).toEqual({ proposed: [], kept: ["When x changes, check x."], dismissed: [] });
    for (const r of [keepCheck(db, first), keepCheck(db, second, "Other."), dismissCheck(db, second)])
      expect(r).toEqual({ status: 409, error: "This check has a newer text. Look at the list again." });
  });

  test("the same edit from two pages is a success, and it gives one check", () => {
    search(10, [A]);
    const id = idOf("proposed");
    for (let i = 0; i < 2; i++) expect(keepCheck(db, id, "Mine.")).toMatchObject({ status: 200 });
    expect(lists()).toEqual({ proposed: [], kept: ["Mine."], dismissed: [] });
    expect(keepCheck(db, id, "Other.").status).toBe(409);
  });

  test("a suggestion that a newer search replaced gets 404", () => {
    search(10, [A]);
    const old = idOf("proposed");
    search(20, [B]);
    for (const r of [keepCheck(db, old), dismissCheck(db, old)]) expect(r).toMatchObject({ status: 404 });
    expect(lists()).toEqual({ proposed: [B.text], kept: [], dismissed: [] });
  });

  test("the 11th Keep and a text that is kept already get 409 and change nothing, and an edit of a kept check still works", () => {
    for (let i = 0; i <= CHECKS_MAX; i++) {
      search(i * 10, [check(i)]);
      if (i < CHECKS_MAX) keepCheck(db, idOf("proposed"), undefined, i * 10 + 2);
    }
    const before = lists();
    expect(before.kept.length).toBe(10);
    expect(keepCheck(db, idOf("proposed"))).toEqual({ status: 409, error: "A repository can have 10 checks. Remove one first." });
    expect(keepCheck(db, idOf("kept"), before.kept[1])).toEqual({ status: 409, error: "This repository has this check already." });
    expect(lists()).toEqual(before);
    expect(keepCheck(db, idOf("kept"), "New text.", 500).status).toBe(200);
    expect(lists().kept).toEqual([...before.kept.slice(1), "New text."]);
  });
});
