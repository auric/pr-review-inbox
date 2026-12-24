// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Files in the view "Since your review": the text of each state, the page reads, and the mark in Commits
// (docs/plans/diff-since-review.md sections 5 and 6).
import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { CommitDto, DiffFileDto, DiffIndexDto, DiffSinceDto } from "../../src/shared/dto";
import type { DiffCtx, DiffView } from "../../src/web/diff/FileDiff";

// src/web/api.ts reads the session token when it loads. The stub goes after the load, because the test files share one global object.
const g = globalThis as { document?: unknown };
const was = g.document;
g.document ??= { querySelector: () => null };
const { DiffSection } = await import("../../src/web/diff/FileDiff");
const { indexQuery, noChange, pageQuery, useDiffPages } = await import("../../src/web/diff/data");
const { CommitsFold } = await import("../../src/web/pr/Sections");
const { createHints } = await import("../../src/web/shell/Hint");
if (was === undefined) delete g.document;

const HEAD = `a1b2c3d${"0".repeat(33)}`;
const TREE = "c".repeat(40);
const file = (path: string, added = 1): DiffFileDto => ({ path, oldPath: path, binary: false, added, removed: 0, rows: 1 });
const FULL = [file("src/a.ts", 5), file("src/b.ts", 7), file("src/c.ts", 9)];
const index = (since?: DiffSinceDto): DiffIndexDto => ({ sourceHead: "s", targetHead: "t", mergeBase: "m", files: FULL, since });
const ready = (files: DiffFileDto[], conflict = false): DiffSinceDto => ({ head: HEAD, state: "ready", base: TREE, conflict, files });
const words = (h: string) =>
  h
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replaceAll("&#x27;", "'");
const paths = (h: string) =>
  [...h.matchAll(/id="df-\d+".*?font-mono[^>]*>(.*?)<\/span><span class="sr-only">/gs)].map((m) => words(m[1] ?? "").replaceAll(" ", ""));

function html(since: DiffSinceDto | undefined, all = false, threads: unknown[] = []) {
  const qc = new QueryClient();
  const at = since ? HEAD : null;
  qc.setQueryData(indexQuery(1, at).queryKey, index(since));
  const view = { since: at, all, open: new Set(), pages: new Map() } as unknown as DiffView;
  const ctx = { pr: 1, threads, drafts: [], head: null, hints: createHints() } as unknown as DiffCtx;
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <DiffSection files={undefined} open onOpen={() => {}} web={null} forge="Bitbucket" branches={null} view={view} ctx={ctx} />
    </QueryClientProvider>,
  );
}
const pressed = (h: string) => h.match(/<button[^>]*aria-pressed="true"[^>]*>(.*?)<\/button>/)?.[1];

test("the range shows its files, its count, the switch, and the sentence that it is a part", () => {
  const h = html(ready([file("src/b.ts", 2)]));
  expect(paths(h)).toEqual(["src/b.ts"]);
  expect(words(h)).toContain("Files 1 of 3 +2 −0");
  expect(pressed(h)).toBe("Since your review");
  expect(words(h)).toContain("Only what changed after your review of a1b2c3d. 2 files did not change since then.");
  expect(words(h)).not.toContain("conflicts with the new base");
});

