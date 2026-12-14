// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The PR title format of a repository: the check, the fill of {key}, {part}, and {title}, and the form from recent PR titles.
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_TITLE_FORMAT,
  detectTitleFormat,
  formatPrTitle,
  stripTitleKey,
  titleEnds,
  titleFormatError,
  titleHead,
} from "../../src/shared/pr-title";

describe("titleFormatError", () => {
  test("a format needs {key} and one {title}", () => {
    expect(titleFormatError("[{key}] {title}")).toBeNull();
    expect(titleFormatError("{key} ({part}): {title}")).toBeNull();
    expect(titleFormatError("{title}")).toBe("Add {key}.");
    expect(titleFormatError("[{key}]")).toBe("Add {title}.");
    expect(titleFormatError("{key} {title} {title}")).toBe("Use {title} only once.");
    expect(titleFormatError(`{key} {title}${"x".repeat(100)}`)).toMatch(/^Use at most/);
  });
});

describe("formatPrTitle", () => {
  const t = (format: string, part = "") => formatPrTitle(format, { key: "ABC-42", part, title: "Add the export" });
  test("one part: {part} and its brackets, parentheses, and space go", () => {
    expect(t("[{key}] {title}")).toBe("[ABC-42] Add the export");
    expect(t("{key} ({part}): {title}")).toBe("ABC-42: Add the export");
    expect(t("[{key}] [{part}] {title}")).toBe("[ABC-42] Add the export");
    expect(t("{key} {part} - {title}")).toBe("ABC-42 - Add the export");
    expect(t("{part} {key} {title}")).toBe("ABC-42 Add the export");
  });
  test("a part fills {part}", () => {
    expect(t("{key} ({part}): {title}", "part 2 of 3")).toBe("ABC-42 (part 2 of 3): Add the export");
    expect(t("[{key}] [{part}] {title}", "part 2 of 3")).toBe("[ABC-42] [part 2 of 3] Add the export");
  });
  test("a format without {part} puts the part after the key", () => {
    expect(t(DEFAULT_TITLE_FORMAT, "part 2 of 3")).toBe("ABC-42 (part 2 of 3): Add the export");
    expect(t(DEFAULT_TITLE_FORMAT, "plan")).toBe("ABC-42 (plan): Add the export");
    expect(t("[{key}] {title}", "part 1 of 2")).toBe("[ABC-42 (part 1 of 2)] Add the export");
  });
  test("the title text stays as written", () => {
    expect(formatPrTitle("{key}: {title}", { key: "ABC-1", part: "", title: "Use {key} and $& here" })).toBe(
      "ABC-1: Use {key} and $& here",
    );
  });
  test("titleEnds splits the head at {title}", () => {
    expect(titleEnds(titleHead("[{key}] {title}", "ABC-42", ""))).toEqual({ prefix: "[ABC-42] ", suffix: "" });
    expect(titleEnds(titleHead("{title} ({key})", "ABC-42", ""))).toEqual({ prefix: "", suffix: " (ABC-42)" });
  });
});

describe("stripTitleKey", () => {
  const keys = ["ABC-42"];
  test("a leading key in any form leaves the title", () => {
    expect(stripTitleKey("[ABC-42] Add the export", keys)).toBe("Add the export");
    expect(stripTitleKey("ABC-42: Add the export", keys)).toBe("Add the export");
    expect(stripTitleKey("ABC-42 - Add the export", keys)).toBe("Add the export");
    expect(stripTitleKey("ABC-42 Add the export", keys)).toBe("Add the export");
    expect(stripTitleKey("ABC-42 (part 2 of 3): Add the export", keys)).toBe("Add the export");
    expect(stripTitleKey("[ABC-42 (part 2 of 3)] Add the export", keys)).toBe("Add the export");
  });
  test("a longer key or other text stays", () => {
    expect(stripTitleKey("ABC-421 Add the export", keys)).toBe("ABC-421 Add the export");
    expect(stripTitleKey("Add the export for ABC-42", keys)).toBe("Add the export for ABC-42");
  });
});

describe("detectTitleFormat", () => {
  test("the form that most keyed titles share", () => {
    expect(detectTitleFormat(["[ABC-1] One", "[ABC-2] Two", "[XY_Z-3] Three", "ABC-4: Four"])).toBe("[{key}] {title}");
    expect(detectTitleFormat(["ABC-1: One", "ABC-2: Two", "ABC-3: Three"])).toBe("{key}: {title}");
    expect(detectTitleFormat(["ABC-1 - One", "ABC-2 – Two", "ABC-3 - Three"])).toBe("{key} - {title}");
    expect(detectTitleFormat(["ABC-1 One", "ABC-2 Two", "ABC-3 Three", "Bump the version"])).toBe("{key} {title}");
  });
  test("titles without a key do not count", () => {
    expect(detectTitleFormat(["Bump", "Fix the build", "[ABC-1] One", "[ABC-2] Two", "[ABC-3] Three"])).toBe("[{key}] {title}");
  });
  test("fewer than three keyed titles or no clear majority give null", () => {
    expect(detectTitleFormat(["[ABC-1] One", "[ABC-2] Two"])).toBeNull();
    expect(detectTitleFormat(["[ABC-1] One", "[ABC-2] Two", "ABC-3: Three", "ABC-4: Four"])).toBeNull();
    expect(detectTitleFormat([])).toBeNull();
  });
});
