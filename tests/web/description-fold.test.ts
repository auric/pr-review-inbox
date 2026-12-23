// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { expect, test } from "bun:test";
import { foldText } from "../../src/web/pr/description";

test("the folded description shows the first real text, without the AI mark and the headings before it", () => {
  expect(foldText("\u{1F916}\n\n## What changed\n\nText.\n\nMore.")).toBe("Text.");
  expect(foldText("\u{1F916} ## What changed\n\n### Why\nText.\nLine 2.\n\nMore.")).toBe("Text.\nLine 2.");
  expect(foldText("## What changed\n\nText.")).toBe("Text.");
  expect(foldText("#12 is the base.\n\nMore.")).toBe("#12 is the base.");
  expect(foldText("\u{1F916} Old form.\n\nMore.")).toBe("\u{1F916} Old form.");
  expect(foldText("Plain.\n\nMore.")).toBe("Plain.");
});

test("without other text, the mark stays with the first heading", () => {
  expect(foldText("\u{1F916}\n\n## What changed\n\n## Risks")).toBe("\u{1F916}\n\n## What changed");
  expect(foldText("## What changed\n\n## Risks")).toBe("## What changed");
  expect(foldText("\u{1F916}")).toBe("\u{1F916}");
  expect(foldText("")).toBe("");
});
