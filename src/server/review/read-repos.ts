// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/linked-repos.md section 7.3: the read copies of a PR run. Each repository that the PR repository lists fetches the
// head of one branch into its own app cache: the override of the PR, else the branch of the entry rule, else the default branch
// (section 8). prepareWorkspace puts each copy at work/repos/<project>/<slug>. A failure leaves the entry out, and the run goes on
// (LD9). Cancel throws.
import { createHash } from "node:crypto";
import { oneLine } from "../../shared/consult";
import type { ReadRepo } from "../../shared/dto";
import { JIRA_KEY, namesKey } from "../../shared/task";
import { ForgeError } from "../bitbucket/client";
import type { ForgeProvider } from "../bitbucket/provider";
import { ADDED_ROOT, baseOf, type RepoDeps, type RepoProvider, readGitlinks } from "../tasks/repos";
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
// stacked-prs.md K10: several candidates give no pick. The line names at most this many.
const SHOWN_BRANCHES = 5;

// linked-repos.md section 4: the fetch ref of one branch in the shared cache. One ref per branch keeps two runs on different branches
// apart. The name is flat, because git refuses refs/x/feature next to refs/x/feature/y (a file and a folder of one path).
export const readRef = (branch: string) => `refs/rl/read/${createHash("sha256").update(branch).digest("hex").slice(0, 40)}`;

type ReadProvider = RepoProvider & Pick<ForgeProvider, "listBranches">;
export type ReadDeps = Pick<RepoDeps, "dataDir" | "remote"> & { provider: () => Promise<ReadProvider | null>; timeoutMs: number };

// Section 8: the facts of the PR that the rules read. source: the source branch. keys: the task keys of pr_task. refs: the overrides
// of the PR, keyed by project/slug.
export type ReadPr = { source: string | null; keys: readonly string[]; refs: ReadonlyMap<string, string> };
const NO_PR: ReadPr = { source: null, keys: [], refs: new Map() };

// One listed repository. branch and commit: the copy. reason: why the run has no copy. gitlinks: the empty submodule folders of the
// copy. via: how the override or the rule picked branch, or "default branch" after a fallback. null: the default rule without a
// fallback. why: the fallback reasons, in the order of section 8.
export type ReadCopy = ReadRepo & {
  branch: string | null;
  commit: string | null;
  gitlinks: string[];
  reason: string | null;
  via: string | null;
  why: string[];
};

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

// Section 8 in order: the override of the PR, then the rule of the entry. null: the default branch. Each fallback adds its reason to
// why. A branch exists when the search gives exactly its name, as tasks.ts preselectBase checks (Gate G14: boostMatches puts the
// exact match first). One search page cannot prove a single key match, so a page with more gives no pick (stacked-prs.md K10).
async function pick(p: ReadProvider, e: ReadRepo, pr: ReadPr, why: string[], signal: AbortSignal) {
  const search = async (filter: string) => {
    try {
      return await within(p.listBranches(e.project, e.repo, filter), signal);
    } catch (err) {
      if (signal.aborted) throw err;
      const line = `the app cannot search the branches of ${nameOf(e)}: ${reasonOf(err)}`;
      if (!why.includes(line)) why.push(line);
      return null;
    }
  };
  // undefined: the search failed, and why holds the reason.
  const has = async (b: string) => (await search(b))?.branches.some((x) => x.name === b);
  const override = pr.refs.get(nameOf(e));
  if (override !== undefined) {
    const found = await has(override);
    if (found) return { branch: override, via: "picked for this pull request" };
    if (found === false) why.push(`the picked branch ${override} is gone`);
  }
  if (e.rule === "sameBranch") {
    if (pr.source === null) why.push("the pull request has no source branch");
    else {
      const found = await has(pr.source);
      if (found) return { branch: pr.source, via: "same branch name as the pull request" };
      if (found === false) why.push(`${nameOf(e)} has no branch ${pr.source}`);
    }
  }
  if (e.rule === "jiraKey") {
    const keys = [...new Set(pr.keys.filter((k) => JIRA_KEY.test(k)))];
    if (!keys.length) {
      why.push("the pull request has no Jira key");
      return null;
    }
    const names = new Set<string>();
    let partial: string | null = null;
    for (const k of keys) {
      const page = await search(k);
      if (!page) return null;
      for (const b of page.branches) if (namesKey(b.name, k)) names.add(b.name);
      if (page.more) partial ??= k;
    }
    const found = [...names];
    const named = keys.join(" or ");
    if (found.length === 1 && partial === null) return { branch: found[0] as string, via: `the only branch that names ${named}` };
    if (found.length > 1) {
      const more = found.length > SHOWN_BRANCHES ? `, and ${found.length - SHOWN_BRANCHES} more` : "";
      why.push(`several branches name ${named}: ${found.slice(0, SHOWN_BRANCHES).join(", ")}${more}`);
    } else if (partial !== null) why.push(`the branch search for ${partial} has more than one page`);
    else why.push(`no branch names ${named}`);
  }
  return null;
}

