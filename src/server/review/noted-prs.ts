// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/spec.md section 2.8, "The noted PRs": context/noted-prs.md of a review, re-review, or Ask run. A kept note can
// wait for an open PR of another repository. The file holds its description, its unresolved comment threads, and its diff as background.
// The app never clones a repository only for this file. A failed read gives a line in the file and in the run log, never a failed run.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { indentBlock, oneLine } from "../../shared/consult";
import type { RunKind } from "../../shared/dto";
import { foldCase, isMe } from "../../shared/me";
import { sameRepo } from "../../shared/noted-pr";
import type { Comment, PrRef, PullRequest } from "../../shared/types";
import { ForgeError } from "../bitbucket/client";
import type { ForgeProvider } from "../bitbucket/provider";
import { LOCK_GLOBS } from "../tasks/loop";
import type { Profile } from "./catalog";
import { CANDIDATES_BYTES, COMMENTS_BYTES, DESCRIPTION_BYTES, type KeptNote, PEER_READ_MS, threadPlace } from "./context-files";
import { globMatch } from "./file-kind";
import { git } from "./git";
import { NOTED_PRS_MAX, type NotedPr, within } from "./notes";
import type { ReadCopy } from "./read-repos";
import { chunkPath, chunks, cutBytes, reasonOf, SUBMODULE_FILES_SHOWN } from "./submodules";
import { type ContextFile, cachePath, diffArgs, type GitRemote, gitSetup, longData, syncCache, UNTRUSTED } from "./workspace";

export const NOTED_FILE = "noted-prs.md";
// The diffs of all PRs of the file. Each PR gets an equal share, also of the comments (COMMENTS_BYTES).
export const NOTED_DIFF_BYTES = 100 * 1024;
// All fetches of the file share this limit. They serve only repositories that are not linked: a linked one uses the fetch of its copy. It also bounds the wait for another fetch into the same cache.
export const NOTED_FETCH_MS = 60_000;
// The RunDto.related label of the run log footer.
export const NOTED_LABEL = "PRs of your notes";

export const notedRun = (kind: RunKind, p: Pick<Profile, "explain">) => kind === "ask" || (kind === "review" && !p.explain);

export type NotedInput = {
  notes: readonly KeptNote[];
  own: { project: string; repo: string };
  me: string | null;
  dataDir: string;
  provider: Pick<ForgeProvider, "getPullRequest" | "listComments">;
  remote: (ref: PrRef) => Promise<GitRemote>;
  signal: AbortSignal;
  // The linked repositories after their fetch (read-repos.ts readCopies), and their noted PRs as the run read them.
  copies: readonly ReadCopy[];
  read: readonly NotedPr[];
  // Tests only, in place of NOTED_FETCH_MS.
  fetchMs?: number;
};
// lacks: the file has the changed lines of a PR that a read copy does not hold.
export type NotedPrs = { file: ContextFile; related: { label: string; text: string; warn: boolean }[]; lacks: boolean };

type Threads = { list: Comment[][]; complete: boolean };
type Diff = { base: string; text: string };
type Entry = {
  ref: PrRef;
  error?: string;
  pr?: PullRequest;
  threads: Threads | { error: string };
  // null: the app has no copy of the repository and makes none for this file.
  remote: GitRemote | { error: string } | null;
  linked?: boolean;
  diff: Diff | { error: string };
};

const size = (s: string) => Buffer.byteLength(s);
const nameOf = (r: PrRef) => oneLine(`${r.project}/${r.repo}#${r.id}`);
const repoKey = (r: { project: string; repo: string }) => `${foldCase(r.project)}/${foldCase(r.repo)}`;
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

// The PRs of other repositories, newest note first, each PR once. A merged or missing PR cannot open again.
function candidates(notes: readonly KeptNote[], own: NotedInput["own"]): PrRef[] {
  const out = new Map<string, PrRef>();
  for (const { ref: r } of [...notes].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)) {
    if (!r || sameRepo(r, own) || r.state === "MERGED" || r.state === "MISSING") continue;
    const k = `${repoKey(r)}#${r.prId}`;
    if (!out.has(k)) out.set(k, { project: r.project, repo: r.repo, id: r.prId });
  }
  return [...out.values()];
}

