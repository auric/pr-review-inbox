// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The sort line of the Task view and the sorts in its Log tab (docs/plans/review-v2/task-comments.md section 3.3).
import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { PartCommentsDto, TaskDto, TaskSortDto } from "../../src/shared/dto";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { LogTab } = await import("../../src/web/tasks/LogTab");
const { SortLine, TalkLine } = await import("../../src/web/tasks/SortLine");
if (stub) delete g.document;

const none = () => {};
const line = (sort: PartCommentsDto["sort"], named = false) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <SortLine
        of={{ pr: 5, project: "PROJ", repo: "app", prId: 7, head: null, sort, talks: [], groups: [], fresh: [1] }}
        named={named}
        runner="Claude"
        onLog={none}
        onStop={none}
      />
    </QueryClientProvider>,
  );

test("a running sort has its time outside the live region, Log, and Stop; two PRs name each one", () => {
  const sort = { run: 3, state: "running" as const, threads: 3, startedAt: Date.now() - 42_000, error: null };
  const h = line(sort);
  expect(h).toMatch(/<p role="status"[^>]*>Claude sorts 3 comments<\/p>/);
  expect(h.replace(/<[^>]+>/g, "|")).toMatch(/·\|+4\ds\|+Log\|+Stop/);
  expect(line(sort, true)).toContain("Claude sorts 3 comments of PR #7 of PROJ/app");
  expect(line(sort, true).match(/aria-label="[^"]+"/g)).toEqual([
    'aria-label="Log, sort of PR #7 of PROJ/app"',
    'aria-label="Stop, sort of PR #7 of PROJ/app"',
  ]);
  expect(line(null)).toBe("");
});

// verdict-talk.md section 4.1: a talk whose row does not show keeps its log and its Stop.
test("a running talk without its row has its place, its time, Log, and Stop", () => {
  const talk = { run: 4, thread: 9, place: "src/a.ts:3", startedAt: Date.now() - 42_000 };
  const h = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <TalkLine talk={talk} runner="Claude" onLog={none} onStop={none} />
    </QueryClientProvider>,
  );
  expect(h.replace(/<[^>]+>/g, "|")).toMatch(/\|Claude answers your message about the comment at src\/a\.ts:3\|.*4\ds\|+Log\|+Stop/);
  expect(h).toContain('aria-label="Stop, talk about src/a.ts:3"');
});

test("a failed sort says why and keeps its Log", () => {
  const h = line({ run: 3, state: "failed", threads: 1, startedAt: 1, error: "The usage limit ended the run." });
  expect(h).toMatch(/role="alert"[^>]*>The sort of the comments stopped: The usage limit ended the run\./);
  expect(h.replace(/<[^>]+>/g, "|")).toMatch(/\|Log\|/);
  expect(h).not.toContain("Stop<");
});

test("the Log tab lists each sort with its result, and names the PR when the task has several", () => {
  const sort = (o: Partial<TaskSortDto>): TaskSortDto => ({
    run: 1,
    project: "PROJ",
    repo: "app",
    prId: 7,
    status: "completed",
    threads: 2,
    startedAt: 1,
    error: null,
    ...o,
  });
  const text = (sorts: TaskSortDto[]) =>
    renderToStaticMarkup(<LogTab t={{ steps: [], advice: [], sorts } as unknown as TaskDto} runner="Claude" onRunLog={none} />).replace(
      /<[^>]+>/g,
      "|",
    );
  const one = text([sort({ run: 2, status: "failed", error: "It broke." }), sort({})]);
  expect(one).toMatch(/\|Sort of 2 comments\|.*Run log.*\|Failed\. It broke\..*\|Sorted\.\|/);
  expect(text([sort({ run: 2, repo: "lib", prId: 8, threads: 1 }), sort({})])).toContain("|Sort of 1 comment of PR #8 of PROJ/lib|");
});
