// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// context/task.md of a run (plan r2 WP0): the imported task text of the PR. The workspace puts the UNTRUSTED banner before it.
// Plan r3 S-ATT: task.md lists every attachment. The included ones go to context/attachments/. autoPlan picks the files that the
// automatic download at run start gets (docs/plans/review-v2/jira-wait-attachments.md section 3).
// docs/plans/review-v2/spec.md section 6.17: a Build task has its own files (task_file), with or without a PR.
// spec.md section 6.20.3: a task that builds its Jira sub-tasks also gets context/subtasks.md. The files of a sub-task go to
// context/attachments/<sub-task key>/.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { oneLine } from "../../shared/consult";
import {
  type AttachmentMeta,
  type IssueContext,
  type IssueLink,
  listedKind,
  listedOnly,
  RUN_IMAGE_BYTES,
  RUN_IMAGES,
  RUN_PDF_BYTES,
  RUN_PDF_TOTAL,
  RUN_TEXT_BYTES,
  RUN_TEXT_TOTAL,
} from "../../shared/dto";
import { type FoundItem, foundItem } from "../../shared/task";
import { log } from "../log";
import type { AttachmentFile, ContextFile } from "../review/workspace";
import { type Raster, resolveFile, sniffFile } from "./attachments";
import { CAPS } from "./jira";
import { ATTACHMENT_IMAGE } from "./markdown";
import { ContextError, type ContextSource, type IssueParent } from "./source";

export const TASK_FILE = "task.md";
export const SUBTASKS_FILE = "subtasks.md";

const SOURCES: Record<string, string> = { jira: "Jira" };
const MB = 1024 * 1024;

type TaskRow = { key: string; source: string; json: string; fetched_at: number };
type FileRow = {
  att_id: string;
  filename: string;
  // The media type that Jira lists, for display only. The kind comes from the file bytes.
  mime: string | null;
  size: number;
  file: string;
  text: number;
  include: number;
  // task_attachment only: 1 after the user cleared the box (jira-wait-attachments.md section 3).
  excluded?: number;
  // task_file only: the sub-task key of the file. null: the task key.
  issue?: string | null;
};
const FILE_COLUMNS = "att_id, filename, mime, size, file, text, include";

// jira-context.md section 4.5: the lines of the WP-JC1 fields. A row without them gives no line, so an old row keeps its bytes. The
// read caps of jira.ts apply again, because the eval overlay file also gives rows.
const listLine = (name: string, v: string[] | undefined) =>
  v?.length ? [`- ${name}: ${v.slice(0, CAPS.list).map(oneLine).join(", ")}`] : [];
const factLines = (i: IssueContext) => [
  ...(i.type ? [`- Type: ${oneLine(i.type)}`] : []),
  ...listLine("Fix versions", i.versions),
  ...listLine("Components", i.components),
  ...listLine("Labels", i.labels),
];
const textSections = (i: IssueContext, body: (s: string) => string) =>
  (i.texts ?? []).slice(0, CAPS.texts).flatMap((t) => [`### ${oneLine(t.name)}`, "", body(t.text.slice(0, CAPS.text).trim()), ""]);