// Section 7.3, in list order. nested: the folders of prepareWorkspace. Each git call gets signal and deps.timeoutMs. pr: the facts of
// section 8. A default rule without an override makes no branch search.
export async function readCopies(
  deps: ReadDeps,
  list: readonly ReadRepo[],
  signal: AbortSignal,
  pr: ReadPr = NO_PR,
): Promise<{ nested: SnapshotRepo[]; copies: ReadCopy[] }> {
  const dataDir = longData(deps.dataDir);
  const { env } = gitSetup(dataDir);
  const long = { signal, timeoutMs: deps.timeoutMs };
  const nested: SnapshotRepo[] = [];
  const copies: ReadCopy[] = [];
  for (const e of list) {
    signal.throwIfAborted();
    const c: ReadCopy = { ...e, branch: null, commit: null, gitlinks: [], reason: null, via: null, why: [] };
    copies.push(c);
    let step: "access" | "branch" | "fetch" = "access";
    try {
      const p = await deps.provider();
      if (!p) throw new WorkspaceError("Configure the Bitbucket URL and token first.");
      await within(p.repository(e.project, e.repo), signal);
      const remote = await within(deps.remote(e.project, e.repo), signal);
      const picked = await pick(p, e, pr, c.why, signal);
      c.via = picked?.via ?? (c.why.length ? "default branch" : null);
      let branch = picked?.branch;
      if (branch === undefined) {
        step = "branch";
        branch = await within(baseOf(p, { ...deps, long }, e.project, e.repo, remote), signal);
      }
      if (!REF.test(`refs/heads/${branch}`) || branch.startsWith("-")) throw new WorkspaceError(`Invalid branch: ${branch}`);
      c.branch = branch;
      step = "fetch";
      const ref = readRef(branch);
      const cache = await fetchInto(dataDir, e.project, e.repo, remote, [`+refs/heads/${branch}:${ref}`], long);
      const commit = (await git([`--git-dir=${cache}`, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { env, ...long })).trim();
      if (!HASH.test(commit)) throw new WorkspaceError(`${branch} has no commit.`);
      c.gitlinks = (await readGitlinks(cache, env, commit)).map((l) => oneLine(l.path));
      c.commit = commit;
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

// Section 8: how the branch came, for example "default branch, because PROJ/app has no branch feature/x". null for the default rule
// without a fallback, so the stage 1 texts stay.
const noteOf = (c: ReadCopy) => (c.via === null ? null : c.why.length ? `${c.via}, because ${c.why.join("; ")}` : c.via);
// The branch and the note of a left-out entry. Empty for the default rule without a fallback.
const tried = (c: ReadCopy) => {
  const note = noteOf(c);
  return note === null ? "" : ` · ${c.branch === null ? "" : `${c.branch} · `}${note}`;
};

// Section 7.4: context/repos.md. The workspace adds the UNTRUSTED banner.
export function reposFile(copies: readonly ReadCopy[]): ContextFile {
  const out = ["# Repositories of this run", "", "Only the files of the pull request are the change. Paths start at the current folder."];
  const kept = copies.filter((c) => c.commit !== null);
  const line = (c: ReadCopy) => {
    const note = noteOf(c);
    return `- ${pathOf(c)}: ${nameOf(c)} · read copy · ${c.branch} at ${c.commit?.slice(0, 12)}${note === null ? "" : ` · ${note}`}`;
  };
  if (kept.length) out.push("", ...kept.map(line));
  const gone = [
    ...kept.flatMap((c) => c.gitlinks.map((g) => `- ${pathOf(c)}/${g} · submodule of ${nameOf(c)} · not loaded`)),
    ...copies.flatMap((c) => (c.reason === null ? [] : [`- ${nameOf(c)} · read copy${tried(c)} · ${c.reason}`])),
  ];
  if (gone.length) out.push("", "## Not available", "", ...gone);
  return { name: REPOS_FILE, text: `${out.join("\n")}\n` };
}

// Section 7.4: the copies that the prompt names, for example "./repos/PROJ/app (main at 9f8e7d6c5b4a)". Each branch passed REF.
// undefined: no copy, so the prompt keeps its bytes (LD6).
export function copyList(copies: readonly ReadCopy[]): string | undefined {
  const kept = copies.filter((c) => c.commit !== null);
  return kept.length ? kept.map((c) => `${pathOf(c)} (${c.branch} at ${c.commit?.slice(0, 12)})`).join(", ") : undefined;
}

// Section 7.6: one run line part per listed repository. A fallback still gives a copy, so it is no warning.
export const readRelated = (copies: readonly ReadCopy[]) =>
  copies.map((c) => {
    const note = noteOf(c);
    return c.commit === null
      ? { label: READ_LABEL, text: `${nameOf(c)} not available (${c.reason})${tried(c)}`, warn: true }
      : {
          label: READ_LABEL,
          text: `${nameOf(c)} at ${c.commit.slice(0, 7)} (${c.branch})${note === null ? "" : ` · ${note}`}`,
          warn: false,
        };
  });

// Section 7.5: one coverage gap per left-out entry. A fallback is no gap, because the run still has a copy.
export const readGaps = (copies: readonly ReadCopy[]) =>
  copies.flatMap((c) =>
    c.reason === null ? [] : [`Repository ${nameOf(c)}${c.via !== null && c.branch !== null ? ` at ${c.branch}` : ""}: ${c.reason}`],
  );
