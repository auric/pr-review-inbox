// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/build-record.md section 15.3 (BR5): "Push and post K replies" of a part with several PRs. A failed push posts
// nothing. The replies of each PR go to that PR. A fake fetch stands for the server.
import { afterEach, expect, test } from "bun:test";
import type { PartCommentsDto } from "../../src/shared/dto";

// src/web/api.ts reads the session token of the page at import.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { acceptedReplies, postReplies } = await import("../../src/web/tasks/data");
if (stub) delete g.document;

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

const pr = (id: number, repo: string): PartCommentsDto => ({
  pr: id,
  project: "PROJ",
  repo,
  prId: id + 100,
  sort: null,
  groups: [],
  accepted: 1,
  fresh: [],
});
const PRS = [pr(4, "lib"), pr(5, "app")];

// plans: the reply items of the post plan of each PR, or an error text.
function server(plans: Record<number, number[] | string>) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const [, id, what] = /prs\/(\d+)\/([\w-]+)/.exec(String(input)) ?? [];
    calls.push(
      `${what} ${id}${init?.body ? ` ${JSON.stringify(JSON.parse(String(init.body)).items.map((x: { id: number }) => x.id))}` : ""}`,
    );
    if (what === "confirm") return Response.json({ posts: [] }, { status: 201 });
    const plan = plans[Number(id)] as number[] | string;
    if (typeof plan === "string") return Response.json({ error: plan }, { status: 409 });
    return Response.json({ posts: plan.map((x) => ({ destination: { kind: "reply" }, items: [{ id: x, revision: 0 }] })) });
  }) as typeof fetch;
  return calls;
}

test("the push goes first, then each PR gets its own replies", async () => {
  const calls = server({ 4: [41], 5: [51, 52] });
  expect(await postReplies(PRS, true, async () => calls.push("push"))).toBeNull();
  expect(calls).toEqual(["push", "post-plan 4", "confirm 4 [41]", "post-plan 5", "confirm 5 [51,52]"]);
});

test("a failed push posts no reply of any PR", async () => {
  const calls = server({ 4: [41], 5: [51] });
  const push = async () => {
    throw new Error("The push of PROJ/lib failed.");
  };
  await expect(postReplies(PRS, true, push)).rejects.toThrow("The push of PROJ/lib failed.");
  expect(calls).toEqual([]);
});

test("a PR that cannot post names itself and does not stop the other PR", async () => {
  const calls = server({ 4: "The server is busy.", 5: [51] });
  expect(await postReplies(PRS, true, null)).toBe("PR #104 of PROJ/lib: The server is busy.");
  expect(calls).toEqual(["post-plan 4", "post-plan 5", "confirm 5 [51]"]);
  server({ 4: [], 5: [51] });
  expect(await postReplies(PRS, true, null)).toBe(
    "The replies on PR #104 of PROJ/lib wait until the server shows the pushed commits. Post them again later.",
  );
  // One PR keeps the text without a name.
  server({ 5: [] });
  expect(await postReplies([pr(5, "app")], false, null)).toBe(
    "The replies wait until the server shows the pushed commits. Post them again later.",
  );
});

// The button counts only the replies that can post, so its confirm lists the same ones.
test("the confirm leaves out an accepted reply that is out of date, and keeps one that waits for the push", async () => {
  const item = (id: number, status = "accepted") => ({ id, status, body: `Reply ${id}` });
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    Response.json(
      String(input).includes("reply-drafts")
        ? [item(1), item(2), item(3), item(4, "new")]
        : {
            posts: [],
            blocked: [
              { item: 1, reason: "out-of-date" },
              { item: 2, reason: "resolved-since" },
              { item: 3, reason: "unpushed" },
            ],
          },
    )) as typeof fetch;
  expect((await acceptedReplies(4)).map((x) => x.id)).toEqual([3]);
});
