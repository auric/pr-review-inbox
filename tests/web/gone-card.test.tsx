// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The card of a re-check proposal whose code Claude no longer finds (docs/plans/review-v2/recheck-findings.md section 7).
import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { CommentDto, ReviewItemDto } from "../../src/shared/dto";
import type { ReplyPayload } from "../../src/shared/review";
import type { ThreadCtx } from "../../src/web/pr/Thread";
import { buildThreads, type ThreadModel } from "../../src/web/pr/threads";
import type { ReplyCtx } from "../../src/web/review/ReplyDraft";

// src/web/api.ts reads the session token when it loads. The components import it, so they load under this stub.
// The stub goes after the load, because the test files share one global object.
const g = globalThis as { document?: unknown };
const was = { document: g.document };
g.document ??= { querySelector: () => null };
const { Thread } = await import("../../src/web/pr/Thread");
const { createHints } = await import("../../src/web/shell/Hint");
const { ReplyDraftCard } = await import("../../src/web/review/ReplyDraft");
if (was.document === undefined) delete g.document;

const REASON = "The flush loop left the file.";
const item = (p: Partial<ReplyPayload> = {}, o: Partial<ReviewItemDto> = {}): ReviewItemDto => ({
  id: 7,
  run: 40,
  kind: "reply",
  body: "",
  payload: {
    thread: 100,
    action: "none",
    body: "",
    reason: REASON,
    evidenceStatus: "code",
    replyTo: 100,
    origin: "resolve",
    resolve: true,
    resolveEvidence: REASON,
    resolveTick: false,
    threadOpen: true,
    recheck: { verdict: "outdated", head: "abcdef0123".repeat(4) },
    ...p,
  },
  anchor: null,
  status: "new",
  revision: 1,
  edited: false,
  ...o,
});
const ctx = {
  meta: { runner: { name: "Claude Code", short: "Claude" } },
  author: false,
  triage: {},
  hints: createHints(),
} as unknown as ReplyCtx;
const html = (it: ReviewItemDto, o: Partial<ReplyCtx> = {}, stale = false) =>
  renderToStaticMarkup(
    <ReplyDraftCard
      card={it.status === "discarded" ? { kind: "discarded", it } : { kind: "draft", it, stale }}
      thread={100}
      mine
      to="your message"
      mode={null}
      busy={false}
      waiting={null}
      gone={false}
      resolved={null}
      code
      ctx={{ ...ctx, ...o }}
    />,
  );
const words = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const buttons = (h: string) => [...h.matchAll(/<button.*?<\/button>/gs)].map((m) => words(m[0]).trim());

test("the card names the checked commit, shows the reason once, and has only Resolve thread and Keep open", () => {
  const h = html(item());
  expect(words(h)).toContain("Claude no longer finds this code");
  expect(words(h)).toMatch(/Checked at abcdef0 ?\./);
  expect(h.split(REASON)).toHaveLength(2);
  expect(buttons(h)).toEqual(["Resolve thread", "Keep open"]);
  expect(h).not.toContain("checkbox");
  expect(words(h)).not.toMatch(/Shown in code|No reply|proposes it/);
});

test("a proposal of an older version without the checked commit shows no hash", () => {
  const h = html(item({ recheck: { verdict: "outdated" } }));
  expect(words(h)).not.toContain("Checked at");
  expect(buttons(h)).toEqual(["Resolve thread", "Keep open"]);
});

test("a proposal that you accepted, ticked, or edited keeps the old controls; Keep open folds to one line with Restore", () => {
  expect(buttons(html(item({ resolveTick: true }, { status: "accepted" })))).toEqual(["Show in diff", "Edit", "Undo accept"]);
  expect(buttons(html(item({ resolveTick: true })))).toContain("Accept");
  expect(buttons(html(item({}, { edited: true })))).toContain("Accept");
  const kept = html(item({ discardedBy: "user" }, { status: "discarded" }));
  expect(words(kept)).toContain("You kept this thread open");
  expect(buttons(kept)).toEqual(["Restore"]);
});

