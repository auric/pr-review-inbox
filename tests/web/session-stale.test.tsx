// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// After a restart of the app the server answers 403 with the plain text session_stale. The calls that read their own errors show the
// sentence of read() in shell/data.ts, never the code. A fake fetch, no server.
import { afterAll, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { useNoteSend } = await import("../../src/web/pr/Notes");
const { setThreadResolved } = await import("../../src/web/publish/data");
if (stub) delete g.document;

const TEXT = "The service restarted. Reload the page.";
const stale = () => new Response("session_stale", { status: 403 });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
let answer = stale;
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => answer()) as unknown as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

let send: ReturnType<typeof useNoteSend>;
function Probe() {
  send = useNoteSend(1);
  return null;
}

describe("session_stale", () => {
  test("a note save shows the sentence, and its other answers stay", async () => {
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(await send(async () => stale())).toEqual({ note: null, error: TEXT });
    expect(await send(async () => json(400, { error: "Invalid note." }))).toEqual({ note: null, error: "Invalid note." });
    expect(await send(async () => json(409, { error: "The note is deleted." }))).toEqual({ note: null, error: "The note is deleted." });
    expect((await send(async () => json(409, { error: "x", note: { id: 3 } }))).error).toContain("The note changed in another place.");
  });

  test("a resolve shows the sentence, and a refusal keeps its reason", async () => {
    const input = { thread: 1, resolved: true, seen: 1 };
    answer = stale;
    expect(await setThreadResolved(1, input)).toEqual({ error: TEXT, reason: null });
    answer = () => json(403, { error: "No right.", reason: "forbidden" });
    expect(await setThreadResolved(1, input)).toEqual({ error: "No right.", reason: "forbidden" as never });
  });
});
