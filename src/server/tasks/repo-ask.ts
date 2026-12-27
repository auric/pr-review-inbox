// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The checks of "Add the repository" (docs/plans/review-v2/add-repo.md section 4.2): the task rows, the repository, the write access, the
// base branch, the task branch, the branch rules, the fetch into the app copy, and the branches of that copy. It sends GET requests,
// `git ls-remote`, and `git fetch` only. It writes no row, so a stopped or failed add leaves the request as it was.
import { transition } from "xstate";
import { oneLine } from "../../shared/consult";
import { ADDED_REPOS_MAX, type RepoAskState } from "../../shared/task";
import { ForgeError } from "../bitbucket/client";
import type { ForgeProvider, RepoInfo } from "../bitbucket/provider";
import { git } from "../review/git";
import { within } from "../review/notes";
import { type BranchRemote, fetchInto, gitSetup, longPath, noUrl, remoteHead } from "../review/workspace";
import { type RepoAskContext, type RepoAskEvent, repoAskMachine } from "./machine";
import { ruledName } from "./preflight";
import { canWrite, inTask, type TaskRepoRow } from "./repos";
import { preselectBase } from "./tasks";
import { pathBlock, remoteBranches } from "./worktree";

export const NO_REPO_ASK = "No repository request waits for your choice.";
export const REPO_ADD_STOPPED = "Stopped. The repository was not added.";
export const REPO_ASK_ENDED = (state: "merged" | "declined") =>
  `The PR ${state === "merged" ? "merged" : "was declined"}, so Claude cannot work on this part. Click “Go on without it”.`;

// The next state of a request, or null when the machine refuses the event.
export function decideRepoAsk(state: RepoAskState, type: RepoAskEvent["type"], context: RepoAskContext): RepoAskState | null {
  const s = repoAskMachine.resolveState({ value: state, context });
  return s.can({ type }) ? (transition(repoAskMachine, s, { type })[0].value as RepoAskState) : null;
}

export type AddRefusal = { status: 409 | 502; error: string };

// The checks on the task rows. The transaction of the add runs them again.
export function rowsRefuse(rows: readonly TaskRepoRow[], name: string): AddRefusal | null {
  if (inTask(rows, name)) return { status: 409, error: `${name} is already in the task.` };
  if (rows.filter((r) => r.role === "added").length >= ADDED_REPOS_MAX)
    return { status: 409, error: `A task takes at most ${ADDED_REPOS_MAX} added repositories.` };
  return null;
}

export type AddDeps = {
  dataDir: string;
  provider: () => Promise<Pick<
    ForgeProvider,
    "origin" | "repository" | "writableRepos" | "restrictions" | "listBranches" | "defaultBranch"
  > | null>;
  remote: (project: string, repo: string) => Promise<BranchRemote>;
  now: () => number;
};
// base: the pick of the user. last: the last base pick for the repository. branches: the branch of each started part, because each one gets
// a worktree of the repository at its next run. An abort of signal ends the checks at once.
export type AddInput = {
  task: number;
  step: number;
  rows: readonly TaskRepoRow[];
  branches: readonly string[];
  project: string;
  repo: string;
  base?: string;
  last: (project: string, repo: string) => string | null;
  signal: AbortSignal;
};
export type Addition = { project: string; repo: string; base: string; commit: string };

const no = (error: string): AddRefusal => ({ status: 409, error });
const failed = (verb: "read" | "fetch", name: string, e: unknown): AddRefusal => ({
  status: 502,
  error: `Cannot ${verb} ${name}. ${oneLine(noUrl((e as Error).message))}`,
});

export async function checkAdd(d: AddDeps, i: AddInput): Promise<Addition | AddRefusal> {
  try {
    return await run(d, i);
  } catch (e) {
    if (i.signal.aborted) return no(REPO_ADD_STOPPED);
    throw e;
  }
}