function linkedSection(key: string, i: IssueContext): string[] {
  const links = (i.related ?? []).slice(0, CAPS.related);
  if (!links.length) return [];
  const line = (l: (typeof links)[number]) =>
    `- ${key} ${oneLine(l.text)} ${oneLine(l.key)}: ${oneLine(l.summary)} (${oneLine(l.status ?? "no status")}, ${oneLine(l.type ?? "no type")})`;
  return ["### Linked issues", "", ...links.map(line), ""];
}
// Section 3.7: one block per Duplicate or Cloners issue. Their attachments never go to runs, so an image link gives its name only. The
// blocks of one issue share CAPS.linkedTotal characters. The cut starts at the last block: its oldest comments, then its description,
// then the block before it. Each block keeps its head lines.
function linkedFullSection(key: string, i: IssueContext): string[] {
  const items = (i.linkedFull ?? []).slice(0, CAPS.linked).map((l) => ({
    l,
    cut: l.truncated,
    description: l.description?.slice(0, CAPS.description).trim() || "(none)",
    comments: l.comments.slice(-CAPS.linkedComments).map((c) => ({ ...c, body: c.body.slice(0, CAPS.comment) })),
  }));
  const render = ({ l, cut, description, comments }: (typeof items)[number]): string[] => {
    const body = (s: string) => (l.format === "markdown" ? s.replace(ATTACHMENT_IMAGE, (_, name: string) => `(image: ${name})`) : s);
    return [
      `### ${l.relation === "duplicate" ? "Duplicate" : "Clone"} ${oneLine(l.key)}: ${oneLine(l.summary)}`,
      "",
      `- Link: ${key} ${oneLine(l.text)} ${oneLine(l.key)}`,
      `- Status: ${oneLine(l.status ?? "(none)")}`,
      ...(cut ? ["- The app cut this text at its size limits."] : []),
      "",
      "#### Description",
      "",
      body(description),
      "",
      `#### Comments (${comments.length} of ${l.commentsTotal})`,
      "",
      ...(comments.length
        ? comments.flatMap((c) => [`##### ${oneLine(c.author)}, ${oneLine(c.created)}`, "", body(c.body), ""])
        : ["(none)", ""]),
    ];
  };
  const size = () => items.reduce((n, x) => n + render(x).join("\n").length + 1, 0);
  for (let k = items.length - 1; k >= 0 && size() > CAPS.linkedTotal; k--) {
    const x = items[k] as (typeof items)[number];
    x.cut = true;
    while (x.comments.length && size() > CAPS.linkedTotal) x.comments.shift();
    while (x.description && size() > CAPS.linkedTotal)
      x.description = x.description.slice(0, Math.max(0, x.description.length - (size() - CAPS.linkedTotal)));
  }
  return items.flatMap(render);
}

// The section of one issue. lines: the attachment lines. body: the text of a description or a comment. head: the heading word.
// extra: the lines after the status lines. related: add "### Linked issues" and the blocks of section 3.7. Sub-task sections have their
// own Link lines.
function issueSection(
  r: Omit<TaskRow, "json">,
  i: IssueContext,
  lines: string[],
  body: (s: string) => string,
  head = "Task",
  extra: string[] = [],
  related = true,
): string[] {
  const out = [
    `## ${head} ${r.key}: ${oneLine(i.summary)}`,
    "",
    `- Source: ${SOURCES[r.source] ?? r.source}`,
    `- Status: ${oneLine(i.status ?? "(none)")}`,
    `- Fetched: ${new Date(r.fetched_at).toISOString()}`,
    ...(i.truncated ? ["- The app cut this text at its size limits."] : []),
    ...factLines(i),
    ...extra,
    "",
    "### Description",
    "",
    body(i.description?.trim() || "(none)"),
    "",
    ...textSections(i, body),
    ...(related ? [...linkedSection(r.key, i), ...linkedFullSection(r.key, i)] : []),
    `### Comments (${i.comments.length} of ${i.commentsTotal})`,
    "",
  ];
  for (const c of i.comments) out.push(`#### ${oneLine(c.author)}, ${oneLine(c.created)}`, "", body(c.body), "");
  if (!i.comments.length) out.push("(none)", "");
  if (lines.length) out.push(`### Attachments (${lines.length})`, "", ...lines, "");
  return out;
}

const attachmentLine = (a: AttachmentMeta, state: string) =>
  `- ${oneLine(a.filename)}: ${a.size} bytes, ${oneLine(a.mimeType ?? "unknown type")}. ${state}`;

type Kind = "image" | "pdf" | "text";
// dir: the folder of the file under ./attachments/, such as "ABC-12/" for a sub-task. "" for the task key. reserve: counts a listed
// file without a row as if it were included. false: another task takes the ID, or the file passes a cap.
type Includer = {
  attachments: AttachmentFile[];
  state: (id: string, d: FileRow | undefined, dir?: string) => string;
  reserve: (id: string, kind: Kind, size: number) => boolean;
};

