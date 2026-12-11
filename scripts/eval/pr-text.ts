// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Marks each local case whose PR text belongs to another head (docs/plans/review-v2/measurement.md B7). The set builder stores the PR
// description of its database read, so a case of an older head can hold a text of later commits.
// Usage: bun run eval:pr-text -- [--db <db-*.sqlite>]
// It reads a temp copy of the database and the case files of REVIEW_LOOP_EVAL_LOCAL. It writes pr-text.json into each label folder.
// A frozen set (eval:local --freeze): it marks only the new cases, and it writes only pr-text.json at the root of the label store.
// Exit codes: 0 done, 1 an error, 2 a usage error.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
    // The IDs of the copied cases of a frozen set (MANIFEST.json frozen.ids). null: no frozen set.
    let copied: Set<string> | null;
    try {
      // The app can write during the copy.
      const check = db.query("PRAGMA quick_check").get() as { quick_check: string };
      if (check.quick_check !== "ok") throw new Error("The database copy fails quick_check. Try again.");
      const m = JSON.parse(readFileSync(join(set, "MANIFEST.json"), "utf8")) as { createdAt: string; frozen?: { ids?: string[] } };
      if (m.frozen && !Array.isArray(m.frozen.ids))
        throw new Error("MANIFEST.json of the frozen set does not list its copied cases. Build the set again with eval:local --freeze.");
      copied = m.frozen ? new Set(m.frozen.ids) : null;
      // A copied case holds the PR text of its own build (local.ts --freeze), so createdAt of this MANIFEST.json says nothing about it.
      marks = prTextMarks(
        db,
        setCases(set).filter((c) => !copied?.has(c.id)),
        Date.parse(m.createdAt),
      );
    } finally {
      db.close();
    }
    const labels = join(set, "labels");
    const write = (target: string, file: PrTextFile) => {
      writeFileSync(`${target}.tmp`, `${JSON.stringify(file, null, 2)}\n`);
      renameSync(`${target}.tmp`, target);
    };
    const all = Object.values(marks.cases);
    const found = `PR text from another head: ${all.length} cases, ${all.filter((x) => x.sure === false).length} not sure.`;
    if (copied) {
      // A frozen set: only the root file changes (label.ts readMarks), so each label folder of the old set keeps its bytes. The root
      // entry of a copied case stays.
      const root = join(labels, PR_TEXT_FILE);
      const old = existsSync(root) ? (JSON.parse(readFileSync(root, "utf8")) as PrTextFile).cases : {};
      const kept = Object.entries(old).filter(([id]) => copied?.has(id));
      mkdirSync(labels, { recursive: true });
      write(root, { format: 1, cases: { ...Object.fromEntries(kept), ...marks.cases } });
      console.log(`${found} Written to the root file of the label store. The ${copied.size} copied cases keep their marks.`);
      return 0;
    }
    const keys = existsSync(labels) ? readdirSync(labels, { withFileTypes: true }).filter((d) => d.isDirectory()) : [];
    for (const k of keys) write(join(labels, k.name, PR_TEXT_FILE), marks);
    console.log(`${found} Written to ${keys.length} label folders.`);
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  } finally {
    removePathSync(tmp);
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
