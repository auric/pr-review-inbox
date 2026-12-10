// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Gate LR-G2 (docs/plans/review-v2/linked-repos.md section 11): the cost of one read copy, with no model call.
// It times a first fetch into a temp bare cache, a second fetch, `git worktree add --detach`, the app sanitize walk, and a twin copy.
// It prints the times, the file count, and the disk size. It never prints the remote, the branch, or the token.
// Usage: bun scripts/gate/linked-timing.ts --remote <https clone URL | local bare repository> --branch <name>
// Token for an https remote: GATE_BITBUCKET_TOKEN, else the token of scripts/gate0/set-token.ts for the same origin.

import { lstatSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitAuth } from "../../src/server/bitbucket/provider";
import { removePath } from "../../src/server/remove";
import { RUN_TIMEOUT_MS } from "../../src/server/review/claude";
import { git } from "../../src/server/review/git";
import { readRef } from "../../src/server/review/read-repos";
import { fetchInto, gitSetup, longData, noUrl, sanitize } from "../../src/server/review/workspace";

const SERVICE = "review-loop";
const PROJECT = "PROJ";
const REPO = "app";

function usage(msg: string): never {
  console.error(msg);
  console.error("usage: bun scripts/gate/linked-timing.ts --remote <https clone URL | local bare repository> --branch <name>");
  process.exit(2);
}

const argv = process.argv.slice(2);
const opt: Record<string, string> = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i] ?? "";
  if (a !== "--remote" && a !== "--branch") usage(`unknown argument: ${a}`);
  opt[a] = argv[++i] ?? "";
}
const remoteArg = opt["--remote"] ?? "";
const branch = opt["--branch"] ?? "";
if (!remoteArg) usage("--remote is required.");
if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes("..") || branch.startsWith("-")) usage("--branch takes one branch name.");

let config: [string, string][] = [];
if (/^https:\/\//i.test(remoteArg)) {
  let token = process.env.GATE_BITBUCKET_TOKEN;
  if (!token) {
    const storedUrl = await Bun.secrets.get({ service: SERVICE, name: "bitbucket-url" });
    token = (await Bun.secrets.get({ service: SERVICE, name: "bitbucket-token" })) ?? undefined;
    if (!token) usage("No token. Set GATE_BITBUCKET_TOKEN, or run: bun scripts/gate0/set-token.ts");
    if (!storedUrl || new URL(storedUrl).origin !== new URL(remoteArg).origin)
      usage("Refused: the stored token belongs to another server, or no server URL is stored. Set GATE_BITBUCKET_TOKEN for this server.");
  }
  config = gitAuth(new URL(remoteArg).origin, token);
} else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(remoteArg)) usage("--remote takes an https URL or a local folder.");

// Every value that can name the server, the repository, the branch, or the token.
const secret = [remoteArg, branch, ...config.map(([, v]) => v)].filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
const clean = (s: string) =>
  secret
    .reduce((m, v) => m.replaceAll(v, "<redacted>"), noUrl(s))
    .replace(/\s+/g, " ")
    .slice(0, 300);

// Files and bytes of a tree on disk. The .git file of a worktree is left out. Links are not followed.
function size(dir: string, top = true): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const f of readdirSync(dir)) {
    if (top && f === ".git") continue;
    const p = join(dir, f);
    const st = lstatSync(p);
    if (st.isDirectory()) {
      const s = size(p, false);
      files += s.files;
      bytes += s.bytes;
    } else {
      files++;
      bytes += st.size;
    }
  }
  return { files, bytes };
}

const base = mkdtempSync(join(tmpdir(), "rl-lrg2-"));
const data = longData(join(base, "data"));
const long = { timeoutMs: RUN_TIMEOUT_MS };
const rows: string[] = [];
const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
async function timed<T>(label: string, f: () => Promise<T>): Promise<T> {
  const t = performance.now();
  try {
    const v = await f();
    rows.push(`PASS ${label}: ${((performance.now() - t) / 1000).toFixed(2)} s`);
    return v;
  } catch (e) {
    rows.push(`FAIL ${label}: ${clean((e as Error).message)}`);
    throw e;
  }
}

let failed = false;
try {
  const remote = { url: remoteArg, config };
  const refspec = `+refs/heads/${branch}:${readRef(branch)}`;
  const cache = await timed("first fetch", () => fetchInto(data, PROJECT, REPO, remote, [refspec], long));
  rows.push(`INFO cache size after the first fetch: ${mb(size(cache).bytes)}`);
  await timed("second fetch", () => fetchInto(data, PROJECT, REPO, remote, [refspec], long));
  const { env } = gitSetup(data);
  const g = (args: string[]) => git([`--git-dir=${cache}`, ...args], { env, ...long });
  const commit = (await g(["rev-parse", "--verify", "--quiet", `${readRef(branch)}^{commit}`])).trim();
  // workspace.ts linksAt: the mode-120000 paths of the commit go to sanitize.
  const links = (await g(["ls-tree", "-r", "-z", "--full-tree", commit]))
    .split("\0")
    .filter((r) => r.startsWith("120000 "))
    .map((r) => r.slice(r.indexOf("\t") + 1));
  rows.push(`INFO links in the tree: ${links.length}`);
  for (const run of ["run", "twin"]) {
    const at = join(base, run, "work", "repos", PROJECT, REPO);
    await timed(`${run} worktree add`, () => g(["worktree", "add", "--detach", at, commit]));
    const s = await timed(`${run} sanitize walk`, () => sanitize(at, links));
    const t = size(at);
    rows.push(`INFO ${run} copy: ${t.files} files, ${mb(t.bytes)}; removed ${s.removed.length}, renamed ${s.renamed.length}`);
  }
} catch {
  failed = true;
} finally {
  await removePath(base).catch(() => rows.push("INFO the temp folder was not removed"));
}
for (const r of rows) console.log(r);
if (failed) process.exitCode = 1;