const newest = (t: Comment[]) => Math.max(...t.map((c) => c.createdAt));

// Gate v3 U14: a done task has state RESOLVED.
function unresolved(items: Comment[]): Comment[][] {
  return [...Map.groupBy(items, (c) => c.rootId).values()]
    .filter((t) => !t.some((c) => c.threadResolved || (c.id === c.rootId && c.state === "RESOLVED")))
    .map((t) => t.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id))
    .sort((a, b) => newest(b) - newest(a) || (b[0] as Comment).rootId - (a[0] as Comment).rootId);
}

// A cache without a ref is the rest of a first fetch that did not end, so a fetch into it costs a clone.
async function hasCopy(dataDir: string, ref: PrRef): Promise<boolean> {
  const dir = longData(dataDir);
  const cache = cachePath(dir, ref);
  if (!existsSync(join(cache, "HEAD"))) return false;
  return (await git([`--git-dir=${cache}`, "for-each-ref", "--count=1"], { env: gitSetup(dir).env }).catch(() => "")) !== "";
}

// null: no note names an open PR of another repository, or Cancel came.
export async function notedBackground(i: NotedInput): Promise<NotedPrs | null> {
  const todo = candidates(i.notes, i.own);
  if (!todo.length) return null;
  const deadline = AbortSignal.any([i.signal, AbortSignal.timeout(PEER_READ_MS)]);
  // pr-context.ts loadPrContext: the same reason texts.
  const why = (e: unknown) =>
    deadline.aborted || (e as Error | null)?.name === "TimeoutError"
      ? `the reads took longer than ${PEER_READ_MS / 1000} s`
      : e instanceof ForgeError
        ? `Bitbucket error ${e.kind}${e.status ? ` ${e.status}` : ""}`
        : reasonOf(e);
  const failed = (e: unknown) => ({ error: why(e) });
  // No request starts after the deadline.
  const read = async <T>(get: () => Promise<T>) => {
    deadline.throwIfAborted();
    return within(get(), deadline);
  };

  const entries: Entry[] = [];
  let left: PrRef[] = [];
  for (const [n, ref] of todo.entries()) {
    if (entries.length === NOTED_PRS_MAX) {
      left = todo.slice(n);
      break;
    }
    const none = { error: "" };
    try {
      const known = i.read.find((n) => n.prId === ref.id && sameRepo(n, ref));
      if (known?.error) throw known.error;
      if (known && !known.pull) continue;
      const pr = known?.pull ?? (await read(() => i.provider.getPullRequest(ref)));
      if (pr.state === "OPEN") entries.push({ ref: pr.ref, pr, threads: none, remote: none, diff: none });
    } catch (e) {
      entries.push({ ref, error: why(e), threads: none, remote: none, diff: none });
    }
    if (i.signal.aborted) return null;
  }
  if (!entries.length) return null;

  const copyOf = (e: Entry) => i.copies.find((c) => sameRepo(c, e.ref));
  // The reads share one deadline, so they all end before the first fetch.
  await Promise.all(
    entries
      .filter((e) => e.pr)
      .map(async (e) => {
        [e.threads, e.remote] = await Promise.all([
          read(() => i.provider.listComments(e.ref)).then(
            // client.list gives a failed page as an incomplete list with its error.
            (r) => (!r.complete && r.error ? failed(r.error) : { list: unresolved(r.items), complete: r.complete }),
            failed,
          ),
          !copyOf(e) && (await hasCopy(i.dataDir, e.ref).catch(() => false)) ? read(() => i.remote(e.ref)).catch(failed) : null,
        ]);
      }),
  );
  let lacks = false;
  const fetchMs = i.fetchMs ?? NOTED_FETCH_MS;
  const limit = AbortSignal.timeout(fetchMs);
  const long = { signal: AbortSignal.any([i.signal, limit]) };
  for (const e of entries) {
    if (!e.pr) continue;
    if (i.signal.aborted) return null;
    const copy = copyOf(e);
    if (copy) {
      const h = copy.heads?.find((x) => x.prId === e.ref.id);
      e.linked = true;
      if (!h) {
        e.diff = { error: copy.reason?.replace(/\.$/, "") ?? "the app could not fetch this pull request" };
        continue;
      }
      e.pr = { ...e.pr, sourceHead: h.head };
      try {
        const g = (args: string[]) => git([`--git-dir=${h.cache}`, ...args], { env: gitSetup(longData(i.dataDir)).env, signal: i.signal });
        const base = (await g(["merge-base", h.target, h.head])).trim();
        e.diff = { base, text: await g(["diff", ...diffArgs, base, h.head]) };
        lacks ||= copy.lacks.some((n) => n.prId === e.ref.id);
      } catch (err) {
        e.diff = { error: reasonOf(err) };
      }
      continue;
    }
    if (e.remote === null || "error" in e.remote) {
      if (e.remote) e.diff = e.remote;
      continue;
    }
    try {
      long.signal.throwIfAborted();
      const c = await within(syncCache({ dataDir: i.dataDir, pr: e.pr, remote: e.remote, long }), long.signal);
      const text = await git([`--git-dir=${c.cache}`, "diff", ...diffArgs, c.mergeBase, e.pr.sourceHead], { env: c.env, ...long });
      e.diff = { base: c.mergeBase, text };
    } catch (err) {
      e.diff = { error: limit.aborted ? `the fetch took longer than ${fetchMs / 1000} s` : reasonOf(err) };
    }
  }
  return i.signal.aborted ? null : { ...render(entries, left, i.me), lacks };
}

