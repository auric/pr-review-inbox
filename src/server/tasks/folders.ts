// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The folders of a part on disk (spec.md section 6.12), for the Task view and its Open button, and the size of the old copies.
import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { TaskCopiesDto, TaskFolderDto } from "../../shared/dto";
import { cachePath, longPath } from "../review/workspace";
import { fullPath, sourceOf, taskRepos } from "./repos";
import { adminOf, copiesDir, partDir } from "./worktree";

// null: a detached HEAD, as each read-only repository has.
function branchOf(admin: string): string | null {
  try {
    return /^ref: refs\/heads\/(.+)$/.exec(readFileSync(join(admin, "HEAD"), "utf8").trim())?.[1] ?? null;
  } catch {
    return null;
  }
}

// One row per repository of the part whose worktree exists. adminOf leaves out the empty folder of a submodule without access, and the
// folder that another repository holds now.
export function partFolders(dataDir: string, db: Database, t: Parameters<typeof taskRepos>[1], ord: number): TaskFolderDto[] {
  const main = join(partDir(dataDir, db, t.id, ord), "repo");
  if (!existsSync(main)) return [];
  const rows = taskRepos(db, t);
  return rows.flatMap((r) => {
    const { project, repo } = sourceOf(rows, r);
    if (!project || !repo) return [];
    const path = join(main, ...fullPath(rows, r).split("/"));
    const admin = existsSync(path) ? adminOf(cachePath(longPath(dataDir), { project, repo, id: t.id }), path) : null;
    return admin ? [{ taskRepo: r.id, project, repo, branch: branchOf(admin), access: r.access, path }] : [];
  });
}

// The size of the patches folder of a task. It follows no link. A path that goes during the read counts as nothing.
export async function taskCopies(dataDir: string, db: Database, task: number): Promise<TaskCopiesDto> {
  const out = { path: copiesDir(dataDir, db, task), files: 0, bytes: 0 };
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        out.files++;
        out.bytes += (await lstat(p).catch(() => null))?.size ?? 0;
      }
    }
  };
  await walk(out.path);
  return out;
}
