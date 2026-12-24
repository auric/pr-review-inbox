// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Two copies of the app never use one data folder (src/server/data-lock.ts). Each test runs main.ts in its own process.
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbPath, writeConfig } from "../../src/server/config";
import { FAKE_USER, startFakeBitbucket } from "../support/fake-bitbucket";

const MAIN = join(import.meta.dir, "../../src/server/main.ts");
const START_MS = 30_000;
const root = mkdtempSync(join(tmpdir(), "rl-lock-"));
const fake = startFakeBitbucket();
const env: Record<string, string> = {};
const procs: Bun.Subprocess<"ignore", "pipe", "pipe">[] = [];

beforeAll(() => {
  // An empty PATH keeps the real claude CLI out of the start-up runner check. Windows spells the name "Path".
  const path = join(root, "path");
  mkdirSync(path);
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && k.toUpperCase() !== "PATH" && !k.startsWith("REVIEW_LOOP_")) env[k] = v;
  // The dev origin needs no built UI. Port 0 gives each copy its own port.
  Object.assign(env, { PATH: path, REVIEW_LOOP_PORT: "0", REVIEW_LOOP_SECRETS: "memory", REVIEW_LOOP_DEV_ORIGIN: "http://127.0.0.1:9" });
});

async function kill(p: Bun.Subprocess) {
  p.kill("SIGKILL");
  await Promise.race([p.exited, Bun.sleep(5_000)]);
}
afterEach(async () => {
  for (const p of procs.splice(0)) await kill(p);
});
afterAll(() => {
  fake.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// url: the address of the start line, or null when the process ended without one.
function start(dir: string) {
  const p = Bun.spawn([process.execPath, MAIN], {
    cwd: root,
    env: { ...env, REVIEW_LOOP_DATA_DIR: dir },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.push(p);
  const url = (async () => {
    let out = "";
    const decoder = new TextDecoder();
    const reader = p.stdout.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return null;
      out += decoder.decode(value, { stream: true });
      const m = /PR Review Inbox \([^)]+\): (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
      if (m) return m[1] as string;
    }
  })();
  return { p, url: Promise.race([url, Bun.sleep(START_MS).then(() => "timeout")]) };
}

test(
  "a second copy on another port names the first one and ends before it touches the database",
  async () => {
    const dir = join(root, "two");
    writeConfig(dir, { baseUrl: fake.url, userSlug: FAKE_USER, notifications: false });
    const first = await start(dir).url;
    expect(first).toStartWith("http://");
    expect((await fetch(`${first}api/runs`)).status).toBe(200);
    // The start of the app ends each run row that is still "running".
    const db = new Database(dbPath(dir, fake.url));
    db.run("PRAGMA busy_timeout = 5000");
    db.run("INSERT INTO pull_request (project, repo, pr_id) VALUES ('PROJ', 'repo', 1)");
    db.run(`INSERT INTO review_run (pr, kind, profile, profile_name, profile_revision, note, idem_key, source_head, target_head, status, started_at)
      VALUES (1, 'review', 'p', 'p', '', '', 'k', 'a', 'b', 'running', 1)`);
    try {
      const second = start(dir);
      expect(await second.url).toBeNull();
      expect(await second.p.exited).toBe(1);
      const said = await new Response(second.p.stderr).text();
      expect(said).toContain(`PR Review Inbox already runs with this data folder. Open ${first}`);
      expect(said).not.toContain("REVIEW_LOOP_PORT");
      expect(db.query("SELECT status FROM review_run").all()).toEqual([{ status: "running" }]);
      expect((await fetch(`${first}api/runs`)).status).toBe(200);
    } finally {
      db.close();
    }
  },
  2 * START_MS,
);

test(
  "a killed app leaves no lock, and a start waits for the copy that ends now",
  async () => {
    const dir = join(root, "again");
    const first = start(dir);
    expect(await first.url).toStartWith("http://");
    await kill(first.p);
    const second = start(dir);
    expect(await second.url).toStartWith("http://");
    // A quick restart: the next copy starts while the old one still runs.
    const third = start(dir);
    await Bun.sleep(1_000);
    await kill(second.p);
    expect(await third.url).toStartWith("http://");
  },
  3 * START_MS,
);