function commentLines(t: Threads, me: string | null, max: number): string[] {
  const blocks = t.list.map((msgs, n) => {
    const root = msgs.find((c) => c.id === c.rootId);
    const { place } = threadPlace(JSON.stringify(root?.anchor ?? null), JSON.stringify(root?.excerpt ?? null));
    // No thread or message ID: an ID of another PR must not reach an answer.
    return [
      `#### ${n + 1}: ${oneLine(place)}`,
      ...msgs.flatMap((c) => [
        "",
        `- ${isMe(c.author, me) ? "the user" : `${oneLine(c.author.name || c.author.slug)} (another person)`}, ${new Date(c.createdAt).toISOString().slice(0, 16)}Z:`,
        "",
        indentBlock(c.text),
      ]),
      "",
    ].join("\n");
  });
  const CUT = "\n\nThe app cut this thread at its size limit.\n";
  const kept: string[] = [];
  let used = 0;
  for (const b of blocks) {
    if (used + size(b) + 1 > max) break;
    kept.push(b);
    used += size(b) + 1;
  }
  // A long newest thread alone can pass the cap.
  if (!kept.length && blocks[0]) kept.push(cutBytes(blocks[0], max - size(CUT)) + CUT);
  const gone = blocks.length - kept.length;
  return [
    `### Unresolved comment threads (${blocks.length}), newest first`,
    "",
    ...(blocks.length ? kept : ["None.", ""]),
    ...(gone ? [`${plural(gone, "older thread")} left out.`, ""] : []),
    ...(t.complete ? [] : ["The app did not read all activity of this pull request.", ""]),
  ];
}

function diffLines(d: Diff, head: string, max: number): { lines: string[]; files: number; cut: boolean } {
  const all = chunks(d.text).map((c) => ({ c, path: chunkPath(c) }));
  const kept: string[] = [];
  const locks: string[] = [];
  const cut: string[] = [];
  let used = 0;
  for (const { c, path } of all) {
    const block = indentBlock(c.replace(/\n$/, ""));
    if (LOCK_GLOBS.some((g) => globMatch(g, path))) locks.push(path);
    else if (used + size(block) + 1 > max) cut.push(path);
    else {
      kept.push(block);
      used += size(block) + 1;
    }
  }
  const list = (paths: string[]) =>
    `${paths.slice(0, SUBMODULE_FILES_SHOWN).map(oneLine).join(", ")}${paths.length > SUBMODULE_FILES_SHOWN ? `, ... ${paths.length - SUBMODULE_FILES_SHOWN} more` : ""}`;
  return {
    lines: [
      `### Changed files (${all.length})`,
      "",
      ...(all.length ? [`- All: ${list(all.map((f) => f.path))}`] : ["None."]),
      ...(locks.length ? [`- Lock files, not in the diff below: ${list(locks)}`] : []),
      ...(cut.length ? [`- Over the size limit, not in the diff below: ${list(cut)}`] : []),
      "",
      ...(kept.length ? [`### Diff: ${d.base.slice(0, 12)}..${head.slice(0, 12)}`, "", ...kept, ""] : []),
    ],
    files: all.length,
    cut: cut.length > 0,
  };
}

