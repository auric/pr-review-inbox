// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/measurement.md B7: eval:pr-text marks the cases whose PR text belongs to another head. Fixture database only.
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PR_TEXT_FILE, type PrTextFile } from "../../scripts/eval/label";
import { main, prTextMarks } from "../../scripts/eval/pr-text";

console.log(`Code under test: ${Bun.resolveSync("../../scripts/eval/pr-text.ts", import.meta.dir)}`);

const TMP = mkdtempSync(join(tmpdir(), "rl-eval-prtext-test-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

const h = (n: number) => n.toString(16).repeat(40);
const AT = Date.parse("2026-01-10T00:00:00.000Z");
const DAY = 86_400_000;

// PR 1 changed last before the build. PR 2 and PR 3 changed after it. PR 2 got only commits with a later author time. PR 3 also holds a
// later commit with an earlier author time, so its head at the build is unknown.
function fixture(file: string) {
  const db = new Database(file);
  db.run("CREATE TABLE pull_request (id INTEGER PRIMARY KEY, source_head TEXT, updated_date INTEGER)");
  db.run("CREATE TABLE pr_commit (pr INTEGER, hash TEXT, ord INTEGER, ts INTEGER, PRIMARY KEY (pr, hash))");
  for (const row of [
    [1, h(2), AT - DAY],
    [2, h(5), AT + DAY],
    [3, h(8), AT + DAY],
  ])
    db.run("INSERT INTO pull_request VALUES (?, ?, ?)", row);
  for (const row of [
    [2, h(5), 0, AT + DAY],
    [2, h(4), 1, AT - DAY],
    [3, h(8), 0, AT - DAY],
    [3, h(7), 1, AT - 2 * DAY],
  ])
    db.run("INSERT INTO pr_commit VALUES (?, ?, ?, ?)", row);
  db.close();
}

const CASES = [
  { id: "case-a", group: "pr1", head: h(1) },
  { id: "case-b", group: "pr1", head: h(2) },
  { id: "case-c", group: "pr2", head: h(4) },
  { id: "case-d", group: "pr3", head: h(7) },
  { id: "case-e", group: "pr9", head: h(9) },
];
const EXPECTED: PrTextFile = {
  format: 1,
  cases: { "case-a": { head: h(1), prHead: h(2) }, "case-d": { head: h(7), prHead: h(8), sure: false } },
};

describe("eval:pr-text", () => {
  test("marks a moved head, keeps a head that no earlier commit passed, and flags an unknown head as not sure", () => {
    const file = join(TMP, "marks.sqlite");
    fixture(file);
    const db = new Database(file, { readonly: true });
    try {
      expect(prTextMarks(db, CASES, AT)).toEqual(EXPECTED);
    } finally {
      db.close();
    }
  });

  test("writes the same file into each label folder of the set and changes no case file", async () => {
    const set = mkdtempSync(join(TMP, "set-"));
    const db = join(TMP, "main.sqlite");
    fixture(db);
    writeFileSync(join(set, "MANIFEST.json"), JSON.stringify({ format: 1, createdAt: new Date(AT).toISOString() }));
    const texts: string[] = [];
    for (const c of CASES) {
      mkdirSync(join(set, "cases", c.id), { recursive: true });
      const text = JSON.stringify({ id: c.id, group: c.group, bundle: { file: "x.bundle", base: h(10), head: c.head } });
      writeFileSync(join(set, "cases", c.id, "case.json"), text);
      texts.push(text);
    }
    for (const k of ["k1", "k2"]) mkdirSync(join(set, "labels", k), { recursive: true });
    const old = process.env.REVIEW_LOOP_EVAL_LOCAL;
    process.env.REVIEW_LOOP_EVAL_LOCAL = set;
    try {
      expect(await main(["--db", db])).toBe(0);
    } finally {
      if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
      else process.env.REVIEW_LOOP_EVAL_LOCAL = old;
    }
    for (const k of ["k1", "k2"]) expect(JSON.parse(readFileSync(join(set, "labels", k, "pr-text.json"), "utf8"))).toEqual(EXPECTED);
    expect(CASES.map((c) => readFileSync(join(set, "cases", c.id, "case.json"), "utf8"))).toEqual(texts);
  });

  // docs/eval/grow-set.md WP-GS3: case-a and case-b are copies of an older build (MANIFEST.json frozen.ids).
  const frozenSet = (name: string, frozen: object) => {
    const set = mkdtempSync(join(TMP, name));
    writeFileSync(join(set, "MANIFEST.json"), JSON.stringify({ format: 1, createdAt: new Date(AT).toISOString(), frozen }));
    for (const c of CASES) {
      mkdirSync(join(set, "cases", c.id), { recursive: true });
      writeFileSync(
        join(set, "cases", c.id, "case.json"),
        JSON.stringify({ id: c.id, group: c.group, bundle: { file: "x.bundle", base: h(10), head: c.head } }),
      );
    }
    return set;
  };
  const inSet = async (set: string, db: string) => {
    const old = process.env.REVIEW_LOOP_EVAL_LOCAL;
    process.env.REVIEW_LOOP_EVAL_LOCAL = set;
    try {
      return await main(["--db", db]);
    } finally {
      if (old === undefined) delete process.env.REVIEW_LOOP_EVAL_LOCAL;
      else process.env.REVIEW_LOOP_EVAL_LOCAL = old;
    }
  };

  test("a frozen set: a copied case keeps its mark, each label folder keeps its bytes, and only the root file changes", async () => {
    const set = frozenSet("frozen-", { cases: 2, ids: ["case-a", "case-b"] });
    const db = join(TMP, "frozen.sqlite");
    fixture(db);
    // The marks of the older build in the copied label folders. The root file holds the old mark of case-a and a stale mark of the new
    // case-c. At createdAt of this MANIFEST.json, case-a would get the mark of EXPECTED.
    const folder = `${JSON.stringify({ format: 1, cases: { "case-b": { head: h(2), prHead: h(3) } } })}\n`;
    for (const k of ["k1", "k2"]) {
      mkdirSync(join(set, "labels", k), { recursive: true });
      writeFileSync(join(set, "labels", k, PR_TEXT_FILE), folder);
    }
    const kept = { head: h(1), prHead: h(6) };
    writeFileSync(
      join(set, "labels", PR_TEXT_FILE),
      JSON.stringify({ format: 1, cases: { "case-a": kept, "case-c": { head: h(4), prHead: h(6) } } }),
    );
    expect(await inSet(set, db)).toBe(0);
    for (const k of ["k1", "k2"]) expect(readFileSync(join(set, "labels", k, PR_TEXT_FILE), "utf8")).toBe(folder);
    expect(JSON.parse(readFileSync(join(set, "labels", PR_TEXT_FILE), "utf8"))).toEqual({
      format: 1,
      cases: { "case-a": kept, "case-d": EXPECTED.cases["case-d"] },
    });
  });

  test("a frozen set without a label store gets the root file, and a MANIFEST.json without the copied IDs is refused", async () => {
    const db = join(TMP, "frozen-new.sqlite");
    fixture(db);
    const set = frozenSet("frozen-new-", { cases: 2, ids: ["case-a", "case-b"] });
    expect(await inSet(set, db)).toBe(0);
    expect(JSON.parse(readFileSync(join(set, "labels", PR_TEXT_FILE), "utf8"))).toEqual({
      format: 1,
      cases: { "case-d": EXPECTED.cases["case-d"] },
    });
    const old = frozenSet("frozen-old-", { cases: 2 });
    expect(await inSet(old, db)).toBe(1);
    expect(existsSync(join(old, "labels"))).toBe(false);
  });

  test("refuses a missing database", async () => {
    expect(await main(["--db", join(TMP, "none.sqlite")])).toBe(2);
  });
});
