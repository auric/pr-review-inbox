// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The downloads of the Jira attachments of a PR (plan r3 S-ATT): the Download click and the automatic download at run start
// (docs/plans/review-v2/jira-wait-attachments.md section 3) share one path, so the PR cap counts both.
import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { type AttachmentMeta, MAX_ATTACHMENT_BYTES, MAX_PR_ATTACHMENT_BYTES } from "../../shared/dto";
import { log } from "../log";
import { within } from "../review/notes";
import { resolveFile, safeName, store, taskDir } from "./attachments";
import { ContextError, type ContextSource } from "./source";
import { autoPlan } from "./task-file";

// A task_attachment row of a downloaded file.
export type PrFileRow = {
  att_id: string;
  filename: string;
  size: number;
  file: string;
  sha256: string;
  image: number;
  text: number;
  include: number;
  downloaded_at: number;
};

// tooBig: over MAX_ATTACHMENT_BYTES. prCap: the PR would pass MAX_PR_ATTACHMENT_BYTES. busy: the same file downloads. noTask: the task
// text went away during the download.
export type PrFileResult =
  | { type: "ok"; row: PrFileRow; pdf: boolean }
  | { type: "tooBig" }
  | { type: "prCap" }
  | { type: "busy" }
  | { type: "noTask" }
  | { type: "failed"; error: ContextError };

// Bytes of the downloads that run, per database and PR row ID. The PR cap counts them.
const running = new WeakMap<Database, Map<number, number>>();

// Downloads one listed attachment of a fetched task and stores its row with include 0. A new download of a row keeps its excluded value.
// Throws other errors than the ContextError of the download.
export async function downloadPrFile(
  db: Database,
  dataDir: string,
  jira: ContextSource,
  pr: number,
  key: string,
  meta: AttachmentMeta,
): Promise<PrFileResult> {
  const att = meta.id;
  if (meta.size > MAX_ATTACHMENT_BYTES) return { type: "tooBig" };
  const bytes = running.get(db) ?? new Map<number, number>();
  running.set(db, bytes);
  const { used } = db
    .query("SELECT COALESCE(SUM(size), 0) AS used FROM task_attachment WHERE pr = $pr AND NOT (key = $key AND att_id = $att)")
    .get({ pr, key, att }) as { used: number };
  if (used + (bytes.get(pr) ?? 0) + meta.size > MAX_PR_ATTACHMENT_BYTES) return { type: "prCap" };
  const file = `${taskDir(db, pr, key)}/${att}-${safeName(meta.filename)}`;
  bytes.set(pr, (bytes.get(pr) ?? 0) + meta.size);
  let made: Awaited<ReturnType<typeof store>>;
  try {
    made = await store(dataDir, file, (write) => jira.download(meta, write));
  } catch (e) {
    if (e instanceof ContextError) return { type: "failed", error: e };
    if ((e as { code?: unknown }).code === "EEXIST") return { type: "busy" };
    throw e;
  } finally {
    const left = (bytes.get(pr) ?? 0) - meta.size;
    if (left > 0) bytes.set(pr, left);
    else bytes.delete(pr);
  }
  const row: PrFileRow = {
    att_id: att,
    filename: meta.filename,
    size: meta.size,
    file,
    sha256: made.sha256,
    image: made.image ? 1 : 0,
    text: made.text ? 1 : 0,
    include: 0,
    downloaded_at: Date.now(),
  };
  // The task can go away during the download. mime: the media type that Jira lists, for display only. image and text come from the
  // file bytes.
  const saved = db.transaction(() => {
    if (db.query("SELECT 1 FROM task_context WHERE pr = $pr AND key = $key").get({ pr, key }) === null) return false;
    db.query(
      `INSERT INTO task_attachment (pr, key, att_id, filename, mime, size, file, sha256, image, text, include, downloaded_at)
        VALUES ($pr, $key, $att, $filename, $mime, $size, $file, $sha256, $image, $text, 0, $at)
        ON CONFLICT (pr, key, att_id) DO UPDATE SET filename = excluded.filename, mime = excluded.mime, size = excluded.size,
          file = excluded.file, sha256 = excluded.sha256, image = excluded.image, text = excluded.text, include = 0,
          downloaded_at = excluded.downloaded_at`,
    ).run({
      pr,
      key,
      att,
      filename: meta.filename,
      mime: meta.mimeType,
      size: meta.size,
      file,
      sha256: row.sha256,
      image: row.image,
      text: row.text,
      at: row.downloaded_at,
    });
    return true;
  })();
  if (!saved) {
    rmSync(resolveFile(dataDir, file) as string, { force: true });
    return { type: "noTask" };
  }
  return { type: "ok", row, pdf: made.pdf };
}

// The downloads that run starts make now, by PR, task, and attachment. A review, an Explain, and a description of one PR can start
// together, and each needs the file. Without the share, the later run gets "busy" and misses it.
const starts = new WeakMap<Database, Map<string, Promise<PrFileResult>>>();
function downloadShared(db: Database, dataDir: string, jira: ContextSource, pr: number, key: string, meta: AttachmentMeta) {
  const open = starts.get(db) ?? new Map<string, Promise<PrFileResult>>();
  starts.set(db, open);
  const id = `${pr} ${key} ${meta.id}`;
  const running = open.get(id);
  if (running) return running;
  const made = downloadPrFile(db, dataDir, jira, pr, key, meta).finally(() => open.delete(id));
  open.set(id, made);
  return made;
}

// missed: the files of autoPlan that the run does not get: a failed download, a cap of downloadPrFile, the deadline, or a stale text.
export type AutoDownload = { downloaded: number; missed: number };

// jira-wait-attachments.md section 3: the download at run start, one file at a time. until: the deadline of the caller. No download
// starts after it. A download that runs at the deadline goes on and stores its row for the next run. A row sends no request. It never
// rejects.
export async function autoDownload(
  db: Database,
  dataDir: string,
  jira: ContextSource,
  pr: number,
  until: AbortSignal,
): Promise<AutoDownload> {
  let plan: ReturnType<typeof autoPlan>;
  try {
    plan = autoPlan(db, pr, dataDir, jira.origin);
  } catch (e) {
    log(`Jira attachments of PR row ${pr}: cannot read the rows: ${(e as Error)?.name}`);
    return { downloaded: 0, missed: 0 };
  }
  const out: AutoDownload = { downloaded: 0, missed: plan.stale };
  for (const [n, { key, meta }] of plan.files.entries()) {
    if (until.aborted) {
      out.missed += plan.files.length - n;
      break;
    }
    const skip = (why: string) => {
      log(`Jira attachment ${meta.id} of ${key}: not downloaded: ${why}`);
      out.missed++;
    };
    try {
      // A click can store the file after the plan.
      if (db.query("SELECT 1 FROM task_attachment WHERE pr = $pr AND key = $key AND att_id = $att").get({ pr, key, att: meta.id }))
        continue;
      const r = await within(downloadShared(db, dataDir, jira, pr, key, meta), until);
      if (r.type === "ok") out.downloaded++;
      else skip(r.type === "failed" ? r.error.kind : r.type);
    } catch (e) {
      if (until.aborted) {
        out.missed += plan.files.length - n;
        break;
      }
      skip((e as Error)?.name);
    }
  }
  return out;
}
