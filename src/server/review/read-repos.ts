// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/linked-repos.md section 7.3: the read copies of a PR run. Each repository that the PR repository lists fetches the
// head of its default branch into its own app cache. prepareWorkspace puts each copy at work/repos/<project>/<slug>. A failure leaves
// the entry out, and the run goes on (LD9). Cancel throws.
import { oneLine } from "../../shared/consult";
import type { ReadRepo } from "../../shared/dto";
import { ForgeError } from "../bitbucket/client";
import { ADDED_ROOT, baseOf, type RepoDeps, readGitlinks } from "../tasks/repos";
import { git } from "./git";
import { within } from "./notes";
import { type ContextFile, fetchInto, gitSetup, longData, noUrl, REF, type SnapshotRepo, WorkspaceError } from "./workspace";

export const REPOS_FILE = "repos.md";
// The RunDto.related label of the run log footer (section 7.6).
export const READ_LABEL = "Other repositories";
// Section 7.5.
export const NO_ACCESS = "Your token cannot read it, or it does not exist.";
export const NO_BRANCH = "It has no default branch.";
const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// The fetch reason is git text of the server (submodules.ts REASON_CHARS).
const REASON_CHARS = 200;

export type ReadDeps = Pick<RepoDeps, "dataDir" | "provider" | "remote"> & { timeoutMs: number };

// One listed repository. branch and commit: the copy. reason: why the run has no copy. gitlinks: the empty submodule folders of the copy.
export type ReadCopy = ReadRepo & { branch: string | null; commit: string | null; gitlinks: string[]; reason: string | null };

const nameOf = (r: ReadRepo) => `${r.project}/${r.repo}`;
const pathOf = (r: ReadRepo) => `./${ADDED_ROOT}/${r.project}/${r.repo}`;
const reasonOf = (e: unknown) =>
  oneLine(noUrl((e as Error).message))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, REASON_CHARS)
    .replace(/\.+$/, "");
// A private repository gives no 404 but auth or forbidden.
const denied = (e: unknown) => e instanceof ForgeError && (e.kind === "auth" || e.kind === "forbidden" || e.kind === "not_found");

// Section 7.3, in list order. nested: the folders of prepareWorkspace. Each git call gets signal and deps.timeoutMs.
export async function readCopies(
  deps: ReadDeps,
  list: readonly ReadRepo[],
  signal: AbortSignal,
): Promise<{ nested: SnapshotRepo[]; copies: ReadCopy[] }> {
  const dataDir = longData(deps.dataDir);
  const { env } = gitSetup(dataDir);
  const long = { signal, timeoutMs: deps.timeoutMs };
  const nested: SnapshotRepo[] = [];
  const copies: ReadCopy[] = [];
  for (const e of list) {
    signal.throwIfAborted();
    const c: ReadCopy = { project: e.project, repo: e.repo, branch: null, commit: null, gitlinks: [], reason: null };
    copies.push(c);
    let step: "access" | "branch" | "fetch" = "access";
    try {
      const p = await deps.provider();
      if (!p) throw new WorkspaceError("Configure the Bitbucket URL and token first.");
      await within(p.repository(e.project, e.repo), signal);
      const remote = await within(deps.remote(e.project, e.repo), signal);
      step = "branch";
      const branch = await within(baseOf(p, { ...deps, long }, e.project, e.repo, remote), signal);
      if (!REF.test(`refs/heads/${branch}`) || branch.startsWith("-")) throw new WorkspaceError(`Invalid branch: ${branch}`);
      step = "fetch";
      // One ref per branch, so two runs on different branches never race between the fetch and rev-parse.
      const ref = `refs/rl/read/heads/${branch}`;
      const cache = await fetchInto(dataDir, e.project, e.repo, remote, [`+refs/heads/${branch}:${ref}`], long);
      const commit = (await git([`--git-dir=${cache}`, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { env, ...long })).trim();
      if (!HASH.test(commit)) throw new WorkspaceError(`${branch} has no commit.`);
      c.gitlinks = (await readGitlinks(cache, env, commit)).map((l) => oneLine(l.path));
      Object.assign(c, { branch, commit });
      nested.push({ path: `../${ADDED_ROOT}/${e.project}/${e.repo}`, cache, commit });
    } catch (err) {
      if (signal.aborted) throw err;
      // A time limit in remoteHead is no answer about the default branch.
      const stopped = err instanceof WorkspaceError && err.stopped;
      c.reason =
        step === "branch" && !stopped
          ? NO_BRANCH
          : step === "access" && denied(err)
            ? NO_ACCESS
            : `The app cannot fetch it: ${reasonOf(err)}.`;
    }
  }
  return { nested, copies };
}

// Section 7.4: context/repos.md. The workspace adds the UNTRUSTED banner.
export function reposFile(copies: readonly ReadCopy[]): ContextFile {
  const out = ["# Repositories of this run", "", "Only the files of the pull request are the change. Paths start at the current folder."];
  const kept = copies.filter((c) => c.commit !== null);
  if (kept.length) out.push("", ...kept.map((c) => `- ${pathOf(c)}: ${nameOf(c)} · read copy · ${c.branch} at ${c.commit?.slice(0, 12)}`));
  const gone = [
    ...kept.flatMap((c) => c.gitlinks.map((g) => `- ${pathOf(c)}/${g} · submodule of ${nameOf(c)} · not loaded`)),
    ...copies.flatMap((c) => (c.reason === null ? [] : [`- ${nameOf(c)} · read copy · ${c.reason}`])),
  ];
  if (gone.length) out.push("", "## Not available", "", ...gone);
  return { name: REPOS_FILE, text: `${out.join("\n")}\n` };
}

// Section 7.6: one run line part per listed repository.
export const readRelated = (copies: readonly ReadCopy[]) =>
  copies.map((c) =>
    c.commit === null
      ? { label: READ_LABEL, text: `${nameOf(c)} not available (${c.reason})`, warn: true }
      : { label: READ_LABEL, text: `${nameOf(c)} at ${c.commit.slice(0, 7)} (${c.branch})`, warn: false },
  );

// Section 7.5: one coverage gap per left-out entry.
export const readGaps = (copies: readonly ReadCopy[]) =>
  copies.flatMap((c) => (c.reason === null ? [] : [`Repository ${nameOf(c)}: ${c.reason}`]));