// The run caps of one run. state gives the task.md state of one attachment and adds an included file to attachments.
// dataDir: the data folder of the run. null: no attachment is included. auto: the Settings switch "Include Jira attachments in pull
// request runs" (jira-wait-attachments.md section 3) also includes a row that the user did not clear.
function includer(dataDir: string | null, auto = false): Includer {
  const attachments: AttachmentFile[] = [];
  const ids = new Set<string>();
  let images = 0;
  let textBytes = 0;
  let pdfBytes = 0;
  // Why a file stays out of the run, or null and the file counts.
  const take = (kind: Kind, size: number): string | null => {
    if (kind === "pdf") {
      if (size > RUN_PDF_BYTES) return `Not included: PDFs over ${RUN_PDF_BYTES / MB} MB are listed only.`;
      if (pdfBytes + size > RUN_PDF_TOTAL) return `Not included: a run gets at most ${RUN_PDF_TOTAL / MB} MB of PDFs.`;
      pdfBytes += size;
    } else if (kind === "image") {
      if (size > RUN_IMAGE_BYTES) return `Not included: images over ${RUN_IMAGE_BYTES / MB} MB are listed only.`;
      if (images === RUN_IMAGES) return `Not included: a run gets at most ${RUN_IMAGES} images.`;
      images++;
    } else {
      const bytes = Math.min(size, RUN_TEXT_BYTES);
      if (textBytes + bytes > RUN_TEXT_TOTAL) return `Not included: a run gets at most ${RUN_TEXT_TOTAL / MB} MB of text files.`;
      textBytes += bytes;
    }
    return null;
  };
  const state = (id: string, d: FileRow | undefined, dir = ""): string => {
    if (!d) return "Not downloaded.";
    if (!d.include && !(auto && d.excluded === 0)) return "Not included.";
    if (ids.has(id)) return "Not included: another task lists the same file.";
    const src = dataDir === null ? null : resolveFile(dataDir, d.file);
    let kind: Raster | "pdf" | null;
    try {
      if (!src || !existsSync(src)) return "Not included: the file is missing.";
      kind = sniffFile(src);
    } catch {
      return "Not included: the file is missing.";
    }
    const k: Kind | null = kind === "pdf" ? "pdf" : kind ? "image" : d.text ? "text" : null;
    if (!k) return "Not included: only images, PDFs, and text files go to runs.";
    const why = take(k, d.size);
    if (why) return why;
    ids.add(id);
    const name = `${dir}${id}.${kind ?? "txt"}`;
    attachments.push({ name, src, text: kind === null });
    return `Included as ./attachments/${name}${d.size > RUN_TEXT_BYTES && kind === null ? `, cut at ${RUN_TEXT_BYTES / 1024} KB` : ""}.`;
  };
  const reserve = (id: string, kind: Kind, size: number) => {
    if (ids.has(id) || take(kind, size)) return false;
    ids.add(id);
    return true;
  };
  return { attachments, state, reserve };
}

// The file name of an attachment without its sub-task folder.
const fileOf = (name: string) => name.slice(name.lastIndexOf("/") + 1);

// The listing of one issue: the listed files, then the downloaded files that it no longer names.
const listedOf = (i: IssueContext, mine: FileRow[]): AttachmentMeta[] => [
  ...(i.attachments ?? []),
  ...mine
    .filter((d) => !i.attachments?.some((a) => a.id === d.att_id))
    .map((d) => ({ id: d.att_id, filename: d.filename, mimeType: d.mime, size: d.size, created: null })),
];