async function run(d: AddDeps, i: AddInput): Promise<Addition | AddRefusal> {
  const { signal, branches } = i;
  const asked = `${i.project}/${i.repo}`;
  const first = rowsRefuse(i.rows, asked);
  if (first) return first;
  // An abort passes to checkAdd. Every other error becomes the sentence of its step.
  const or = (verb: "read" | "fetch", name: string) => (e: unknown) => {
    if (signal.aborted) throw e;
    return failed(verb, name, e);
  };
  const p = await within(d.provider(), signal);
  if (!p) return failed("read", asked, new Error("Configure the Bitbucket URL and token first."));
  const info: RepoInfo | AddRefusal = await within(p.repository(i.project, i.repo), signal).catch((e) => {
    if (e instanceof ForgeError && e.kind === "not_found") return no(`Bitbucket has no repository ${asked}, or your token cannot see it.`);
    if (e instanceof ForgeError && (e.kind === "auth" || e.kind === "forbidden")) return no(`Your Bitbucket token cannot read ${asked}.`);
    return or("read", asked)(e);
  });
  if ("error" in info) return info;
  // The server can answer with another case, or with the new name of a moved repository.
  const { project, slug: repo } = info;
  const name = `${project}/${repo}`;
  const again = rowsRefuse(i.rows, name);
  if (again) return again;
  const read = or("read", name);
  const writes = await within(canWrite(p, info, d.now()), signal).catch(read);
  if (typeof writes !== "boolean") return writes;
  if (!writes) return no(`The token cannot push to ${name}. Give it Repository write in Bitbucket, then try again.`);

  const remote = await within(d.remote(project, repo), signal).catch(read);
  if ("error" in remote) return remote;
  const base =
    i.base ??
    (await within(
      preselectBase({
        last: i.last(project, repo),
        provider: p,
        project,
        repo,
        remoteHead: () => remoteHead(d.dataDir, remote, { signal }),
      }),
      signal,
    ).catch(read));
  if (typeof base !== "string") return base;
  const heads = await remoteBranches(d.dataDir, remote, [...branches, base], true, signal).catch(read);
  if ("error" in heads) return heads;
  if (!heads.has(base)) return no(`${base} does not exist in ${name}.`);
  for (const branch of branches) {
    if (heads.has(branch))
      return no(`${name} already has the branch ${branch}. Rename or delete it on the server, or go on without ${name}.`);
    const block = pathBlock(branch, heads.keys());
    if (block) return no(`${name} has the branch ${block}, so git cannot create ${branch}.`);
  }
  const ruled = await within(ruledName(p, project, repo, branches), signal).catch(read);
  if (ruled && typeof ruled !== "string") return ruled;
  if (ruled) return no(`A branch rule in ${name} forbids pushes to ${ruled}.`);

  // No row ID exists yet, so the ref has the step. It keeps the base commit from gc.
  const ref = `refs/rl/task/${i.task}/added/ask-${i.step}`;
  // within: the fetch can wait for the lock of the app copy, and the abort must not.
  const cache = await within(fetchInto(d.dataDir, project, repo, remote, [`+refs/heads/${base}:${ref}`], { signal }), signal).catch(
    or("fetch", name),
  );
  if (typeof cache !== "string") return cache;
  const { env } = gitSetup(longPath(d.dataDir));
  const g = (args: string[]) => git([`--git-dir=${cache}`, ...args], { env, signal });
  const commit = await g(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(or("fetch", name));
  if (typeof commit !== "string") return commit;
  // openWorktree takes a branch of the app copy without a word, with its old commits.
  const refs = await g(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]).catch(or("fetch", name));
  if (typeof refs !== "string") return refs;
  const local = refs.split("\n").filter(Boolean);
  const old = branches.map((b) => (local.includes(b) ? b : pathBlock(b, local))).find((b) => b);
  if (old) return no(`The app copy of ${name} still has the branch ${old} of an earlier task.`);
  return { project, repo, base, commit: commit.trim() };
}
