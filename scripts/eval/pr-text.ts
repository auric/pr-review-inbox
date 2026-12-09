// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Marks each local case whose PR text belongs to another head (docs/plans/review-v2/measurement.md B7). The set builder stores the PR
// description of its database read, so a case of an older head can hold a text of later commits.
// Usage: bun run eval:pr-text -- [--db <db-*.sqlite>]
// It reads a temp copy of the database and the case files of REVIEW_LOOP_EVAL_LOCAL. It writes pr-text.json into each label folder.
// Exit codes: 0 done, 1 an error, 2 a usage error.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { dataDir } from "../../src/server/config";
import { removePathSync } from "../../src/server/remove";
import { localDir } from "./cases";
import { PR_TEXT_FILE, type PrTextFile } from "./label";
import { liveDb } from "./local";

const USAGE = "Usage: bun run eval:pr-text -- [--db <db-*.sqlite>]";

export type PrTextCase = { id: string; group: string; head: string };

// at: the time of the database read of the set build (MANIFEST.json createdAt; the build takes seconds).
// A PR that Bitbucket last updated before at kept its row, so its source head then is its source head now.
// A later update can move the head. A commit with an author time from at on did not exist at the read, so the head then is at most the
// newest PR commit with an earlier author time. When that commit is the case head, the head did not move. Else the head then is
// unknown, and the mark has sure false with the source head of today.
export function prTextMarks(db: Database, cases: PrTextCase[], at: number): PrTextFile {
  const out: PrTextFile = { format: 1, cases: {} };
  const row = db.query("SELECT source_head AS head, updated_date AS updated FROM pull_request WHERE id = ?");
  const newest = db.query("SELECT hash FROM pr_commit WHERE pr = ? AND ts < ? ORDER BY ord LIMIT 1");
  for (const c of cases) {
    const pr = /^pr(\d+)$/.exec(c.group)?.[1];
    const p = pr === undefined ? null : (row.get(Number(pr)) as { head: string | null; updated: number | null } | null);
    if (!p?.head || p.head === c.head) continue;
    if (p.updated !== null && p.updated < at) {
      out.cases[c.id] = { head: c.head, prHead: p.head };
      continue;
    }
    const bound = (newest.get(Number(pr), at) as { hash: string } | null)?.hash;
    if (bound !== c.head) out.cases[c.id] = { head: c.head, prHead: p.head, sure: false };
  }
  return out;
}

// The cases of the plain set. A re-review case has no label folder of its own set here.
export function setCases(dir: string): PrTextCase[] {
  const root = join(dir, "cases");
  return readdirSync(root).map((id) => {
    const c = JSON.parse(readFileSync(join(root, id, "case.json"), "utf8")) as { id: string; group?: string; bundle: { head: string } };
    return { id: c.id, group: c.group ?? "", head: c.bundle.head };
  });
}

export async function main(argv: string[]): Promise<number> {
  let v: { db?: string };
  try {
    v = parseArgs({ args: argv, strict: true, allowPositionals: false, options: { db: { type: "string" } } }).values;
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const appDb = v.db ?? liveDb(dataDir());
  if (!appDb || !existsSync(appDb)) {
    console.error(`No database file. Pass --db.\n${USAGE}`);
    return 2;
  }
  const set = localDir();
  const tmp = mkdtempSync(join(tmpdir(), "rl-eval-prtext-"));
  try {
    // A read-only open of a WAL database still makes -shm and -wal files beside it. The temp copy keeps them out of the data folder.
    const file = join(tmp, "db.sqlite");
    copyFileSync(resolve(appDb), file);
    if (existsSync(`${appDb}-wal`)) copyFileSync(`${appDb}-wal`, `${file}-wal`);
    const db = new Database(file, { readonly: true });
    let marks: PrTextFile;
    try {
      // The app can write during the copy.
      const check = db.query("PRAGMA quick_check").get() as { quick_check: string };
      if (check.quick_check !== "ok") throw new Error("The database copy fails quick_check. Try again.");
      const { createdAt } = JSON.parse(readFileSync(join(set, "MANIFEST.json"), "utf8")) as { createdAt: string };
      marks = prTextMarks(db, setCases(set), Date.parse(createdAt));
    } finally {
      db.close();
    }
    const labels = join(set, "labels");
    const keys = existsSync(labels) ? readdirSync(labels, { withFileTypes: true }).filter((d) => d.isDirectory()) : [];
    for (const k of keys) {
      const target = join(labels, k.name, PR_TEXT_FILE);
      writeFileSync(`${target}.tmp`, `${JSON.stringify(marks, null, 2)}\n`);
      renameSync(`${target}.tmp`, target);
    }
    const all = Object.values(marks.cases);
    console.log(
      `PR text from another head: ${all.length} cases, ${all.filter((m) => m.sure === false).length} not sure. Written to ${keys.length} label folders.`,
    );
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  } finally {
    removePathSync(tmp);
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
