// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";

// Bun 1.x ignores the maxRetries and retryDelay options of rm and rmSync. A path that a live or just-killed process holds on Windows gives EBUSY at once.
// The codes are the Node retry set (EBUSY, EMFILE, ENFILE, ENOTEMPTY, EPERM) plus EACCES.
const BUSY = new Set(["EBUSY", "EMFILE", "ENFILE", "ENOTEMPTY", "EPERM", "EACCES"]);

// retries: the tries after the first one. delayMs: a constant wait between tries; Node's default retryDelay is 100.
export type RemoveOptions = { recursive?: boolean; retries?: number; delayMs?: number };

type Remove = (path: string, o: { recursive: boolean; force: true }) => void;
type RemoveAsync = (path: string, o: { recursive: boolean; force: true }) => Promise<void>;

const busy = (e: unknown) => BUSY.has((e as NodeJS.ErrnoException)?.code ?? "");

// Removes path like rmSync(path, { recursive, force: true }). It throws the last error after the retries.
export function removePathSync(
  path: string,
  { recursive = true, retries = 3, delayMs = 100 }: RemoveOptions = {},
  remove: Remove = rmSync,
  sleep: (ms: number) => void = Bun.sleepSync,
) {
  for (let i = 0; ; i++) {
    try {
      return remove(path, { recursive, force: true });
    } catch (e) {
      if (i >= retries || !busy(e)) throw e;
      sleep(delayMs);
    }
  }
}

// The async form of removePathSync. It does not block the event loop between tries.
export async function removePath(
  path: string,
  { recursive = true, retries = 3, delayMs = 100 }: RemoveOptions = {},
  removeFn: RemoveAsync = rm,
  sleep: (ms: number) => Promise<unknown> = Bun.sleep,
) {
  for (let i = 0; ; i++) {
    try {
      return await removeFn(path, { recursive, force: true });
    } catch (e) {
      if (i >= retries || !busy(e)) throw e;
      await sleep(delayMs);
    }
  }
}
