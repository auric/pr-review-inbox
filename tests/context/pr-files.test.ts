// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/jira-wait-attachments.md section 3 (WP-JA1): the automatic download of the Jira attachments of a PR at run start,
// against the fake Jira. No test calls a real server.
import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiraSource } from "../../src/server/context/jira";
import { autoDownload } from "../../src/server/context/pr-files";
import { taskContext } from "../../src/server/context/task-file";
import { openDb } from "../../src/server/storage/db";
import { type AttachmentMeta, type IssueContext, RUN_IMAGE_BYTES, RUN_TEXT_TOTAL } from "../../src/shared/dto";
import { key } from "../support/fake-bitbucket";
import { attachmentPath, type FakeJira, JIRA_TOKEN, logOf, pngOf, startFakeJira } from "../support/fake-jira";

console.log(`Code under test: ${Bun.resolveSync("../../src/server/context/pr-files", import.meta.dir)}`);

const root = mkdtempSync(join(tmpdir(), "rl-prfiles-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let jira: FakeJira;
let dir: string;
let db: Database;
let n = 0;
// Attachment requests that run at once, and the most of them.
let open = 0;
let most = 0;
beforeEach(() => {
  jira = startFakeJira();
  dir = join(root, `case-${n++}`);
  mkdirSync(dir);
  db = openDb(join(dir, "a.sqlite"));
  open = 0;
  most = 0;
});
afterEach(() => {
  jira.stop();
  db.close();
});

const pdfOf = (size: number) => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(size - 9, 0x20)]);
const source = () => createJiraSource({ baseUrl: jira.url, token: JIRA_TOKEN });
type File = { id: string; filename: string; mimeType: string | null; body: Uint8Array; size?: number };
const meta = (f: File): AttachmentMeta => ({
  id: f.id,
  filename: f.filename,
  mimeType: f.mimeType,
  size: f.size ?? f.body.length,
  created: null,
});
// Serves each file at its download path. gate: the answer waits for it.
function serve(files: File[], gate?: Promise<void>) {
  for (const f of files)
    jira.routes[key("GET", attachmentPath(f.id, f.filename))] = async () => {
      open++;
      most = Math.max(most, open);
      await (gate ?? Bun.sleep(5));
      open--;
      return { status: 200, body: f.body, headers: { "Content-Type": f.mimeType ?? "application/octet-stream" } };
    };
}
// The PR and its stored task texts. origin: the Jira origin of each text, the fake Jira when absent.
function prWith(issues: { key: string; files: File[]; origin?: string }[]): number {
  const { id } = db.query("INSERT INTO pull_request (project, repo, pr_id) VALUES ('PROJ', 'repo', 2) RETURNING id").get() as {
    id: number;
  };
  for (const i of issues) {
    const issue: IssueContext = {
      key: i.key,
      summary: "Flush",
      status: null,
      description: "",
      comments: [],
      commentsTotal: 0,
      truncated: false,
      format: "markdown",
      attachments: i.files.map(meta),
      origin: i.origin ?? new URL(jira.url).origin,
    };
    db.query("INSERT INTO task_context (pr, key, source, json, fetched_at) VALUES ($pr, $key, 'jira', $json, 0)").run({
      pr: id,
      key: i.key,
      json: JSON.stringify(issue),
    });
  }
  return id;
}
const downloads = () => jira.requests.filter((r) => r.startsWith("GET /secure/attachment/"));
const rows = () => db.query("SELECT key, att_id, include, excluded FROM task_attachment ORDER BY key, att_id").all();
const taskMd = (pr: number, auto: boolean) => taskContext(db, pr, dir, undefined, auto);

const SHOT: File = { id: "1", filename: "shot.png", mimeType: "image/png", body: pngOf(300) };
const NOTES: File = { id: "2", filename: "notes.log", mimeType: "text/plain", body: logOf(100) };
const SPEC: File = { id: "3", filename: "spec.pdf", mimeType: "application/pdf", body: pdfOf(1000) };

