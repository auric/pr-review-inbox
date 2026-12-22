// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Save the note" while a step of the task moves the version (src/web/tasks/data.ts saveNote). A fake fetch stands for the server.
import { afterEach, expect, test } from "bun:test";
import type { TaskDto } from "../../src/shared/dto";
import { task } from "../support/task-samples";

// src/web/api.ts reads the session token of the page at import.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { send } = await import("../../src/web/tasks/data");
if (stub) delete g.document;

console.log(`task-note-save.test.ts imported from ${Bun.resolveSync("../../src/web/tasks/data", import.meta.dir)}`);

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

const CHANGED = "The task changed on another page. Check it again.";
const seen = task({ note: "Old." });

// The task on the server. step: each GET is followed by one more version, as when steps start all the time.
function server(row: { version: number; note: string | null; closed?: boolean }, step = false) {
  const calls: string[] = [];
  globalThis.fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      calls.push("get");
      const now = { ...row };
      if (step) row.version++;
      return Response.json(now);
    }
    const put = JSON.parse(String(init?.body)) as { version: number; note: string };
    calls.push(`put ${put.version}`);
    if (row.closed) return Response.json({ error: "The task is closed." }, { status: 409 });
    if (put.version !== row.version) return Response.json({ error: CHANGED }, { status: 409 });
    row.version++;
    row.note = put.note;
    return Response.json(row);
  }) as typeof fetch;
  return calls;
}

const save = () => send(seen, { kind: "note", note: "Use tabs." });

test("a step that moved the version does not refuse the note", async () => {
  const row = { version: 4, note: "Old." };
  const calls = server(row);
  expect((await save()).note).toBe("Use tabs.");
  expect(calls).toEqual(["put 3", "get", "put 4"]);
});

test("a note that another page changed stays, and the save is refused", async () => {
  const row = { version: 4, note: "From another page." };
  const calls = server(row);
  await expect(save()).rejects.toThrow(CHANGED);
  expect(calls).toEqual(["put 3", "get"]);
  expect(row.note).toBe("From another page.");
});

test("a refusal without a new version is not sent again, and the tries have a limit", async () => {
  const closed = server({ version: 3, note: "Old.", closed: true });
  await expect(save()).rejects.toThrow("The task is closed.");
  expect(closed).toEqual(["put 3", "get"]);
  const busy = server({ version: 4, note: "Old." }, true);
  await expect(save()).rejects.toThrow(CHANGED);
  expect(busy.filter((c) => c.startsWith("put"))).toHaveLength(3);
});

test("ux-audit-2026-12-22.md finding 10: Close stops a task that builds first, and sends its new version", async () => {
  const at = (state: TaskDto["state"], stopped: { status: number; body: unknown }) => {
    const calls: [string, unknown][] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url), "http://127.0.0.1").pathname;
      calls.push([path, JSON.parse(String(init?.body))]);
      return path.endsWith("/stop") ? Response.json(stopped.body, { status: stopped.status }) : Response.json({ id: 1, state: "done" });
    }) as typeof fetch;
    return { calls, close: () => send({ ...seen, state }, { kind: "close" }) };
  };
  const built = at("implementing", { status: 200, body: { id: 1, version: 5, state: "stopped" } });
  expect((await built.close()).state).toBe("done");
  expect(built.calls).toEqual([
    ["/api/tasks/1/stop", { version: 3 }],
    ["/api/tasks/1/close", { version: 5 }],
  ]);
  const ready = at("ready", { status: 500, body: {} });
  await ready.close();
  expect(ready.calls).toEqual([["/api/tasks/1/close", { version: 3 }]]);
  // A refused Stop closes nothing.
  const refused = at("implementing", { status: 409, body: { error: CHANGED } });
  await expect(refused.close()).rejects.toThrow(CHANGED);
  expect(refused.calls).toHaveLength(1);
});
