// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import type { Context } from "hono";
import { type SSEStreamingApi, streamSSE } from "hono/streaming";

// reset: the database changed, so each tab refetches every query.
export type LiveEvent = "changed" | "events" | "reset";
export type Live = ReturnType<typeof createLive>;

// The heartbeat must stay below the Bun.serve idleTimeout (30 s), or Bun closes the stream.
export function createLive(heartbeatMs = 15_000) {
  const subscribers = new Set<SSEStreamingApi>();
  const listeners = new Set<(tasks: number[]) => void>();

  return {
    size: () => subscribers.size,
    broadcast(event: LiveEvent, data: unknown) {
      const message = { event, data: JSON.stringify(data) };
      for (const stream of subscribers) stream.writeSSE(message).catch(() => subscribers.delete(stream));
      const tasks = event === "changed" ? (data as { tasks?: number[] }).tasks : undefined;
      if (tasks?.length) for (const f of listeners) f(tasks);
    },
    // f gets the tasks of each "changed" notice, also without an open tab. The caller of broadcast waits for f, so f must return at once.
    onTasks(f: (tasks: number[]) => void) {
      listeners.add(f);
    },
    handler: (c: Context) =>
      streamSSE(c, async (stream) => {
        subscribers.add(stream);
        stream.onAbort(() => {
          subscribers.delete(stream);
        });
        // The first ping flushes the headers at once. The Vite dev proxy holds them until the first body bytes.
        while (!stream.aborted) {
          await stream.write(": ping\n\n");
          await stream.sleep(heartbeatMs);
        }
      }),
  };
}