test("all changes keep the switch and lose the sentence", () => {
  const h = html(ready([file("src/b.ts", 2)]), true);
  expect(paths(h)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
  expect(words(h)).toContain("Files 3 +21 −0");
  expect(pressed(h)).toBe("All changes");
  expect(words(h)).not.toContain("Only what changed");
});

test("a conflict adds its sentence", () => {
  expect(words(html(ready([file("src/b.ts")], true)))).toContain(
    "Your reviewed version conflicts with the new base, so lines that you saw can show again.",
  );
});

test("an empty range says so and keeps the switch", () => {
  const h = html(ready([]));
  expect(words(h)).toContain("Files 0 of 3");
  expect(words(h)).toContain("No file changed since your review of a1b2c3d. The new commits make no net change.");
  expect(words(h)).not.toContain("No file changed between the two branches.");
  expect(pressed(h)).toBe("Since your review");
  expect(noChange(index(ready([])))).toBe(true);
  expect(noChange(index(ready([file("src/b.ts")])))).toBe(false);
  expect(noChange(index({ head: HEAD, state: "missing" }))).toBe(false);
});

test("missing and failed show all changes with their sentence and no switch; only missing offers the fetch", () => {
  const missing = html({ head: HEAD, state: "missing" });
  expect(words(missing)).toContain("Your review was at a1b2c3d. The local cache does not have this commit, so Files shows all changes.");
  expect(missing).toContain("Get that commit");
  const failed = html({ head: HEAD, state: "failed" });
  expect(words(failed)).toContain(
    "Git cannot compare with your review of a1b2c3d. Files shows all changes. Check that git is 2.43 or later.",
  );
  expect(failed).not.toContain("Get that commit");
  for (const h of [missing, failed]) {
    expect(paths(h)).toHaveLength(3);
    expect(words(h)).toContain("Files 3 +21");
    expect(pressed(h)).toBeUndefined();
  }
});

test("without a last review, Files has no switch and no note", () => {
  const h = html(undefined);
  expect(paths(h)).toHaveLength(3);
  expect(pressed(h)).toBeUndefined();
  expect(words(h)).not.toContain("your review");
});

test("the open threads of the files outside the range show under the list; a resolved one does not count", () => {
  const thread = (id: number, turn: string) => ({ id, turn, root: { anchor: { path: "src/a.ts", line: 1, lineType: "ADDED" } } });
  const h = html(ready([file("src/b.ts")]), false, [thread(1, "your"), thread(2, "resolved")]);
  expect(words(h)).toContain("1 open thread is in files that did not change since your review. Show all changes");
  expect(words(html(ready([file("src/b.ts")]), true, [thread(1, "your")]))).not.toContain("Show all changes");
});

// ---------- Page reads ----------

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const range = { head: HEAD, state: "ready", base: TREE, conflict: false, files: [] } as Extract<DiffSinceDto, { state: "ready" }>;
const page = { path: "src/b.ts", oldPath: "src/b.ts", binary: false, start: 0, next: null, total: 0, rows: [] };

// The app stub: each request by its path and query, in order. A page read fails while gone is above 0.
function serve(gone: number) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = new URL(url instanceof Request ? url.url : String(url), "http://app.test");
    calls.push(u.pathname + u.search);
    if (u.pathname.endsWith("/diff")) return Response.json(index(range));
    return gone-- > 0 ? Response.json({ error: "This view is out of date. Reload the page." }, { status: 409 }) : Response.json(page);
  }) as typeof fetch;
  return calls;
}
const FILE = `/api/prs/1/diff/file?path=src%2Fb.ts&start=0&base=${TREE}`;

test("a page of the range names its left side; a full page names none", async () => {
  const qc = new QueryClient();
  const calls = serve(0);
  await qc.fetchQuery(pageQuery(1, range, "src/b.ts", 0));
  await qc.fetchQuery(pageQuery(1, null, "src/b.ts", 0));
  expect(calls).toEqual([FILE, "/api/prs/1/diff/file?path=src%2Fb.ts&start=0"]);
});

test("a left side that git deleted: the page read asks for the index once, then reads again", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const calls = serve(1);
  expect(await qc.fetchQuery(pageQuery(1, range, "src/b.ts", 0))).toEqual(page);
  expect(calls).toEqual([FILE, `/api/prs/1/diff?since=${HEAD}`, FILE]);
  // A second refusal is an error, not a loop.
  serve(2);
  await expect(qc.fetchQuery(pageQuery(1, range, "src/c.ts", 0))).rejects.toThrow("This view is out of date.");
});

let got: ReturnType<typeof useDiffPages> | undefined;
function Probe() {
  got = useDiffPages(1, null, "src/b.ts", 2);
  return null;
}

test("a page after the end of a file that got shorter shows no error", () => {
  const qc = new QueryClient();
  qc.setQueryData(pageQuery(1, null, "src/b.ts", 0).queryKey, page);
  renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <Probe />
    </QueryClientProvider>,
  );
  expect(got).toMatchObject({ complete: true, loading: false, error: null });
});

// ---------- Commits ----------

const commits = (reviewedHead: string | null, verdictAt: string | null) =>
  words(
    renderToStaticMarkup(
      <CommitsFold
        commits={["c3", "c2", "c1"].map((hash) => ({ hash, message: hash, author: "Ann", at: 0 }) as CommitDto)}
        detail={
          { reviewedHead, pr: { reviewers: [{ slug: "me", name: "me", status: "NEEDS_WORK", lastReviewedCommit: verdictAt }] } } as never
        }
        me="me"
        open
        onOpen={() => {}}
        now={0}
        hints={createHints()}
      />,
    ),
  );

test("the mark in Commits sits on the reviewed head and names the verdict only when it is of that commit", () => {
  expect(commits("c2", "c2")).toContain("Commits 3, 1 since your review");
  expect(commits("c2", "c2")).toContain("Your review (needs work) covered the commits below.");
  expect(commits("c2", "c1")).toContain("Your review covered the commits below.");
  expect(commits(null, "c1")).not.toContain("our review");
});
