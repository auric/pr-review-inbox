// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/task-comments.md section 3.5: one confirm accepts the listed replies, pushes, and posts each reply on its own PR
// (build-record.md section 15.3). The confirm is the acceptance, so nothing posts that differs from its list. A fake fetch stands for the
// server.
import { afterEach, describe, expect, test } from "bun:test";
import type { PartCommentsDto, TaskDto, TaskPartDto } from "../../src/shared/dto";

// src/web/api.ts reads the session token of the page at import.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { postReplies } = await import("../../src/web/tasks/data");
const { replyPosts } = await import("../../src/web/tasks/model");
if (stub) delete g.document;
console.log(`post-replies.test.ts imported from ${Bun.resolveSync("../../src/web/tasks/data", import.meta.dir)}`);

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

type Row = PartCommentsDto["groups"][number]["threads"][number];
const row = (thread: number, o: Partial<Row> = {}): Row =>
  ({
    thread,
    last: thread,
    state: "ready",
    post: null,
    comment: { author: "Ada", text: `Ask ${thread}` },
    place: `src/${thread}.ts:3`,
    judgement: "invalid",
    draft: { id: thread * 10, revision: 0, status: "new", body: `Reply ${thread}`, payload: {} },
    ...o,
  }) as Row;
const on = (pr: number, repo: string, threads: Row[]): PartCommentsDto => ({
  pr,
  project: "PROJ",
  repo,
  prId: pr + 100,
  head: `old${pr}`,
  sort: null,
  talks: [],
  groups: threads.map((x) => ({ key: `1:t${x.thread}`, n: x.thread, threads: [x] })),
  fresh: [],
});

// The server state of a part with a submodule PR (4) and a main PR (5). change: what another tab, a reviewer, or a run does before the
// call with this name.
function server(prs: PartCommentsDto[], change: Record<string, () => void> = {}) {
  const calls: string[] = [];
  const s = {
    part: { id: 7, branch: "feature/x", head: "new5", comments: prs } as unknown as TaskPartDto,
    rows: [{ part: 7, project: "PROJ", repo: "lib", head: "new4" }] as TaskDto["prs"],
    pushError: null as string | null,
    // The items that the post plan leaves out, with their reason, and a text that it changes.
    blocked: [] as { item: number; reason: string; commit?: string }[],
    mark: "🤖 ",
    postError: {} as Record<number, string>,
  };
  const task = () => ({ id: 1, version: 3, parts: [s.part], prs: s.rows }) as unknown as TaskDto;
  const threads = () => (s.part.comments ?? []).flatMap((c) => c.groups.flatMap((x) => x.threads.map((t) => ({ c, t }))));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const [url = "", query] = String(input)
      .replace(/^.*\/api\//, "")
      .split("?");
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const name = url.startsWith("tasks/1/parts") ? "push" : url === "tasks/1" ? "read" : `${url.split("/").at(-1)} ${url.split("/")[1]}`;
    const label = name.startsWith("confirm")
      ? `${name} ${body.items.map((x: { id: number }) => x.id)}`
      : body?.action
        ? `${body.action} ${url.split("/")[1]}`
        : name;
    change[label]?.();
    delete change[label];
    calls.push(label);
    if (label === "read") return Response.json(structuredClone(task()));
    if (label === "push") {
      if (s.pushError) return Response.json({ error: s.pushError }, { status: 502 });
      for (const c of s.part.comments ?? []) c.head = c.repo === "lib" ? "new4" : "new5";
      return Response.json(task(), { status: 202 });
    }
    if (body?.action) {
      const at = threads().find(({ t }) => t.draft.id === Number(url.split("/")[1])) as { t: Row };
      if (at.t.draft.revision !== body.revision || (body.seen && body.seen !== at.t.last))
        return Response.json({ error: "The item changed on another page.", item: at.t.draft }, { status: 409 });
      at.t.draft = { ...at.t.draft, revision: at.t.draft.revision + 1, ...(body.action === "accept" && { status: "accepted" }) };
      at.t.state = "ready";
      return Response.json(at.t.draft);
    }
    const id = Number(url.split("/")[1]);
    // The server gives these replies only to the task (task-comments.md section 3.8).
    if (label.startsWith("post-plan")) {
      const posts = (query === "task=1" ? threads() : []).filter(
        ({ c, t }) => c.pr === id && t.draft.status === "accepted" && !s.blocked.some((b) => b.item === t.draft.id),
      );
      return Response.json({
        posts: posts.map(({ t }) => ({
          destination: { kind: "reply" },
          body: s.mark + t.draft.body,
          items: [{ id: t.draft.id, revision: t.draft.revision }],
        })),
        blocked: s.blocked,
      });
    }
    const error = s.postError[id] ?? (label.startsWith("confirm") && body.task !== true ? "The task posts this reply." : undefined);
    return error ? Response.json({ error }, { status: 409 }) : Response.json({ posts: [] }, { status: 202 });
  }) as typeof fetch;
  // The confirm holds the state at the time when it opened.
  const shown = structuredClone(task());
  const post = (push = true, picks = {}) => {
    const part = shown.parts[0] as TaskPartDto;
    return postReplies({ task: shown, part, list: replyPosts(part.comments ?? [], picks), named: true, mark: true, push });
  };
  return { s, calls, post, threads };
}
const LIB = () => on(4, "lib", [row(41)]);
const APP = () => on(5, "app", [row(51), row(52)]);

