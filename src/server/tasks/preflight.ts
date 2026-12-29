// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The pre-flight of a build and of each push (docs/plans/review-v2/spec.md section 6.16.7, design.md B21): write permission, base
// branch, branch rules, and the branch check, per repository with access edit. It sends GET requests and `git ls-remote` only, so no
// Claude step runs before it passes.
import type { Database } from "bun:sqlite";
import { REPO_REASON, staleText, type TaskBlocked } from "../../shared/task";
import { ForgeError } from "../bitbucket/client";
import type { ForgeProvider } from "../bitbucket/provider";
import { log } from "../log";
import { git, gitEnv } from "../review/git";
import { type BranchRemote, gitSetup, longPath, noUrl } from "../review/workspace";
import { canWrite, editRows, sentBranches, sentText, setAccess, type TaskRepoRow, taskRepos } from "./repos";

// Data Center 9.6 REST, branch permissions: the restriction types that stop a push of the task branch.
const BLOCKING = new Set(["read-only", "pull-request-only", "no-creates"]);
const LS_REMOTE_MS = 60_000;
const HEAD = /^([0-9a-f]{40}(?:[0-9a-f]{24})?)\trefs\/heads\/(.+)$/;

export type PreflightProvider = Pick<ForgeProvider, "origin" | "writableRepos" | "restrictions">;

export type PreflightDeps = {
  dataDir: string;
  // null: no Bitbucket URL or token. Steps 1 and 3 need it, and the push needs it too, so they skip.
  provider: () => Promise<PreflightProvider | null>;
  remote: (project: string, repo: string) => Promise<BranchRemote>;
  now?: () => number;
};

type TaskRef = Parameters<typeof taskRepos>[1] & { id: number };

export const noWriteText = (repo: string) =>
  `Needs you: the token cannot push to ${repo}. Give it Repository write in Bitbucket, then try again.`;
export const baseGoneText = (base: string, repo: string) => `Needs you: ${base} no longer exists in ${repo}. Pick another base branch.`;
export const ruleText = (repo: string, branch: string) =>
  `Needs you: a branch rule in ${repo} forbids pushes to ${branch}. Pick another prefix.`;
// repo: "PROJ/lib" for a task with several repositories, else null.
export const existsText = (branch: string, repo: string | null = null) =>
  `Needs you: ${branch}${repo ? ` of ${repo}` : ""} already exists on the server. Look at its commits there. If nobody needs that branch, delete it on the server, then try again.`;

// A row of task_pr x that a picked base branch neither changes nor waits for.
export const ENDED_PR = `(x.state = 'merged' OR (x.state = 'declined' AND x.part IN (SELECT id FROM task_part WHERE state = 'merged')))`;

// spec.md section 6.16.7, "Pick a base branch": why the repository takes no other base branch, with the way on and without its end. null:
// the pick can go on. A push, a Continue lease, or a PR refuses it, a PR first. A dropped part, a merged PR, and
// a declined PR of a merged part keep their old base, and they refuse nothing.
export function pickRefusal(db: Database, task: number, row: Pick<TaskRepoRow, "id" | "role">, name: string, gone: string): string | null {
  const sent =
    row.role === "main"
      ? `SELECT branch, base_branch, remote_pr FROM task_part WHERE task = $id AND state NOT IN ('merged', 'abandoned')
        AND (pushed IS NOT NULL OR remote_pr IS NOT NULL OR pr IS NOT NULL) ORDER BY remote_pr IS NULL, id LIMIT 1`
      : `SELECT x.branch, x.base_branch, x.remote_pr FROM task_pr x JOIN task_part p ON p.id = x.part WHERE x.task_repo = $id
        AND NOT ${ENDED_PR} AND p.state <> 'abandoned' AND (x.pushed IS NOT NULL OR x.remote_pr IS NOT NULL OR x.pr IS NOT NULL)
        ORDER BY x.remote_pr IS NULL, x.id LIMIT 1`;
  const old = db.query(sent).get({ id: row.role === "main" ? task : row.id }) as {
    branch: string;
    base_branch: string;
    remote_pr: number | null;
  } | null;
  if (!old) return null;
  const what = old.remote_pr === null ? `The branch ${old.branch} of ${name} is on the server and` : `PR #${old.remote_pr} of ${name}`;
  return `${what} uses the base branch ${old.base_branch}, so the task cannot take another one. Create ${gone} on the server again, then click "Try again"`;
}

const blocked = (text: string): TaskBlocked => ({ kind: "preflight", step: null, text });

// The reason of a base branch that is gone, with the pick or with the way out (AC-WAR35). found: the branches on the server. A push without
// an answer can have made one of sentBranches, and the pick of another base refuses then (AC-PRG233).
export function goneReason(
  db: Database,
  task: number,
  row: Pick<TaskRepoRow, "id" | "role">,
  name: string,
  base: string,
  found: ReadonlyMap<string, string>,
): TaskBlocked {
  const at = { taskRepo: row.id, branch: base };
  const [project, repo] = name.split("/") as [string, string];
  const late = sentBranches(db, task, { project, repo }, row.role === "main").find((x) => found.has(x));
  const refusal = pickRefusal(db, task, row, name, base);
  const no = refusal ? `${refusal}.` : late && sentText(late, name, "try");
  if (no) return { ...blocked(`Needs you: ${base} no longer exists in ${name}. ${no}`), base: { ...at, held: true } };
  return { ...blocked(baseGoneText(base, name)), base: at };
}

