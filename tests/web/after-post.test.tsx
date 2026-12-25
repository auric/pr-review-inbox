// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Approve or Needs work with a post: when the status goes out, and what the user reads when it does not. A fake fetch, no server.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { PrRow } from "../../src/shared/dto";

const g = globalThis as { document?: unknown; localStorage?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { closeAfterPost, postLabel, setStatusAfter, stored } = await import("../../src/web/publish/afterPost");
const { AfterPostLine, StatusChoice, canReview } = await import("../../src/web/publish/StatusAfterPost");
if (stub) delete g.document;

const realFetch = globalThis.fetch;
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const realLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
const kept = new Map<string, string>();
// The locks that the open tabs hold.
const held = new Set<string>();
Object.defineProperty(navigator, "locks", {
  configurable: true,
  value: {
    query: async () => ({ held: [...held].map((name) => ({ name })) }),
    request: async (name: string, _: unknown, run: (lock: object | null) => Promise<void>) => {
      if (held.has(name)) return run(null);
      held.add(name);
      await run({ name }).finally(() => held.delete(name));
    },
  },
});
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  },
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage);
  else delete g.localStorage;
  if (realLocks) Object.defineProperty(navigator, "locks", realLocks);
  else delete (navigator as { locks?: unknown }).locks;
});

const pr = { id: 7, project: "PROJ", repo: "app", prId: 3, role: "REVIEWER", state: "OPEN", status: "UNAPPROVED" } as PrRow;
const HEAD = "a".repeat(40);

// rounds: the states of the rows 1, 2, … at each read of the posts. The last round stays.
let rounds: string[][];
let head: string;
let refuse: string | null;
let calls: string[];
beforeEach(() => {
  rounds = [["confirmed", "confirmed"]];
  head = HEAD;
  refuse = null;
  calls = [];
  kept.clear();
  held.clear();
});
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.endsWith("/live-head")) {
    calls.push("head");
    return json({ head });
  }
  if (url.endsWith("/review-status")) {
    calls.push(`set ${(JSON.parse(String(init?.body)) as { status: string }).status}`);
    return refuse ? json({ error: refuse }, 502) : json({ id: 7, status: "NEEDS_WORK" });
  }
  calls.push("posts");
  const now = rounds.length > 1 ? (rounds.shift() as string[]) : (rounds[0] as string[]);
  return json(now.map((state, i) => ({ id: i + 1, state })));
}) as typeof fetch;

const run = (o: Partial<Parameters<typeof setStatusAfter>[2]> = {}) =>
  setStatusAfter(new QueryClient(), pr, { ids: [1, 2], status: "NEEDS_WORK", head: HEAD, ...o });
const sets = () => calls.filter((c) => c.startsWith("set "));

