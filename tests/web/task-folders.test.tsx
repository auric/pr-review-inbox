// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The fold "Folders on this computer" of the Task view. tests/e2e/task-repos.e2e.ts tests the clicks.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskFolderDto, TaskPartDto } from "../../src/shared/dto";
import { part, task } from "../support/task-samples";

// The typed client reads the session token from the page when the module loads.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { Folders } = await import("../../src/web/tasks/Folders");
if (stub) delete g.document;

const folder = (o: Partial<TaskFolderDto> = {}): TaskFolderDto => ({
  taskRepo: 1,
  project: "PROJ",
  repo: "app",
  branch: "feature/K-1",
  access: "edit",
  path: "C:/data/part-1/repo",
  ...o,
});
const html = (parts: TaskPartDto[]) => renderToStaticMarkup(<Folders t={task({ parts })} runner="Claude" />);

test("a task without a folder on disk shows nothing", () => {
  expect(html([])).toBe("");
  expect(html([part(), part({ id: 2, folders: [] })])).toBe("");
});

test("each repository has its name, access, branch, path, and named buttons", () => {
  const out = html([
    part({ folders: [folder(), folder({ taskRepo: 2, repo: "deep", branch: null, access: "read", path: "C:/data/deep" })] }),
  ]);
  expect(out).toContain("These folders belong to the app. Do not commit in them while Claude works.");
  expect(out.match(/<li/g)).toHaveLength(2);
  for (const x of ["Can change", "feature/K-1", "C:/data/part-1/repo", "Read only", "On no branch", "C:/data/deep"])
    expect(out).toContain(x);
  expect(out).toContain('aria-label="Copy path of PROJ/deep"');
  expect(out).toContain('Open folder<span class="sr-only"> of PROJ/deep</span>');
});

test("with several parts, each part with a folder has its heading, and the button names tell the parts apart", () => {
  const parts = [1, 2, 3].map((n) => part({ id: n, ord: n, folders: n < 3 ? [folder({ path: `C:/data/part-${n}/repo` })] : [] }));
  const out = html(parts);
  expect(out.match(/<ul/g)).toHaveLength(2);
  const names = [...out.matchAll(/aria-label="(Copy path of [^"]+)"/g)].map((m) => m[1]);
  expect(names[0]).toContain("(1 of 3)");
  expect(names[1]).toContain("(2 of 3)");
  expect(out).not.toContain("(3 of 3)");
});