// The task.md section of one issue with its files, in the order of listedOf: a refetch can drop a listed file that the user downloaded
// before. missing: the state of a listed file without a row. dir: the folder of the issue files, as in Includer. head, extra, related:
// as in issueSection.
function renderIssue(
  r: Omit<TaskRow, "json">,
  i: IssueContext,
  mine: FileRow[],
  inc: Includer,
  missing?: (a: AttachmentMeta) => string,
  dir = "",
  head = "Task",
  extra: string[] = [],
  related = true,
): string[] {
  const lines = listedOf(i, mine).map((a) => {
    const d = mine.find((x) => x.att_id === a.id);
    return attachmentLine(a, !d && missing ? missing(a) : inc.state(a.id, d, dir));
  });
  const shown = new Map(
    inc.attachments.filter((a) => !a.text && !a.name.endsWith(".pdf")).map((a) => [fileOf(a.name).split(".")[0], a.name]),
  );
  // Rows without a format hold plain text.
  const body = (s: string) =>
    i.format === "markdown"
      ? s.replace(ATTACHMENT_IMAGE, (_, name: string, id: string) => {
          const file = shown.get(id);
          return file ? `![${name}](./attachments/${file})` : `(image: ${name})`;
        })
      : s;
  return issueSection(r, i, lines, body, head, extra, related);
}

// shortcut: a fixed cap of sub-task lines per issue, raise it when a real issue lists more.
export const MAX_SUBTASK_LINES = 100;

// The parents of a PR run, by parent key. Absent: the profile option "Include the Jira parent and sub-tasks" is off.
export type TaskParents = ReadonlyMap<string, IssueParent>;

const issuesOf = (db: Database, pr: number) =>
  (db.query("SELECT json FROM task_context WHERE pr = $pr ORDER BY key").all({ pr }) as { json: string }[]).map(
    (r) => JSON.parse(r.json) as IssueContext,
  );

// The parents of the fetched issues of a PR. jira-context.md section 4.5: a row with parentIssue gives the stored text, and null gives
// no parent. Only a row without the field (stored before WP-JC1) gets one GET of its parent. A failed read leaves that parent out and
// does not fail the run. jira: the source of the current settings, null without Jira. The call comes only for such a row.
export async function taskParents(db: Database, pr: number, jira: () => Promise<ContextSource | null>): Promise<TaskParents> {
  const out = new Map<string, IssueParent>();
  const rows = issuesOf(db, pr);
  for (const i of rows) if (i.parentIssue) out.set(i.parentIssue.key, i.parentIssue);
  const keys = [...new Set(rows.flatMap((i) => (i.parentIssue === undefined && i.parent ? [i.parent] : [])))].filter((k) => !out.has(k));
  if (!keys.length) return out;
  let source: ContextSource | null;
  try {
    source = await jira();
  } catch {
    log("Jira parent read for a review: cannot read the Jira CA file.");
    return out;
  }
  if (!source) return out;
  for (const key of keys)
    try {
      out.set(key, await source.fetchParent(key));
    } catch (e) {
      // A ContextError message holds no token, header, or response text.
      log(`Jira parent read for a review failed: ${e instanceof ContextError ? e.message : (e as Error).name}`);
    }
  return out;
}

// The Parent (else Epic) and Sub-tasks sections of one issue. Attachments of the parent never go to runs.
function familySection(i: IssueContext, parents: TaskParents): string[] {
  const out: string[] = [];
  const up = i.parent ?? i.epic;
  const p = up ? parents.get(up) : undefined;
  if (p) {
    const word = i.parent ? "Parent" : "Epic";
    const body = (s: string) => (p.format === "markdown" ? s.replace(ATTACHMENT_IMAGE, (_, name: string) => `(image: ${name})`) : s);
    out.push(
      `### ${word} ${p.key}: ${oneLine(p.summary)}`,
      "",
      `- Status: ${oneLine(p.status ?? "(none)")}`,
      ...(p.truncated ? ["- The app cut this text at its size limits."] : []),
      "",
      `#### ${word} description`,
      "",
      body(p.description?.trim() || "(none)"),
      "",
    );
  }
  const subs = i.subtasks ?? [];
  if (subs.length) {
    out.push(`### Sub-tasks (${subs.length})`, "");
    for (const s of subs.slice(0, MAX_SUBTASK_LINES)) out.push(`- ${s.key}: ${oneLine(s.summary)} (${oneLine(s.status ?? "no status")})`);
    if (subs.length > MAX_SUBTASK_LINES) out.push(`- The app left out ${subs.length - MAX_SUBTASK_LINES} more sub-tasks.`);
    out.push("");
  }
  return out;
}

