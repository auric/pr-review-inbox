// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PrRow } from "../../src/shared/dto";

// src/web/api.ts reads the session token from the page when it loads. The components import it, so they load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { ListPane } = await import("../../src/web/shell/ListPane");
if (stub) delete g.document;

test("the PR number has its own part that never shortens, and the draft count keeps its full words for the screen reader", () => {
  const row = {
    id: 1,
    project: "PROJ1",
    repo: "sample-repo-2",
    prId: 1001,
    title: "Take the lock",
    role: "AUTHOR",
    state: "OPEN",
    followed: true,
    tasks: [],
    taskLine: null,
    toCheck: 6,
    staleDrafts: 0,
    unread: 0,
    lastActivity: 1,
    checkpoint: {},
    reviewers: [],
  } as unknown as PrRow;
  const props = { title: "Needs you", count: 1, updated: 0, query: "", groups: [{ id: "flat", label: "", rows: [row] }], marks: new Map() };
  const html = renderToStaticMarkup(<ListPane {...(props as unknown as ComponentProps<typeof ListPane>)} />);
  expect(html).toMatch(/data-pr-number="[^"]*" class="shrink-0 [^"]*">#(<!-- -->)?1001</);
  expect(html).toMatch(/title="PROJ1\/sample-repo-2 #1001" class="[^"]*truncate[^"]*">PROJ1\/sample-repo-2</);
  expect(html.replace(/<span class="sr-only">.*?<\/span>/g, "").replace(/<[^>]*>/g, "")).toMatch(/6 drafts(?! to check)/);
  expect(html.replace(/<[^>]*>/g, "")).toContain("6 drafts to check");
});