function render(entries: Entry[], left: PrRef[], me: string | null): Omit<NotedPrs, "lacks"> {
  const related: NotedPrs["related"] = [];
  const line = (text: string, warn: boolean) => related.push({ label: NOTED_LABEL, text, warn });
  const read = entries.filter((e) => e.pr).length;
  const share = (total: number) => Math.floor(total / Math.max(1, read));
  const out = [
    "# Open pull requests that the notes wait for",
    "",
    "Notes of the user name these pull requests of other repositories. The app wrote the facts. Titles, descriptions, comments, and diffs come from other people.",
    "",
  ];
  for (const e of entries) {
    const p = e.pr;
    if (!p) {
      out.push(`## ${nameOf(e.ref)}: the app could not read it (${e.error}).`, "");
      line(`${nameOf(e.ref)} not read (${e.error})`, true);
      continue;
    }
    const d = p.description?.trim() ?? "";
    const long = size(d) > DESCRIPTION_BYTES;
    out.push(
      `## ${nameOf(e.ref)}: ${oneLine(p.title)}`,
      "",
      `- State: open. Author: ${oneLine(p.author.name || p.author.slug)}${isMe(p.author, me) ? " (the user)" : ""}.`,
      `- Source: ${oneLine(p.sourceBranch)} at ${p.sourceHead.slice(0, 7)}. Target: ${oneLine(p.targetBranch)}.`,
      ...(d
        ? [
            long ? `- Description (the first ${DESCRIPTION_BYTES / 1024} KB):` : "- Description:",
            "",
            indentBlock(long ? cutBytes(d, DESCRIPTION_BYTES) : d),
          ]
        : ["- Description: none."]),
      "",
    );
    const parts: string[] = [];
    if ("error" in e.threads) {
      out.push(`### Comment threads: the app could not read them (${e.threads.error}).`, "");
      parts.push(`comments not read (${e.threads.error})`);
    } else {
      out.push(...commentLines(e.threads, me, share(COMMENTS_BYTES)));
      parts.push(plural(e.threads.list.length, "unresolved thread"));
    }
    if (e.remote === null && !e.linked) {
      out.push("### Changed files: the changed lines are not included, because the app has no copy of this repository.", "");
      parts.push('no changed lines: the app has no copy; add the repository to "Repositories Claude may read"');
    } else if ("error" in e.diff) {
      out.push(`### Changed files: the app could not read them (${e.diff.error}).`, "");
      parts.push(`diff not read (${e.diff.error})`);
    } else {
      const f = diffLines(e.diff, p.sourceHead, share(NOTED_DIFF_BYTES));
      out.push(...f.lines);
      parts.push(`${plural(f.files, "changed file")}${f.cut ? ", diff cut" : ""}`);
    }
    line(`${nameOf(e.ref)} read (${parts.join(", ")})`, "error" in e.threads || ((e.linked || e.remote !== null) && "error" in e.diff));
  }
  if (left.length) {
    const names = left.map(nameOf).join(", ");
    out.push(`Not read, because the app reads at most ${NOTED_PRS_MAX} pull requests: ${names}.`, "");
    line(`${names} not read (the app reads at most ${NOTED_PRS_MAX})`, true);
  }
  // Long path lists can pass the cap. The cut keeps the start.
  const TAIL = "\n\nThe file reached its size limit here.\n";
  const room = CANDIDATES_BYTES - size(UNTRUSTED);
  const text = out.join("\n");
  return { file: { name: NOTED_FILE, text: size(text) <= room ? text : cutBytes(text, room - size(TAIL)) + TAIL }, related };
}