const prFiles = (db: Database, pr: number) =>
  db.query(`SELECT key, ${FILE_COLUMNS}, excluded FROM task_attachment WHERE pr = $pr ORDER BY key, att_id`).all({ pr }) as (FileRow & {
    key: string;
  })[];

// The task files of a PR run and its attachments for context/attachments/. dataDir: the data folder of the run.
// Without dataDir, no attachment is included. parents: as in TaskParents. auto: as in includer.
export function taskContext(
  db: Database,
  pr: number,
  dataDir: string | null,
  parents?: TaskParents,
  auto = false,
): { files: ContextFile[]; attachments: AttachmentFile[] } {
  const rows = db.query("SELECT key, source, json, fetched_at FROM task_context WHERE pr = $pr ORDER BY key").all({ pr }) as TaskRow[];
  if (!rows.length) return { files: [], attachments: [] };
  const downloaded = prFiles(db, pr);
  const inc = includer(dataDir, auto);
  const out: string[] = [];
  for (const r of rows) {
    const i = JSON.parse(r.json) as IssueContext;
    out.push(
      ...renderIssue(
        r,
        i,
        downloaded.filter((d) => d.key === r.key),
        inc,
      ),
      ...(parents ? familySection(i, parents) : []),
    );
  }
  out.push(...otherPrs(db, pr, rows));
  return { files: [{ name: TASK_FILE, text: out.join("\n") }], attachments: inc.attachments };
}

// jira-wait-attachments.md section 3: the listed files without a row that a run with the switch on gets, in the order and inside the
// caps of taskContext. A row counts as taskContext counts it. Listed only and text over RUN_TEXT_TOTAL get no download. origin: the
// origin of the Jira source. A text of another origin lists IDs that this Jira can give to other files, so its files count as stale.
export function autoPlan(
  db: Database,
  pr: number,
  dataDir: string,
  origin: string,
): { files: { key: string; meta: AttachmentMeta }[]; stale: number } {
  const rows = db.query("SELECT key, json FROM task_context WHERE pr = $pr ORDER BY key").all({ pr }) as { key: string; json: string }[];
  const downloaded = prFiles(db, pr);
  const inc = includer(dataDir, true);
  const files: { key: string; meta: AttachmentMeta }[] = [];
  let stale = 0;
  for (const r of rows) {
    const i = JSON.parse(r.json) as IssueContext;
    const mine = downloaded.filter((d) => d.key === r.key);
    for (const a of listedOf(i, mine)) {
      const d = mine.find((x) => x.att_id === a.id);
      const kind = listedKind(a.mimeType);
      if (d) inc.state(a.id, d);
      else if (kind && !listedOnly(a) && !(kind === "text" && a.size > RUN_TEXT_TOTAL) && inc.reserve(a.id, kind, a.size)) {
        if (i.origin === origin) files.push({ key: r.key, meta: a });
        else stale++;
      }
    }
  }
  return { files, stale };
}

export const MAX_OTHER_PRS = 20;
type OtherPr = {
  project: string;
  repo: string;
  pr_id: number;
  state: string | null;
  source_branch: string | null;
  target_branch: string | null;
  title: string | null;
};