// docs/plans/review-v2/task-comments.md section 3.8.
test("the card of a reply that a live task takes is read-only in each state, and a card of another thread is not", () => {
  const plain = { resolve: undefined, resolveTick: undefined, recheck: undefined, origin: "reply" as const };
  const held = (threads: number[]) => ({ held: { key: "ABC-12", threads: new Set(threads), open: () => {} } });
  const draft = item(plain, { body: "It is right." });
  const cases: [ReviewItemDto, string][] = [
    [draft, "It is right."],
    [{ ...draft, status: "accepted", edited: true }, "edited by you"],
    [item({ ...plain, resolveTick: true }, { body: "It is right." }), "Resolves the thread after the post."],
    [{ ...draft, revised: item({ ...plain, revises: 7 }, { id: 8 }) }, "A revision waits for your decision."],
    [item({ ...plain, action: "none" }), "No reply"],
    [item(), REASON],
  ];
  for (const stale of [false, true])
    for (const [it, says] of cases) {
      const h = html(it, held([100]), stale);
      expect(buttons(h).filter((b) => b && !b.startsWith("Show in"))).toEqual(["Open in the task"]);
      expect(h).not.toContain("checkbox");
      expect(words(h)).toContain(says);
      expect(words(h)).toContain("Task ABC-12 handles this comment.");
    }
  expect(buttons(html({ ...draft, status: "discarded" }, held([100])))).toEqual(["Open in the task"]);
  expect(buttons(html(draft, held([101])))).toEqual(buttons(html(draft)));
  expect(buttons(html(draft))).toContain("Accept");
});

// docs/plans/review-v2/verdict-talk.md section 3: the words of a waiting verdict from a talk.
test("a waiting verdict of a talk says Use this verdict, and another revision says Use revision", () => {
  const plain = { resolve: undefined, resolveTick: undefined, recheck: undefined };
  const rev = (p: Partial<ReplyPayload>) => item({ ...plain, revises: 7, ...p }, { id: 8, body: "It is right." });
  const card = (r: ReviewItemDto) => html(item({ ...plain, origin: "user" }, { body: "It is wrong.", status: "accepted", revised: r }));
  const talk = card(rev({ origin: "discuss", judgement: "valid" }));
  expect(buttons(talk).slice(-2)).toEqual(["Use this verdict", "Keep mine"]);
  expect(words(talk)).toContain("Claude proposes the verdict Valid");
  expect(words(talk)).toContain("Use this verdict changes the verdict and makes the new text your draft, not accepted.");
  expect(words(talk)).not.toContain("Use revision");
  // The reply of a talk about a posted finding has no verdict.
  for (const p of [{ origin: "discuss" }, { origin: "fix", judgement: "valid" }] as Partial<ReplyPayload>[]) {
    const other = card(rev(p));
    expect(buttons(other).slice(-2)).toEqual(["Use revision", "Keep mine"]);
    expect(words(other)).toContain("Claude revised your reply");
  }
});

test("the excerpt says that its code is old when the re-check found the code gone, also on an anchor that reads as current", () => {
  const root: CommentDto = {
    id: 100,
    version: 0,
    parentId: null,
    rootId: 100,
    authorSlug: "me",
    authorName: null,
    authorLogin: null,
    text: "Fix it.",
    anchor: { path: "src/a.ts", line: 3 },
    excerpt: [{ n: 3, kind: "ctx", text: "flush();", hit: true }],
    threadResolved: false,
    createdAt: 1,
    updatedAt: 1,
    unread: false,
    deleted: false,
  };
  const [t] = buildThreads([root], new Set(), "me", { role: "REVIEWER", authorSlug: "lena", authorName: "Lena Park" }) as [ThreadModel];
  const view = (codeGone: boolean) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <Thread
          t={t}
          open
          cur={false}
          spine={false}
          branches={new Set()}
          drafted={false}
          codeGone={codeGone}
          ctx={{ pr: 1, hints: createHints(), now: 2, forge: "the forge", web: null, runner: "Claude" } as unknown as ThreadCtx}
        />
      </QueryClientProvider>,
    );
  const OLD = "Code as it was when the comment was written.";
  expect(view(false)).toContain("flush();");
  expect(view(false)).not.toContain(OLD);
  expect(view(true)).toContain(OLD);
});
