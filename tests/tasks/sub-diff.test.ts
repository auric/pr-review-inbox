// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Diff tab and the PR text of a part that changes a file in an Edit submodule: the diff answer holds the submodule diff from its own
// cache, and the describe run of the main PR gets context/submodules.md. Temp bare remotes and the fake Bitbucket only; no run starts.
import { afterEach, describe, expect, test } from "bun:test";
import type { ReviewJobs, TaskReviewStart } from "../../src/server/review/jobs";
import { partDiff } from "../../src/server/tasks/pr";
import { startPrText } from "../../src/server/tasks/pr-text";
import { taskRepos } from "../../src/server/tasks/repos";
import { builtTask, cleanup, multiTask, SLOW } from "./update-fixture";

for (const m of ["tasks/pr", "tasks/pr-text"])
  console.log(`sub-diff.test.ts imported from ${Bun.resolveSync(`../../src/server/${m}`, import.meta.dir)}`);

process.env.REVIEW_LOOP_SECRETS = "memory";
afterEach(cleanup);

const added = (f: { rows: { kind: string; text: string }[] } | undefined) => f?.rows.filter((r) => r.kind === "add").map((r) => r.text);

describe("The part diff with submodules", () => {
  test(
    "a part that changes lib.c gives a lib section with its lines; the gitlink row of app stays",
    async () => {
      const s = await multiTask();
      const t = s.t();
      const d = await partDiff(s.dataDir, t, s.part().head, s.base, taskRepos(s.db, t));
      const gitlink = d?.files.find((f) => f.path === "lib");
      expect(added(gitlink)?.[0]).toStartWith("Subproject commit ");
      expect(d?.subs?.map((x) => [x.path, `${x.project}/${x.repo}`, x.base, x.error])).toEqual([
        ["lib", "PROJ/lib", s.m.lib.base, undefined],
      ]);
      const lib = d?.subs?.[0];
      expect(lib?.head).toBe(added(gitlink)?.[0]?.slice("Subproject commit ".length));
      expect(lib?.files.map((f) => f.path)).toEqual(["lib.c"]);
      expect(added(lib?.files[0])).toEqual(["int lib = 2;"]);
    },
    SLOW,
  );

  test(
    "a part without submodules gives the old answer without subs",
    async () => {
      const s = await builtTask();
      const t = s.t();
      const d = await partDiff(s.dataDir, t, s.part().head, s.base, taskRepos(s.db, t));
      expect(d && Object.keys(d).sort()).toEqual(["base", "files", "head"]);
      expect(d?.files.map((f) => f.path).sort()).toEqual(["specs/TU-1/plan.md", "src/feature.ts"]);
    },
    SLOW,
  );
});

describe("The PR text of a part with submodules", () => {
  // A stand-in for the run pool: it records the start and runs nothing.
  const pool = (dataDir: string) => {
    const starts: TaskReviewStart[] = [];
    const review = {
      dataDir,
      taskRun: (_db: unknown, x: TaskReviewStart) => {
        starts.push(x);
        return { status: 202, run: 1, done: Promise.resolve() };
      },
    } as unknown as ReviewJobs;
    return { starts, review };
  };

  test(
    "the describe run of the main PR gets submodules.md with the lib commits and files",
    async () => {
      const s = await multiTask();
      const { starts, review } = pool(s.dataDir);
      const r = await startPrText(s.db, { review, settings: s.settings }, s.task, s.part().id);
      expect(r.status).toBe(202);
      const files = starts[0]?.files ?? [];
      expect(files.map((f) => f.name)).toEqual(["task.md", "pr.md", "submodules.md"]);
      expect(files[1]?.text).toContain("./context/submodules.md lists their changes.");
      const sub = files[2]?.text ?? "";
      expect(sub).toStartWith("# Submodule changes\n\nThe app wrote these facts from git.");
      expect(sub).toContain(`## lib: PROJ/lib\n\nThe gitlink moves from ${s.m.lib.base} to `);
      expect(sub).toContain("- TU-1: Add the plan");
      expect(sub).toMatch(/lib\.c \| 2 \+-/);
    },
    SLOW,
  );

  test(
    "the describe run of a part without submodules gets no submodules.md",
    async () => {
      const s = await builtTask();
      const { starts, review } = pool(s.dataDir);
      const r = await startPrText(s.db, { review, settings: s.settings }, s.task, s.part().id);
      expect(r.status).toBe(202);
      expect(starts[0]?.files.map((f) => f.name)).toEqual(["task.md", "pr.md"]);
      expect(starts[0]?.files[1]?.text).not.toContain("submodules.md");
    },
    SLOW,
  );
});