// jira-context.md section 3.4: the other stored PRs, from all repositories, whose task keys include a fetched key or its parent or
// epic key. No URL: the model cannot open it, and it names the host.
function otherPrs(db: Database, pr: number, rows: TaskRow[]): string[] {
  const keys = new Set<string>();
  for (const r of rows) {
    const i = JSON.parse(r.json) as IssueContext;
    for (const k of [r.key, i.parent, i.epic]) if (k) keys.add(k);
  }
  const found = db
    .query(
      `SELECT project, repo, pr_id, state, source_branch, target_branch, title FROM pull_request
        WHERE id != $pr AND id IN (SELECT pr FROM pr_task WHERE key IN (SELECT value FROM json_each($keys)))
        ORDER BY CASE state WHEN 'OPEN' THEN 0 WHEN 'MERGED' THEN 1 WHEN 'DECLINED' THEN 2 ELSE 3 END, updated_date DESC, id DESC
        LIMIT $max`,
    )
    .all({ pr, keys: JSON.stringify([...keys]), max: MAX_OTHER_PRS }) as OtherPr[];
  if (!found.length) return [];
  const line = (p: OtherPr) =>
    `- ${oneLine(`${p.project}/${p.repo}`)} PR #${p.pr_id} (${oneLine((p.state ?? "unknown state").toLowerCase())}) from ${oneLine(p.source_branch ?? "(unknown)")} to ${oneLine(p.target_branch ?? "(unknown)")}: ${oneLine(p.title ?? "(no title)")}`;
  return ["## Other pull requests that name these tasks", "", ...found.map(line), ""];
}

// task.md alone. No attachment is included.
export const taskFiles = (db: Database, pr: number): ContextFile[] => taskContext(db, pr, null).files;

// The task fields that its issue and files need. subtasks: 1 when the task builds its Jira sub-tasks.
export type TaskRef = {
  id: number;
  key: string;
  origin_pr: number | null;
  issue_json: string | null;
  created_at: number;
  subtasks?: number;
};

// The issue of a Build task: the fetched text of its origin PR, else the fetch of its create (task.issue_json). null: neither exists.
export function taskIssue(db: Database, t: TaskRef): { row: Omit<TaskRow, "json">; issue: IssueContext } | null {
  if (t.origin_pr !== null) {
    const c = db
      .query("SELECT key, source, json, fetched_at FROM task_context WHERE pr = $pr AND key = $key")
      .get({ pr: t.origin_pr, key: t.key }) as TaskRow | null;
    return c ? { row: c, issue: JSON.parse(c.json) as IssueContext } : null;
  }
  if (t.issue_json === null) return null;
  return { row: { key: t.key, source: "jira", fetched_at: t.created_at }, issue: JSON.parse(t.issue_json) as IssueContext };
}

// The options of the files of one task run (spec.md section 6.20). keys: the sub-task keys of a part run, which gets the task files and
// the files of these keys only. Absent: the files of every sub-task (the interview and the spec run). searched: the run read the
// branches and PRs of the sub-tasks. notes: the lines of that read.
export type TaskFileOptions = { keys?: readonly string[]; searched?: boolean; notes?: string[] };

// task.md of a Build task and its included files (spec.md section 6.17). Every Claude step of the task gets them. A tick downloads a
// file, so a listed file without a row is not ticked, or its listed type and size keep it out of runs. A task that builds its
// sub-tasks also gets subtasks.md. The run caps count the files of the task and of its sub-tasks together.
export function taskFileContext(
  db: Database,
  dataDir: string | null,
  t: TaskRef,
  o: TaskFileOptions = {},
): { files: ContextFile[]; attachments: AttachmentFile[] } {
  const r = taskIssue(db, t);
  if (!r) return { files: [], attachments: [] };
  const all = db.query(`SELECT ${FILE_COLUMNS}, issue FROM task_file WHERE task = $task ORDER BY att_id`).all({ task: t.id }) as FileRow[];
  const inc = includer(dataDir);
  const missing = (a: AttachmentMeta) => listedOnly(a) ?? "Not included.";
  const text = renderIssue(
    r.row,
    r.issue,
    all.filter((f) => f.issue == null),
    inc,
    missing,
  ).join("\n");
  const files: ContextFile[] = [{ name: TASK_FILE, text }];
  if (t.subtasks === 1) files.push({ name: SUBTASKS_FILE, text: subtasksText(db, t, r.issue, all, inc, o) });
  return { files, attachments: inc.attachments };
}