test("one confirm accepts each reply, pushes, and posts the replies of each PR to that PR", async () => {
  const h = server([LIB(), APP()]);
  expect(await h.post()).toBeNull();
  expect(h.calls).toEqual([
    "read",
    "accept 410",
    "accept 510",
    "accept 520",
    "push",
    "read",
    "post-plan 4",
    "confirm 4 410",
    "post-plan 5",
    "confirm 5 510,520",
  ]);
});

test("a draft after a new message moves to that message first, and an accepted draft needs no accept", async () => {
  const accepted = row(52, { draft: { ...row(52).draft, status: "accepted", revision: 4 } });
  const h = server([on(5, "app", [row(51, { state: "again" }), accepted])]);
  expect(await h.post(false, { "1:t51": "reply" })).toBeNull();
  expect(h.calls).toEqual(["read", "reply-to-newest 510", "accept 510", "read", "post-plan 5", "confirm 5 510,520"]);
});

test("a failed push posts no reply of any PR, and the next click goes on with the accepted drafts", async () => {
  const h = server([LIB(), APP()]);
  h.s.pushError = "The push of PROJ/lib failed.";
  await expect(h.post()).rejects.toThrow("The push of PROJ/lib failed. No reply was posted.");
  expect(h.calls.at(-1)).toBe("push");
  expect(h.calls.filter((c) => c.startsWith("confirm"))).toEqual([]);
});

// task-comments.md section 3.2, Reload.
test("the choices of a task survive a reload, and old or broken storage gives none", async () => {
  const { loadTaskPicks, saveTaskPicks } = await import("../../src/web/tasks/comment-picks");
  const was = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
  });
  try {
    saveTaskPicks(1, { "9:1": "reply", "9:2": "fix" });
    expect(loadTaskPicks(1)).toEqual({ "9:1": "reply", "9:2": "fix" });
    expect(loadTaskPicks(2)).toEqual({});
    store.set("rl:task-picks:1", '{"9:1":"pushback","9:2":"fix"}');
    expect(loadTaskPicks(1)).toEqual({ "9:2": "fix" });
    store.set("rl:task-picks:1", "{");
    expect(loadTaskPicks(1)).toEqual({});
  } finally {
    if (was) Object.defineProperty(globalThis, "sessionStorage", was);
    else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});

describe("a change after the confirm opened stops the post", () => {
  const first = (h: ReturnType<typeof server>) => h.threads()[0]?.t as Row;
  const NOTHING = "Nothing was pushed or posted. Check the replies again.";
  const cases: [string, (h: ReturnType<typeof server>) => void, string][] = [
    ["another tab edited the draft", (h) => (first(h).draft = { ...first(h).draft, revision: 1, body: "Other" }), "The reply changed."],
    ["a run wrote another draft", (h) => (first(h).draft = { ...first(h).draft, id: 9 }), "The reply changed."],
    ["another tab sent the comment as Fix", (h) => (first(h).state = "claude"), "A run works on this comment now."],
    ["a revision waits", (h) => (first(h).state = "decide"), "The reply changed."],
    ["a reviewer wrote again", (h) => (first(h).last = 99), "The comment changed."],
    ["a reviewer edited the comment", (h) => (first(h).comment = { author: "Ada", text: "Other" }), "The comment changed."],
    ["the thread is gone", (h) => (h.s.part.comments = [on(4, "lib", []), APP()]), "The thread is resolved, answered, or gone."],
    ["the PR has another head", (h) => ((h.s.part.comments?.[0] as PartCommentsDto).head = "other"), "The PR has new commits."],
  ];
  for (const [name, change, why] of cases)
    test(`${name}: nothing is accepted, pushed, or posted`, async () => {
      const h = server([LIB(), APP()]);
      change(h);
      await expect(h.post()).rejects.toThrow(`PR #104 of PROJ/lib, Ada, src/41.ts:3: ${why} ${NOTHING}`);
      expect(h.calls).toEqual(["read"]);
    });

  test("a new local commit is not in the confirm, so the push does not run", async () => {
    const h = server([LIB(), APP()]);
    h.s.part.head = "newer";
    await expect(h.post()).rejects.toThrow(`The commits of feature/x changed. ${NOTHING}`);
    expect(h.calls).toEqual(["read"]);
    await expect(h.post(false)).resolves.toBeNull();
  });

  test("a draft that changes between the check and its accept stops everything", async () => {
    const change: Record<string, () => void> = {};
    const h = server([LIB(), APP()], change);
    change["accept 510"] = () => {
      const x = h.threads()[1]?.t as Row;
      x.draft = { ...x.draft, revision: 7 };
    };
    await expect(h.post()).rejects.toThrow(`src/51.ts:3: The item changed on another page. ${NOTHING}`);
    expect(h.calls).toEqual(["read", "accept 410", "accept 510"]);
  });
});

