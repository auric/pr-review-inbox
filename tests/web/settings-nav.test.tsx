// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The section links of Settings (docs/plans/ui-polish-design.md section 7): the menu in the list pane, and the row of a narrow window.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsSection } from "../../src/web/lib/route";
import { SectionNav } from "../../src/web/settings/SectionNav";

const GROUPS: [string, [SettingsSection, string][]][] = [
  ["Review", [["profiles", "Review profiles"]]],
  [
    "Connections",
    [
      ["connection", "Forge"],
      ["ci", "CI server"],
    ],
  ],
];
const html = (stacked: boolean) =>
  renderToStaticMarkup(<SectionNav groups={GROUPS} active="h-ci" stacked={stacked} listRef={{ current: null }} onPick={() => {}} />);
const links = (s: string) => [...s.matchAll(/<a [^>]*>[^<]*<\/a>/g)].map((m) => m[0]);

describe("SectionNav", () => {
  for (const stacked of [true, false]) {
    test(`${stacked ? "the menu" : "the narrow row"} has each section with its URL and marks only the section on screen`, () => {
      const s = html(stacked);
      expect(s).toContain('<nav aria-label="Settings sections"');
      const all = links(s);
      expect(all.map((a) => /href="([^"]*)"/.exec(a)?.[1])).toEqual(["/settings/profiles", "/settings/connection", "/settings/ci"]);
      expect(all.map((a) => a.includes('aria-current="true"'))).toEqual([false, false, true]);
      for (const g of ["Review", "Connections"]) expect(s).toContain(`aria-labelledby="sec-group-${g}"`);
    });
  }

  test("the menu marks the section also by its weight, and a long title wraps", () => {
    const [first, , active] = links(html(true));
    expect(active).toContain("font-semibold");
    expect(first).not.toContain("font-semibold");
    expect(first).not.toContain("whitespace-nowrap");
  });
});
