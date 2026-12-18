// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Diff tab and the PR text of a part that changes a file in an Edit submodule: the diff answer holds the submodule diff from its own
// cache, and the describe run of the main PR gets context/submodules.md. Temp bare remotes and the fake Bitbucket only; no run starts.
import { afterEach, describe, expect, test } from "bun:test";
import type { ReviewJobs, TaskReviewStart } from "../../src/server/review/jobs";
import { partDiff } from "../../src/server/tasks/pr";
import { prTextOf, startPrText } from "../../src/server/tasks/pr-text";
import { taskRepos } from "../../src/server/tasks/repos";
import { taskDto } from "../../src/server/tasks/tasks";
import type { TaskDto } from "../../src/shared/dto";
import { builtTask, cleanup, multiTask, SLOW } from "./update-fixture";

const NO_COVERAGE = { read: [], skipped: [], unavailable: [], notChecked: [] };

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
      // The main repository moves the lib pin.
      expect(lib?.parent).toBe(taskRepos(s.db, t).find((r) => r.role === "main")?.id as number);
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
    "the describe run of a part without submodules gets no submodules.md, and its key keeps the old shape",
    async () => {
      const s = await builtTask();
      const { starts, review } = pool(s.dataDir);
      const r = await startPrText(s.db, { review, settings: s.settings }, s.task, s.part().id);
      expect(r.status).toBe(202);
      expect(starts[0]?.files.map((f) => f.name)).toEqual(["task.md", "pr.md"]);
      expect(starts[0]?.files[1]?.text).not.toContain("submodules.md");
      expect(starts[0]?.files[1]?.text).not.toContain("merge order");
      expect(starts[0]?.key).toBe(`task:${s.task}:part:${s.part().id}:describe:${s.part().head}`);
    },
    SLOW,
  );

  test(
    "pr-texts-per-repo.md 2.1: the lib row gets its own run on its own base..head without submodules.md; the main text names the merge order",
    async () => {
      const s = await multiTask();
      const { starts, review } = pool(s.dataDir);
      const t = taskDto(s.db, s.t());
      const lib = t.prs.find((r) => r.repo === "lib") as TaskDto["prs"][number];
      const app = t.prs.find((r) => r.repo === "app") as TaskDto["prs"][number];
      const part = s.part().id;
      const deps = { review, settings: s.settings };
      expect((await startPrText(s.db, deps, s.task, part, false, lib.taskRepo)).status).toBe(202);
      expect((await startPrText(s.db, deps, s.task, part, false, app.taskRepo)).status).toBe(202);
      const [sub, main] = starts;
      expect([sub?.project, sub?.repo, sub?.base, sub?.head]).toEqual(["PROJ", "lib", s.m.lib.base, lib.head as string]);
      expect([main?.project, main?.repo, main?.base, main?.head]).toEqual(["PROJ", "app", s.base, app.head as string]);
      expect([sub?.key, main?.key]).toEqual([
        `task:${s.task}:part:${part}:describe:${lib.taskRepo}:${lib.head}`,
        `task:${s.task}:part:${part}:describe:${app.taskRepo}:${app.head}`,
      ]);
      expect(sub?.files.map((f) => f.name)).toEqual(["task.md", "pr.md"]);
      expect(sub?.files[1]?.text).toContain("This PR covers the submodule at lib only.");
      expect(sub?.files[1]?.text).not.toContain("merge order");
      expect(main?.files.map((f) => f.name)).toEqual(["task.md", "pr.md", "submodules.md"]);
      expect(main?.files[1]?.text).toContain("The app adds the merge order of the PRs to the end of your text. Do not write it.");
      // A row of no changed repository is not found.
      expect((await startPrText(s.db, deps, s.task, part, false, 999)).status).toBe(404);

      // The texts: the template of the main row ends with the merge order, and a done run of the main row gets it once.
      const ORDER = "Merge order: Merge the PROJ/lib PR first. This PR then moves the pin to its merged commit.";
      const text = (taskRepo?: number) => {
        const r = prTextOf(s.db, s.task, part, taskRepo);
        if (!("text" in r)) throw new Error(r.error);
        return r.text;
      };
      expect(text(app.taskRepo).description).toEndWith(`\n\n${ORDER}`);
      // Absent taskRepo means the main row.
      expect(text().description).toBe(text(app.taskRepo).description);
      expect(text(lib.taskRepo).description).not.toContain("Merge order");
      const done = (key: string, description: string) =>
        s.db
          .query(`INSERT INTO review_run (task, kind, profile, note, idem_key, source_head, target_head, status, started_at, describe_json)
            VALUES ($task, 'describe', 'general', '', $key, '', '', 'completed', 1, $json)`)
          .run({ task: s.task, key, json: JSON.stringify({ title: "Own title", description, coverage: NO_COVERAGE }) });
      done(main?.key as string, "The app shows the count.");
      done(sub?.key as string, "The lib counts each wait.");
      expect(text(app.taskRepo).proposal).toMatchObject({ state: "done", description: `The app shows the count.\n\n${ORDER}` });
      expect(text(lib.taskRepo).proposal).toMatchObject({ state: "done", description: "The lib counts each wait." });
      done(main?.key as string, `The app shows the count.\n\n${ORDER}`);
      expect(text(app.taskRepo).proposal).toMatchObject({ description: `The app shows the count.\n\n${ORDER}` });
    },
    SLOW,
  );
});
