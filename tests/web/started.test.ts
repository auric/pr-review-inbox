// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { RunDto } from "../../src/shared/dto";
import { kindRuns } from "../../src/web/review/model";

const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { showStarted } = await import("../../src/web/review/data");
if (stub) delete g.document;

const run = (id: number, status: RunDto["status"]) => ({ id, pr: 4, kind: "ask", status, stale: null }) as unknown as RunDto;
test("a started ask does not show a run again whose detail already shows its end", () => {
  const qc = new QueryClient();
  qc.setQueryData(["runs", "pr", 4], [run(1, "running")]);
  qc.setQueryData(["run", 1], { run: run(1, "cancelled"), events: [], items: [] });
  showStarted(qc, 4, run(2, "running"));
  expect(kindRuns(qc.getQueryData(["runs", "pr", 4])).map((r) => r.id)).toEqual([2]);
});
test("an ask that still runs keeps its row", () => {
  const qc = new QueryClient();
  qc.setQueryData(["runs", "pr", 4], [run(1, "running")]);
  qc.setQueryData(["run", 1], { run: run(1, "running"), events: [], items: [] });
  showStarted(qc, 4, run(2, "running"));
  expect(kindRuns(qc.getQueryData(["runs", "pr", 4])).map((r) => r.id)).toEqual([2, 1]);
});