// The heads of names on the remote (`git ls-remote --heads`).
async function heads(dataDir: string, remote: BranchRemote, names: string[]): Promise<Map<string, string>> {
  const { empty } = gitSetup(longPath(dataDir));
  const out = await git(["ls-remote", "--heads", "--end-of-options", remote.url, ...names.map((n) => `refs/heads/${n}`)], {
    env: gitEnv(empty, remote.config),
    timeoutMs: LS_REMOTE_MS,
  });
  const map = new Map<string, string>();
  for (const l of out.split("\n")) {
    const m = HEAD.exec(l.trimEnd());
    if (m) map.set(m[2] as string, m[1] as string);
  }
  return map;
}

const reason = (e: unknown, config: [string, string][] = []) =>
  config.reduce((s, [, v]) => (v ? s.replaceAll(v, "[redacted]") : s), noUrl((e as Error).message));

// The first of branches whose push a branch rule stops, else null. A token that cannot read the rules gives null (HTTP 401 for a plain
// token, Gate G15). Any other failed read throws.
export async function ruledName(
  p: Pick<ForgeProvider, "restrictions">,
  project: string,
  repo: string,
  branches: readonly string[],
): Promise<string | null> {
  try {
    const rules = (await p.restrictions(project, repo)).filter((x) => BLOCKING.has(x.type) && x.matcherType === "BRANCH");
    return branches.find((b) => rules.some((x) => x.matcherId === `refs/heads/${b}`)) ?? null;
  } catch (e) {
    if (e instanceof ForgeError && (e.kind === "auth" || e.kind === "forbidden")) return null;
    throw e;
  }
}

// Returns the first reason that stops the build or the push, or null. branch: the task branch, or its name on the server per task_repo id. leases: the lease of the next push per
// task_repo id (main: id of its row, or 0 for a task without rows); absent or null: the branch must not exist yet. landed: gets each head
// that is not the lease, and null for no branch on the server. true: the push can go on from that head (pr.ts beforePush). A text: the reason
// that it cannot. A first-level submodule without write gets access read with its reason. sent: AC-WAR49, the task_repo ids of the push that
// need no base branch. taskRepo: the repository of the reason of a push without a missing base branch (AC-PRG263).
export async function preflight(
  db: Database,
  deps: PreflightDeps,
  t: TaskRef,
  branches: string | ((taskRepo: number) => string),
  leases: ReadonlyMap<number, string | null> | null = null,
  landed: (taskRepo: number, head: string | null) => Promise<boolean | string> = async () => false,
  sent: ReadonlySet<number> = new Set(),
): Promise<(TaskBlocked & { taskRepo?: number }) | null> {
  const now = deps.now ?? Date.now;
  const at = (r: TaskRepoRow, text: string) => ({ ...blocked(text), ...(leases && { taskRepo: r.id }) });
  const p = await deps.provider();
  const all = editRows(taskRepos(db, t), leases);
  // AC-WAR43: a push needs only the repositories of its list. The start of a part needs all.
  let rows = leases ? all.filter((r) => leases.has(r.id)) : all;
  // Step 1: write permission (Gate G15). The REPO_WRITE filter is the only write check.
  if (p) {
    const keep: TaskRepoRow[] = [];
    for (const r of rows) {
      const name = `${r.project}/${r.repo}`;
      let ok: boolean;
      try {
        ok = await canWrite(p, { project: r.project as string, slug: r.repo as string }, now());
      } catch (e) {
        log(`Pre-flight of task ${t.id}: cannot read ${name}: ${reason(e)}`);
        return at(r, `Needs you: the app cannot check ${name} on Bitbucket. ${reason(e)}`);
      }
      if (ok) keep.push(r);
      else if (r.role === "submodule" && r.depth === 1) setAccess(db, r.id, "read", REPO_REASON.noWrite);
      else return at(r, noWriteText(name));
    }
    rows = keep;
  }
  for (const r of rows) {
    const name = `${r.project}/${r.repo}`;
    const branch = typeof branches === "string" ? branches : branches(r.id);
    const base = r.role === "main" ? t.target_branch : (r.base_branch ?? "");
    let remote: BranchRemote | null = null;
    let found: Map<string, string>;
    // A push without an answer can have made these branches, and the pick of another base refuses then (loop.ts base).
    const made = sentBranches(db, t.id, { project: r.project as string, repo: r.repo as string }, r.role === "main");
    // Steps 2 and 4: the base branch and the task branch on the server.
    try {
      remote = await deps.remote(r.project as string, r.repo as string);
      found = await heads(deps.dataDir, remote, [base, branch, ...made]);
    } catch (e) {
      return at(r, `Needs you: Cannot read the branches of ${name}. ${reason(e, remote?.config)}`);
    }
    if ((!base || !found.has(base)) && !sent.has(r.id)) {
      return goneReason(db, t.id, r, name, base, found);
    }
    // Step 3: the branch rules, only when the token can read them.
    if (p) {
      try {
        if (await ruledName(p, r.project as string, r.repo as string, [branch])) return at(r, ruleText(name, branch));
      } catch (e) {
        return at(r, `Needs you: the app cannot read the branch rules of ${name}. ${reason(e)}`);
      }
    }
    // Step 4 (section 6.16.4): a branch that exists needs the lease of Continue; a lease needs the remote at that commit.
    const head = found.get(branch) ?? null;
    const lease = leases?.get(r.id) ?? null;
    const on = (head !== lease || (head === null && leases?.has(r.id))) && (await landed(r.id, head));
    if (typeof on === "string") return at(r, on);
    if (on) continue;
    if (head && lease === null && leases?.has(r.id)) return at(r, existsText(branch, all.length > 1 ? name : null));
    if (head && lease !== null && head !== lease) return at(r, staleText(branch, all.length > 1 ? name : null));
  }
  return null;
}
