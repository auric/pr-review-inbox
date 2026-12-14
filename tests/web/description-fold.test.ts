// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

import { expect, test } from "bun:test";
import { foldBlocks } from "../../src/web/pr/description";

test("the folded description shows the AI mark with the first real block", () => {
  expect(foldBlocks("\u{1F916}\n\n## What changed\n\nText.\n\nMore.")).toEqual(["\u{1F916}\n\n## What changed", "Text.", "More."]);
  expect(foldBlocks("\u{1F916}\n\n## What changed")).toEqual(["\u{1F916}\n\n## What changed"]);
  expect(foldBlocks("\u{1F916} Old form.\n\nMore.")).toEqual(["\u{1F916} Old form.", "More."]);
  expect(foldBlocks("\u{1F916}")).toEqual(["\u{1F916}"]);
  expect(foldBlocks("Plain.\n\nMore.")).toEqual(["Plain.", "More."]);
});
