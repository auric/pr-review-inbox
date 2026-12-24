// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// One copy of the app per data folder. A second copy would end the runs of the first one and delete their folders.
import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A restart can begin while the old copy still ends its runs.
const WAIT_MS = 5_000;

export type DataLock =
  // setUrl: the address of this copy, for the message of a second one.
  | { ok: true; setUrl: (url: string) => void }
  // url: the address of the copy that holds the folder. null: it did not write one yet.
  | { ok: false; url: string | null };

// Takes the lock until the process ends. SQLite locks app.lock with a file lock of the OS (LockFileEx, fcntl), which the OS frees when the
// process ends in any way. The transaction writes nothing, so app.lock stays empty, and its presence means nothing.
export function lockDataDir(dir: string): DataLock {
  mkdirSync(dir, { recursive: true });
  const urlFile = join(dir, "app.url");
  const db = new Database(join(dir, "app.lock"), { create: true });
  try {
    db.run(`PRAGMA busy_timeout = ${WAIT_MS}`);
    db.run("BEGIN EXCLUSIVE");
  } catch (e) {
    db.close();
    if ((e as { code?: string }).code !== "SQLITE_BUSY") throw e;
    try {
      return { ok: false, url: readFileSync(urlFile, "utf8") };
    } catch {
      return { ok: false, url: null };
    }
  }
  // The open transaction holds the lock. The listener keeps db in use, so the garbage collector does not close it.
  process.on("exit", () => db.close());
  // The address of an earlier copy.
  rmSync(urlFile, { force: true });
  return { ok: true, setUrl: (url) => writeFileSync(urlFile, url) };
}
