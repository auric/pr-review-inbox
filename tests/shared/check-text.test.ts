// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov
import { expect, test } from "bun:test";
import { checkText } from "../../src/shared/dto";

test("a check has no character that a page does not show", () => {
  for (const c of [0xe0151, 0xe0041, 0x3164, 0x34f, 0x2800, 0x200b, 0x202e, 0xad, 0x2028, 0xa])
    expect([c, checkText.safeParse(`a${String.fromCodePoint(c)}b`).success]).toEqual([c, false]);
  expect(checkText.safeParse("\ufe0f").success).toBe(false);
  expect(checkText.parse(" \u26a0\ufe0f Ma\u00df \u30b3\u30e1 ")).toBe("\u26a0 Ma\u00df \u30b3\u30e1");
});