test("AC-JA2: each eligible file once, one at a time, inside the caps; task.md says Included as; a 404 logs one line", async () => {
  const sheet: File = { id: "4", filename: "plan.xlsx", mimeType: "application/vnd.ms-excel", body: logOf(10) };
  const huge: File = { id: "5", filename: "huge.png", mimeType: "image/png", body: pngOf(300), size: RUN_IMAGE_BYTES + 1 };
  const big: File = { id: "6", filename: "big.txt", mimeType: "text/plain", body: logOf(10), size: RUN_TEXT_TOTAL + 1 };
  const gone: File = { id: "7", filename: "gone.png", mimeType: "image/png", body: pngOf(300) };
  const other: File = { id: "8", filename: "other.png", mimeType: "image/png", body: pngOf(300) };
  serve([SHOT, NOTES, SPEC, sheet, huge, big, other]);
  const pr = prWith([
    { key: "ABC-1", files: [SHOT, NOTES, SPEC, sheet, huge, big, gone] },
    // A text from another Jira URL lists IDs that this Jira may give to other files.
    { key: "ABC-2", files: [other], origin: "https://old-jira.example.test" },
    // The same file under a second key goes to runs once, so it needs no second download.
    { key: "ABC-3", files: [SHOT] },
  ]);
  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    lines.push(a.map(String).join(" "));
  });
  try {
    expect(await autoDownload(db, dir, source(), pr, new AbortController().signal)).toEqual({ downloaded: 3, missed: 2 });
  } finally {
    spy.mockRestore();
  }
  expect(downloads()).toEqual([SHOT, NOTES, SPEC, gone].map((f) => `GET ${attachmentPath(f.id, f.filename)}`));
  expect(most).toBe(1);
  expect(lines.filter((l) => l.includes("Jira attachment"))).toEqual(["Jira attachment 7 of ABC-1: not downloaded: not_found"]);
  for (const l of lines) expect(l).not.toContain(JIRA_TOKEN);
  expect(rows()).toEqual(["1", "2", "3"].map((att_id) => ({ key: "ABC-1", att_id, include: 0, excluded: 0 })));
  const on = taskMd(pr, true);
  expect(on.attachments.map((a) => a.name)).toEqual(["1.png", "2.txt", "3.pdf"]);
  const text = on.files[0]?.text ?? "";
  for (const line of [
    "- shot.png: 300 bytes, image/png. Included as ./attachments/1.png.",
    "- notes.log: 100 bytes, text/plain. Included as ./attachments/2.txt.",
    "- spec.pdf: 1000 bytes, application/pdf. Included as ./attachments/3.pdf.",
    "- plan.xlsx: 10 bytes, application/vnd.ms-excel. Not downloaded.",
    "- gone.png: 300 bytes, image/png. Not downloaded.",
  ])
    expect(text).toContain(line);
  // Switch off: an automatic row keeps include 0, so only ticked files go to runs.
  expect(taskMd(pr, false).attachments).toEqual([]);
});

test("AC-JA3: a second run sends no download, and an unticked file stays out of later runs", async () => {
  serve([SHOT, NOTES]);
  const pr = prWith([{ key: "ABC-1", files: [SHOT, NOTES] }]);
  expect(await autoDownload(db, dir, source(), pr, new AbortController().signal)).toEqual({ downloaded: 2, missed: 0 });
  // The PUT route of an unticked box (routes.test.ts).
  db.query("UPDATE task_attachment SET include = 0, excluded = 1 WHERE att_id = '2'").run();
  const before = downloads().length;
  expect(await autoDownload(db, dir, source(), pr, new AbortController().signal)).toEqual({ downloaded: 0, missed: 0 });
  expect(downloads().length).toBe(before);
  const on = taskMd(pr, true);
  expect(on.attachments.map((a) => a.name)).toEqual(["1.png"]);
  expect(on.files[0]?.text).toContain("- notes.log: 100 bytes, text/plain. Not included.");
});

test("the deadline ends the wait; no file starts after it; the open download stores its row for the next run", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  serve([SHOT, NOTES], gate);
  const pr = prWith([{ key: "ABC-1", files: [SHOT, NOTES] }]);
  const deadline = new AbortController();
  const run = autoDownload(db, dir, source(), pr, deadline.signal);
  for (const end = Date.now() + 10_000; open === 0; await Bun.sleep(10))
    if (Date.now() > end) throw new Error("the first download never reached Jira");
  deadline.abort();
  expect(await run).toEqual({ downloaded: 0, missed: 2 });
  release();
  for (const end = Date.now() + 10_000; !rows().length; await Bun.sleep(10))
    if (Date.now() > end) throw new Error("the late download stored no row");
  expect(rows()).toEqual([{ key: "ABC-1", att_id: "1", include: 0, excluded: 0 }]);
  expect(downloads()).toEqual([`GET ${attachmentPath("1", "shot.png")}`]);
  // An aborted signal starts no download.
  expect(await autoDownload(db, dir, source(), pr, AbortSignal.abort())).toEqual({ downloaded: 0, missed: 1 });
  expect(downloads().length).toBe(1);
});

// wait-for-slot.md section 3: a review, an Explain, and a description of one PR can start in the same moment.
test("two runs of one PR that start together share each download, and neither misses a file", async () => {
  serve([SHOT, NOTES]);
  const pr = prWith([{ key: "ABC-1", files: [SHOT, NOTES] }]);
  const got = await Promise.all([1, 2].map(() => autoDownload(db, dir, source(), pr, new AbortController().signal)));
  // Control mutation: without downloadShared, one run gets "busy" and misses a file.
  expect(got.map((r) => r.missed)).toEqual([0, 0]);
  expect(downloads()).toHaveLength(2);
  expect(rows()).toHaveLength(2);
});