describe("a post that stops halfway keeps the rest and names what went out", () => {
  test("a comment that changes during the push, a new head, and a text that differs from the confirm do not post", async () => {
    const change: Record<string, () => void> = {};
    const h = server([LIB(), APP()], change);
    change["post-plan 4"] = () => {
      const x = h.threads()[0]?.t as Row;
      x.draft = { ...x.draft, body: "Another text" };
    };
    change.push = () => {
      (h.threads()[1]?.t as Row).comment = { author: "Ada", text: "Other" };
    };
    expect(await h.post()).toBe(
      "1 of 3 replies went out: PR #105 of PROJ/app, Ada, src/52.ts:3. PR #104 of PROJ/lib, Ada, src/41.ts:3: The reply changed. PR #105 of PROJ/app, Ada, src/51.ts:3: The comment changed.",
    );
    expect(h.calls.filter((c) => c.startsWith("confirm"))).toEqual(["confirm 5 520"]);
  });

  test("another tab sent the comment as Fix just before the accept: the push-back stays here", async () => {
    const change: Record<string, () => void> = {};
    const h = server([on(5, "app", [row(51)])], change);
    change["post-plan 5"] = () => {};
    const post = h.post(false);
    // The accept of the draft and the send cross.
    change["accept 510"] = () =>
      queueMicrotask(() => {
        (h.threads()[0]?.t as Row).state = "claude";
      });
    expect(await post).toBe("0 of 1 replies went out. PR #105 of PROJ/app, Ada, src/51.ts:3: A run works on this comment now.");
    expect(h.calls.filter((c) => c.startsWith("confirm"))).toEqual([]);
  });

  test("a commit that the server does not show, a new message, and one PR that refuses", async () => {
    const h = server([LIB(), APP()]);
    h.s.blocked = [{ item: 510, reason: "unpushed", commit: "abc1234" }];
    h.s.postError[4] = "The server is busy.";
    expect(await h.post()).toBe(
      "1 of 3 replies went out: PR #105 of PROJ/app, Ada, src/52.ts:3. PR #104 of PROJ/lib, Ada, src/41.ts:3: The server is busy. PR #105 of PROJ/app, Ada, src/51.ts:3: The server does not show the commit abc1234 yet. Post the reply again later.",
    );
  });

  test("the server refuses a reply after the last check of the page: the text names its reason", async () => {
    const h = server([APP()]);
    h.s.blocked = [
      { item: 510, reason: "out-of-date" },
      { item: 520, reason: "resolved-since" },
    ];
    expect(await h.post(false)).toBe(
      "0 of 2 replies went out. PR #105 of PROJ/app, Ada, src/51.ts:3: The comment changed. PR #105 of PROJ/app, Ada, src/52.ts:3: The thread is resolved.",
    );
  });

  // The outbox checks a post without a clear answer first, so the text never posts twice (publish/outbox.ts retry).
  test("a post that failed goes out again through its own retry, never as a second post", async () => {
    const post = { id: 77, body: "🤖 Reply 41", error: "HTTP 500", unknown: false };
    const h = server([on(4, "lib", [row(41, { state: "failed", post })])]);
    expect(await h.post(false)).toBeNull();
    expect(h.calls).toEqual(["read", "read", "retry 77"]);
  });
});