type SubtaskRow = {
  key: string;
  summary: string;
  status: string | null;
  issue_json: string | null;
  links_json: string;
  found_json: string;
  read_at: number;
};

// The stored found items of a sub-task. An item that fails its schema is left out.
export function foundOf(json: string): FoundItem[] {
  return (JSON.parse(json) as unknown[]).flatMap((x) => {
    const r = foundItem.safeParse(x);
    return r.success ? [r.data] : [];
  });
}

// The found lines of one sub-task (spec.md section 6.20.2).
function foundLines(key: string, items: FoundItem[]): string[] {
  if (!items.length) return [`- Branches and PRs: none names ${key}.`];
  const out = ["- Branches and PRs:"];
  for (const f of items) {
    if (f.kind === "pr") {
      out.push(`  - PR #${f.pr} (${f.state}) from ${oneLine(f.branch)} to ${oneLine(f.target)}: ${oneLine(f.title)}`);
      if (f.changes.length) out.push(`    - Changed paths${f.more ? ` (the first ${f.changes.length})` : ""}:`);
      for (const c of f.changes) out.push(`      - ${oneLine(c)}`);
      continue;
    }
    out.push(`  - Branch ${oneLine(f.name)}, with no PR.${f.error ? ` ${oneLine(f.error)}` : ""}`);
    if (f.subjects.length) out.push("    - Commits:", ...f.subjects.map((x) => `      - ${oneLine(x)}`));
    const stat = f.stat.split("\n").filter((x) => x.trim());
    if (stat.length) out.push("    - Diff stat against the base:", ...stat.map((x) => `      - ${oneLine(x)}`));
  }
  return out;
}

// context/subtasks.md (spec.md section 6.20.1): every stored sub-task in Jira order. A done sub-task has its key, summary, and status
// only. inc: the includer of task.md, so the run caps count all files of the run.
function subtasksText(db: Database, t: TaskRef, parent: IssueContext, all: FileRow[], inc: Includer, o: TaskFileOptions): string {
  const rows = db
    .query("SELECT key, summary, status, issue_json, links_json, found_json, read_at FROM task_subtask WHERE task = $task ORDER BY ord")
    .all({ task: t.id }) as SubtaskRow[];
  const total = parent.subtasks?.length ?? rows.length;
  const out = [
    `# Sub-tasks of ${t.key}`,
    "",
    total > rows.length
      ? `${t.key} has ${total} sub-tasks. The app reads ${rows.length} of them. Done sub-tasks go out first.`
      : `${t.key} has ${rows.length} sub-tasks.`,
    "The task builds one PR per part. A part builds one or more sub-tasks.",
    ...(o.searched ? [] : ["The app searches the branches and PRs of each open sub-task when the plan run starts."]),
    ...(o.notes ?? []).map(oneLine),
    "",
  ];
  // The files of another sub-task stay out of a part run.
  const other: Includer = { attachments: [], state: (_id, d) => (d ? "Not included." : "Not downloaded."), reserve: () => false };
  for (const s of rows) {
    if (s.issue_json === null) {
      out.push(`## Sub-task ${s.key}: ${oneLine(s.summary)}`, "", `- Status: ${oneLine(s.status ?? "(none)")}`);
      out.push("- Jira says that it is done, so the app did not read its text.", "");
      continue;
    }
    const links = (JSON.parse(s.links_json) as IssueLink[]).map((l) => `- Link: ${s.key} ${oneLine(l.text)} ${l.key}.`);
    const found = o.searched ? foundLines(s.key, foundOf(s.found_json)) : [];
    const own = !o.keys || o.keys.includes(s.key);
    out.push(
      ...renderIssue(
        { key: s.key, source: "jira", fetched_at: s.read_at },
        JSON.parse(s.issue_json) as IssueContext,
        all.filter((f) => f.issue === s.key),
        own ? inc : other,
        (a) => listedOnly(a) ?? "Not included.",
        `${s.key}/`,
        "Sub-task",
        [...links, ...found],
        false,
      ),
    );
  }
  return out.join("\n");
}
