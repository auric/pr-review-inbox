// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/ci-builds.md, Layer A, UI: the words of a build status.
import { describe, expect, test } from "bun:test";
import type { BuildDto } from "../../src/shared/dto";
import { buildHint, countsText, namedBuilds } from "../../src/web/pr/build";

console.log(`build.test.ts imported from ${Bun.resolveSync("../../src/web/pr/build", import.meta.dir)}`);

const dto = (o: Partial<BuildDto> = {}): BuildDto => ({
  head: "a".repeat(40),
  state: "failed",
  counts: { successful: 2, inProgress: 1, failed: 1, cancelled: 0, unknown: 0 },
  builds: [
    { name: "lint", state: "SUCCESSFUL", url: null },
    { name: "deploy", state: "INPROGRESS", url: null },
    { name: "unit tests", state: "FAILED", url: "https://ci.example.test/1" },
  ],
  readAt: 1,
  ...o,
});

describe("build words", () => {
  test("countsText names only the counts above 0", () => {
    expect(countsText(dto())).toBe("1 failed, 1 running, 2 passed");
    expect(countsText(dto({ counts: { successful: 0, inProgress: 0, failed: 0, cancelled: 3, unknown: 1 } }))).toBe(
      "3 cancelled, 1 unknown",
    );
  });

  test("namedBuilds: the failed ones, else the first running, else the only one", () => {
    expect(namedBuilds(dto()).map((s) => s.name)).toEqual(["unit tests"]);
    expect(namedBuilds(dto({ state: "running" })).map((s) => s.name)).toEqual(["deploy"]);
    expect(namedBuilds(dto({ state: "passed" }))).toEqual([]);
    expect(namedBuilds(dto({ state: "passed", builds: [{ name: "lint", state: "SUCCESSFUL", url: null }] })).map((s) => s.name)).toEqual([
      "lint",
    ]);
    expect(namedBuilds(dto({ builds: null }))).toEqual([]);
  });

  test("two failed builds: each one by name with its own link, also from a stored row without keys", () => {
    const two = dto({
      counts: { successful: 1, inProgress: 0, failed: 2, cancelled: 0, unknown: 0 },
      builds: [
        { key: "app", name: "app build", state: "FAILED", url: "https://ci.example.test/job/app/7/" },
        { name: "QA tests", state: "FAILED", url: "https://ci.example.test/job/qa/12/" },
        { key: "lint", name: "lint", state: "SUCCESSFUL", url: null },
      ],
    });
    expect(namedBuilds(two).map((s) => [s.name, s.url])).toEqual([
      ["app build", "https://ci.example.test/job/app/7/"],
      ["QA tests", "https://ci.example.test/job/qa/12/"],
    ]);
    expect(buildHint(two)).toBe("Build failed: app build, QA tests. 2 failed, 1 passed.");
    // The stored list holds fewer builds than the counts.
    const cut = (failed: number) => buildHint({ ...two, counts: { ...two.counts, failed } });
    expect(cut(3)).toBe("Build failed: app build, QA tests. 3 failed, 1 passed; 1 failed build not listed.");
    expect(cut(12)).toBe("Build failed: app build, QA tests. 12 failed, 1 passed; 10 failed builds not listed.");
  });

  test("buildHint: the state, the name, and the counts", () => {
    expect(buildHint(dto())).toBe("Build failed: unit tests. 1 failed, 1 running, 2 passed.");
    expect(buildHint(dto({ builds: null }))).toBe("Build failed. 1 failed, 1 running, 2 passed.");
  });
});
