// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/test-pass-more.md section 4: the extra pass over the changed tests in the Log tab and in the run log of a task.
import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { MetaDto, RunDetail, RunDto, TaskStepDto } from "../../src/shared/dto";
import { step, task } from "../support/task-samples";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { LogTab } = await import("../../src/web/tasks/LogTab");
const { RunLog } = await import("../../src/web/review/RunLog");
if (stub) delete g.document;

const none = () => {};
const plain = (h: string) => h.replace(/<[^>]+>/g, "|");
const FAILED = "The test pass failed (max_turns). The findings of the review stay.";

test("the step Own review names the pass while it works and its result, and a small change adds no line", () => {
  const row = (testPass?: TaskStepDto["testPass"]) =>
    plain(
      renderToStaticMarkup(
        <LogTab
          t={task({ steps: [step({ id: 1, kind: "review", item: "review", run: 3, ...(testPass && { testPass }) })] })}
          runner="Claude"
          onRunLog={none}
        />,
      ),
    );
  expect(row("running")).toContain("|Reading the changed tests…|");
  expect(row({ lines: 210, min: 200, found: 1 })).toContain("|The test pass found 1 more candidate before the check.|");
  expect(row({ lines: 210, min: 200, found: 0, failed: "max_turns" })).toContain(`|${FAILED}|`);
  expect(row({ lines: 40, min: 200 })).toBe(row());
});

test("the run log of a task names the pass, and the run log of a PR keeps its run line for it", () => {
  const log = (o: Partial<RunDto>, testPass: boolean) => {
    const run = {
      id: 3,
      kind: "review",
      status: "completed",
      note: "",
      sourceHead: "a1",
      startedAt: 1,
      finishedAt: 2,
      usage: null,
      summary: null,
      ...o,
    };
    const detail = { run, items: [], events: [] } as unknown as RunDetail;
    const meta = { tools: {}, runner: { name: "Claude", defaults: {} } } as unknown as MetaDto;
    return plain(
      renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <RunLog
            detail={detail}
            meta={meta}
            prKey="K-1"
            now={2}
            target={{ agent: null, raw: false, n: 0 }}
            onRaw={none}
            onClose={none}
            onSettings={none}
            testPass={testPass}
          />
        </QueryClientProvider>,
      ),
    );
  };
  expect(log({ status: "running", phase: "testing" }, true)).toContain("Reading the changed tests. 0 tool calls so far.");
  expect(log({ status: "running", phase: "finding" }, true)).toContain("Running. 0 tool calls so far.");
  const summary = { testPass: { lines: 40, min: 200 } } as unknown as RunDto["summary"];
  expect(log({ summary }, true)).toContain("|No test pass ran. The change has 40 changed test lines, and the limit is 200.|");
  expect(log({ summary }, false)).not.toContain("No test pass ran");
});
