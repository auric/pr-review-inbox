// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// "Fix all" and "Fix selected" of the own review points of a task part.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskPointDto } from "../../src/shared/dto";
import { fixPointsLabel } from "../../src/web/tasks/model";
import { LeftPoints, OwnPoints } from "../../src/web/tasks/OwnPoints";

const point = (id: number): TaskPointDto => ({ id, severity: "minor", path: `src/f${id}.ts`, line: id, text: `Point ${id}.` });
const html = (points: TaskPointDto[], working = false) =>
  renderToStaticMarkup(<OwnPoints points={points} runner="Claude" busy={false} working={working} onFix={() => {}} />);
const buttonOf = (h: string) => h.match(/<button[^>]*>[^<]*<\/button>/)?.[0] ?? "";

describe("own review points", () => {
  test("beside an open PR: a closed fold with each place and text, no button to fix, and the hint only with the Tell box (AC-PRG295, AC-PRG296)", () => {
    const left = (points: TaskPointDto[], tell: boolean) =>
      renderToStaticMarkup(<LeftPoints points={points} runner="Claude" tell={tell} />).replaceAll("&#x27;", "'");
    const two = left([point(1), point(2)], true);
    expect(two).toContain('<details data-left-points="true"><summary');
    for (const text of ["2 points of Claude's own review", "src/f1.ts:1", "Point 2.", "To fix one, tell Claude."])
      expect(two).toContain(text);
    expect(two).not.toContain("<button");
    const one = left([point(1)], false);
    expect(one).toContain("1 point of Claude's own review");
    expect(one).not.toContain("tell Claude");
    expect(left([], true)).toBe("");
  });

  test("the label counts all points, or the ticked points when the user leaves some out", () => {
    expect([fixPointsLabel(1), fixPointsLabel(5), fixPointsLabel(5, 3), fixPointsLabel(5, 0)]).toEqual([
      "Fix the point",
      "Fix all (5)",
      "Fix selected (3)",
      "Fix selected (0)",
    ]);
  });

  test("Fix all and a check box per point show for 2 or more points only", () => {
    const one = html([point(1)]);
    expect([one.includes("Fix all"), one.includes('type="checkbox"'), buttonOf(one).includes("Fix the point")]).toEqual([
      false,
      false,
      true,
    ]);
    const three = html([point(1), point(2), point(3)]);
    expect(buttonOf(three)).toContain("Fix all (3)");
    expect(three.match(/type="checkbox"/g)).toHaveLength(3);
    expect(buttonOf(three)).not.toMatch(/ disabled=""/);
  });

  test("while a run works on the task, Fix is disabled with the reason", () => {
    const h = html([point(1), point(2)], true);
    expect(buttonOf(h)).toMatch(/ disabled=""/);
    expect(h).toContain("Claude works on the task. Fix waits for the end of the run.");
  });
});
