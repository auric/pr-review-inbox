// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { expect, test } from "bun:test";
import { listed, pointName, reasons, upper } from "../../src/server/review/point-name";
import { openDb } from "../../src/server/storage/db";

const db = openDb(":memory:");
db.run("PRAGMA foreign_keys = OFF");
let ids = 0;
const comment = (o: { root?: number; slug?: string; name?: string; anchor?: object; excerpt?: object[]; gone?: boolean } = {}) => {
  const id = ++ids;
  db.query(
    `INSERT INTO comment (pr, comment_id, version, root_id, author_slug, author_name, text, thread_resolved, created_at, updated_at, anchor_json,
      excerpt_json, tombstoned_at) VALUES (1, $id, 0, $root, $slug, $name, 'Why?', 0, $id, $id, $anchor, $excerpt, $gone)`,
  ).run({
    ...{ id, root: o.root ?? id, slug: o.slug ?? "asmith", name: o.name ?? "Alex Smith", gone: o.gone ? 5 : null },
    ...{ anchor: o.anchor ? JSON.stringify(o.anchor) : null, excerpt: o.excerpt ? JSON.stringify(o.excerpt) : null },
  });
  return id;
};
const finding = (title: string, body = "The body.") =>
  (
    db
      .query("INSERT INTO review_item (run, kind, payload_json, body, status) VALUES (1, 'finding', $p, $body, 'new') RETURNING id")
      .get({ p: JSON.stringify({ title }), body }) as { id: number }
  ).id;
const thread = (id: number) => pointName(db, 1, "me", { thread: id });
const at = (line: number) => ({ path: "src/lock.ts", line, lineType: "ADDED", fileType: "TO" });

test("a thread has its author and its place, as in the Fix list", () => {
  expect(thread(comment({ anchor: at(12) }))).toBe("the comment by Alex Smith on src/lock.ts:12");
  expect(thread(comment({ slug: "ME", anchor: at(3) }))).toBe("your comment on src/lock.ts:3");
  expect(thread(comment({ anchor: { path: "src/lock.ts" } }))).toBe("the comment by Alex Smith on src/lock.ts");
  // The forge gives the old line of a context line. The excerpt has the line of the page.
  const context = { anchor: { ...at(7), lineType: "CONTEXT" }, excerpt: [{ n: 9, kind: "ctx", text: "x", hit: true }] };
  expect(thread(comment(context))).toBe("the comment by Alex Smith on src/lock.ts:9");
  expect(thread(comment())).toBe("the general comment by Alex Smith");
  const root = comment({ anchor: at(5), gone: true });
  expect(thread(root)).toBe("the comment by Alex Smith on src/lock.ts:5");
  comment({ root, slug: "blee", name: "Bo Lee" });
  expect(thread(root)).toBe("the comment by Bo Lee on src/lock.ts:5");
  expect(thread(999)).toBe("a comment");
});

test("a finding has its title, else the first line of its text, short and as plain text", () => {
  const name = (id: number) => pointName(db, 1, null, { finding: id });
  expect(name(finding("**Lock** leaks in [open](https://x.test)"))).toBe('the finding "Lock leaks in open"');
  expect(name(finding("", "First line.\nSecond line."))).toBe('the finding "First line."');
  const long = name(finding("word ".repeat(40)));
  expect(long.length).toBeLessThanOrEqual('the finding ""'.length + 80);
  expect(long).toEndWith('…"');
  expect(name(finding("a\u0007b\u2028c"))).toBe('the finding "ab c"');
  expect(name(999)).toBe("a finding");
});

test("a sentence has at most three names or reasons", () => {
  expect(listed(["a"])).toBe("a");
  expect(listed(["a", "b"])).toBe("a and b");
  expect(listed(["a", "b", "c"])).toBe("a, b, and c");
  expect(upper(listed(["a", "b", "c", "d", "e"]))).toBe("A, b, c, and 2 more");
  expect(reasons(["A.", "B.", "C."])).toBe("A. B. C.");
  expect(reasons(["A.", "B.", "C.", "D.", "E."])).toBe("A. B. C. 2 more cannot go on either.");
});
