// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/jenkins-logs.md section 2: the quoted log lines, the picker of the paste dialog, and the rows of the other failed
// builds. The texts and the actions of each state have their tests in tasks-model.test.ts.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PartCiDto } from "../../src/shared/dto";
import { type RedBuild, redRow } from "../../src/web/tasks/model";

// api.ts reads the session token from the document at module load.
const g = globalThis as { document?: unknown };
const stub = g.document === undefined;
if (stub) g.document = { querySelector: () => null };
const { BuildPicker } = await import("../../src/web/tasks/CiLogDialog");
const { RedList, RedProof } = await import("../../src/web/tasks/RedBuilds");
if (stub) delete g.document;

console.log(`red-builds.test.tsx imported from ${Bun.resolveSync("../../src/web/tasks/RedBuilds", import.meta.dir)}`);

const ci: PartCiDto = {
  step: 30,
  pr: 5,
  head: "a".repeat(40),
  build: { key: "app", name: "app build", url: null },
  state: "change",
  why: "The test needs the new name",
  lines: ["  ERROR: no such name", "1 test failed"],
  target: "On main: app build passed.",
  error: null,
  summary: null,
};
const app: RedBuild = { pr: 5, build: "app", name: "app build", url: "https://ci.example.invalid/job/app/7/", askable: true, ci };
const qa: RedBuild = { pr: 5, build: "qa", name: "QA tests", url: null, askable: true, ci: undefined };

describe("the failed builds of a task PR", () => {
  test("the finding quotes the lines of the log and names the builds of the target branch", () => {
    const html = renderToStaticMarkup(<RedProof ci={ci} name="app build" />);
    expect(html).toContain('aria-label="Lines of the log of app build"');
    expect(html).toContain("ERROR: no such name\n1 test failed</p>");
    expect(html).toContain("On main: app build passed.");
  });

  test("the picker names each failed build, and Send without a pick gets its sentence", () => {
    const html = (problem: boolean, unlisted = 0) =>
      renderToStaticMarkup(
        <BuildPicker builds={[app, qa]} unlisted={unlisted} pick={qa} busy={false} problem={problem} onPick={() => {}} />,
      );
    expect(
      html(false)
        .match(/<label.*?<\/label>/g)
        ?.map((l) => [l.replace(/<[^>]+>/g, ""), l.includes("checked")]),
    ).toEqual([
      ["app build", false],
      ["QA tests", true],
    ]);
    expect(html(false)).not.toContain("Pick a failed build.");
    expect(html(true)).toContain('aria-describedby="ci-build-problem"');
    expect(html(true)).toContain("Pick a failed build.");
    expect(html(false)).not.toContain("not listed");
    expect(html(false, 2)).toContain("2 more failed builds are not listed.");
  });

  test("each other failed build has its text, its buttons with its name, and its refusal as text", () => {
    const html = (id: string | null) =>
      renderToStaticMarkup(
        <RedList
          rows={[redRow(app, 7, "Claude"), redRow(qa, 7, "Claude")]}
          title="Other failed builds"
          busy={false}
          error={id === null ? null : { id, text: "app build is green now. There is nothing to fix." }}
          onAct={() => {}}
        />,
      );
    const rows = (id: string | null) => html(id).split("<li ").slice(1);
    const [first, second] = rows("5 app");
    expect(first).toContain("This PR broke app build: The test needs the new name.");
    expect(first).toContain('Let Claude fix it<span class="sr-only"> for app build</span>');
    expect(first).toContain('href="https://ci.example.invalid/job/app/7"');
    expect(first).toMatch(/role="alert"[^>]*>app build is green now\. There is nothing to fix\./);
    expect(second).toContain("QA tests failed.");
    expect(second).toContain('Let Claude find the cause<span class="sr-only"> for QA tests</span>');
    expect(second).not.toContain("green now");
    expect(html(null)).not.toContain('role="alert"');
  });
});
