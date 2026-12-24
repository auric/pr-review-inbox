// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ui-polish-design.md section 3: one Post button, in the header while Post leads, else in the bottom bar. Static markup.
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { PostPlanDto, PrRow } from "../../src/shared/dto";
import { type Lead, leadAttrs } from "../../src/web/pr/lead";

// src/web/api.ts reads the session token from the page when it loads, so the modules load under this stub.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { usePostBar } = await import("../../src/web/publish/PostBar");
const { planKey } = await import("../../src/web/publish/data");
if (stub) delete g.document;

console.log(`post-button.test.tsx imported from ${Bun.resolveSync("../../src/web/publish/PostBar", import.meta.dir)}`);

const pr = { id: 7, project: "PROJ", repo: "app", prId: 3 } as PrRow;
const POST = {
  run: 1,
  destination: { kind: "general" },
  body: "B",
  items: [],
  sourceHead: "a".repeat(40),
} as unknown as PostPlanDto["posts"][number];
const OLDER = {
  item: 5,
  revision: 1,
  reason: "older-commit",
  destination: { kind: "general" },
  commit: "abc1234",
} as unknown as NonNullable<PostPlanDto["blocked"]>[number];

// The places of PrDetail: the header button while Post leads, and the part of the bottom bar.
function Places({ lead }: { lead: Lead }) {
  const bar = usePostBar(pr, {
    comments: [],
    forge: "Forge",
    head: null,
    onPosted: () => {},
    announce: () => {},
    jump: () => {},
    reopen: async () => null,
  });
  const at = leadAttrs("post", lead, !bar.confirm);
  return (
    <>
      <header>{lead === "post" && bar.button(at)}</header>
      <footer data-count={bar.count}>{bar.part(lead === "post", at)}</footer>
    </>
  );
}

const render = (plan: PostPlanDto, lead: Lead) => {
  const qc = new QueryClient();
  qc.setQueryData(planKey(pr.id), plan);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <Places lead={lead} />
    </QueryClientProvider>,
  );
  const [header = "", footer = ""] = html.split("</header>");
  return { header, footer, buttons: html.split('id="post-btn"').length - 1 };
};

describe("the place of Post", () => {
  test("Post leads: the header has the filled button, and the bar keeps only its text", () => {
    const { header, footer, buttons } = render({ posts: [POST] } as PostPlanDto, "post");
    expect(buttons).toBe(1);
    expect(header).toContain('data-pr-primary="post"');
    expect(header).toContain("bg-primary");
    expect(footer).toContain("Ready to post: ");
  });

  test("another lead: the bar has the button as an outline", () => {
    const { header, footer, buttons } = render({ posts: [POST] } as PostPlanDto, "check");
    expect(buttons).toBe(1);
    expect(header).not.toContain("<button");
    expect(footer).toContain('id="post-btn"');
    expect(footer).not.toContain("data-pr-primary");
    expect(footer).not.toContain("bg-primary");
  });

  test("only blocked drafts: the count is 0, and the bar keeps Discard and Post", () => {
    const { footer, buttons } = render({ posts: [], blocked: [OLDER] } as unknown as PostPlanDto, "review");
    expect(footer).toContain('data-count="0"');
    expect(footer).toContain("Discard");
    expect(buttons).toBe(1);
  });
});