describe("the status after a post", () => {
  test("waits for every comment, checks the head, then sets the status once", async () => {
    rounds = [
      ["confirmed", "sent"],
      ["confirmed", "confirmed"],
    ];
    await run();
    expect(calls).toEqual(["posts", "posts", "head", "set NEEDS_WORK"]);
    expect(await stored(7)).toBeNull();
  });

  test.each([
    ["failed", "A comment failed to post."],
    ["unknown", "It is not known if a comment was posted."],
  ])("a comment that is %s holds the status back", async (state, why) => {
    rounds = [["confirmed", state]];
    await run();
    expect(calls).toEqual(["posts"]);
    expect(await stored(7)).toMatchObject({ state: "failed", status: "NEEDS_WORK", head: HEAD, text: `Needs work was not set. ${why}` });
  });

  test("a dropped comment holds the status back", async () => {
    rounds = [["confirmed"]];
    await run();
    expect(sets()).toEqual([]);
    expect((await stored(7))?.text).toContain("A comment was dropped.");
  });

  test("a new head holds the status back. The next click of the user sets it", async () => {
    head = "b".repeat(40);
    await run({ status: "APPROVED" });
    expect(calls).toEqual(["posts", "head"]);
    const a = await stored(7);
    expect(a?.text).toBe(
      "Your approval was not sent. The comments are posted. The source branch has new commits that you did not see. Read them first.",
    );
    // A second push, after the line named the first one, holds the status back too.
    const seen = a?.head as string;
    head = "c".repeat(40);
    await run({ ids: null, status: "APPROVED", head: seen });
    expect(sets()).toEqual([]);
    await run({ ids: null, status: "APPROVED", head: (await stored(7))?.head as string });
    expect(sets()).toEqual(["set APPROVED"]);
    expect(await stored(7)).toBeNull();
  });

  test("a click in the header with a new head holds the status back, with no word about comments", async () => {
    head = "b".repeat(40);
    await run({ ids: null, status: "APPROVED" });
    expect(calls).toEqual(["head"]);
    expect((await stored(7))?.text).toBe(
      "Your approval was not sent. The source branch has new commits that you did not see. Read them first.",
    );
  });

  test("a refused status says that the comments are posted, and it is not sent again", async () => {
    refuse = "Only a reviewer can approve this pull request.";
    await run();
    expect(sets()).toHaveLength(1);
    expect((await stored(7))?.text).toStartWith(
      "Needs work was not set. The comments are posted. Only a reviewer can approve this pull request.",
    );
  });

  test("the button of the line makes no claim about the comments", async () => {
    refuse = "Refused.";
    await run({ ids: null });
    expect(calls).toEqual(["head", "set NEEDS_WORK"]);
    expect((await stored(7))?.text).not.toContain("comments");
  });

  test("two calls at once give one status", async () => {
    await Promise.all([run(), run()]);
    expect(sets()).toHaveLength(1);
  });

  test("a second tab shows the wait of the first one and sends nothing, and the closed first tab leaves the reason", async () => {
    const wait = { state: "waiting", status: "APPROVED", head: HEAD, text: "Your approval goes out after 2 comments." };
    kept.set("rl:after-post:7", JSON.stringify(wait));
    held.add("rl:after-post:7");
    expect(await stored(7)).toMatchObject(wait);
    await run();
    expect(calls).toEqual([]);
    held.clear();
    expect(await stored(7)).toMatchObject({ state: "failed", head: HEAD });
    expect(calls).toEqual([]);
  });

  test("a page load during the wait says that the status did not go out", async () => {
    kept.set("rl:after-post:7", JSON.stringify({ state: "waiting", status: "APPROVED", head: HEAD, text: "" }));
    expect(await stored(7)).toMatchObject({
      state: "failed",
      text: "Your approval was not sent. The page was closed or loaded again before the app sent it.",
    });
    closeAfterPost(new QueryClient(), 7);
    expect(await stored(7)).toBeNull();
  });
});

describe("the choice in the confirm", () => {
  const choice = (current: string | null) => {
    const html = renderToStaticMarkup(<StatusChoice current={current} value={null} onChange={() => {}} />);
    const labels = [...html.matchAll(/<label[^>]*>(<input[^>]*>)([^<]*)/g)];
    return labels.map((m) => `${m[2]}${m[1]?.includes("checked") ? " *" : ""}`);
  };

  test("nothing is preselected, and a current status is the default", () => {
    expect(choice("UNAPPROVED")).toEqual(["No status *", "Approve", "Needs work"]);
    expect(choice(null)).toEqual(["No status *", "Approve", "Needs work"]);
    expect(choice("APPROVED")).toEqual(["Keep Approved *", "Needs work"]);
    expect(choice("NEEDS_WORK")).toEqual(["Keep Needs work *", "Approve"]);
  });

  test("the button names what it does", () => {
    expect(postLabel(3, null)).toBe("Post");
    expect(postLabel(3, "NEEDS_WORK")).toBe("Post 3 and set Needs work");
    expect(postLabel(1, "APPROVED")).toBe("Post 1 and approve");
  });

  test("only a reviewer of an open pull request can set a status", () => {
    expect(canReview(pr)).toBe(true);
    expect(canReview({ ...pr, role: "AUTHOR" })).toBe(false);
    expect(canReview({ ...pr, state: "MERGED" })).toBe(false);
    const a = { state: "failed", status: "APPROVED", head: HEAD, text: "T." } as const;
    const line = (p: PrRow) =>
      renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <AfterPostLine pr={p} a={a} />
        </QueryClientProvider>,
      );
    expect(line(pr)).toContain(">Approve</button>");
    expect(line({ ...pr, state: "MERGED" })).not.toContain(">Approve</button>");
  });
});
