// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

const MARK = "\u{1F916}";
// CommonMark 4.2: an ATX heading.
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;

// The folded text of a description: its first paragraph of real text, without the AI mark (src/shared/mark.ts) and the headings before
// it. When only headings follow the mark, the mark stays with the first one. The caller shows the full text when it equals the result.
export function foldText(text: string): string {
  const blocks = text.split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => {
      const t = l.startsWith(MARK) ? l.slice(MARK.length).trimStart() : l;
      return t.trim() !== "" && !HEADING.test(t);
    });
    if (at >= 0) return lines.slice(at).join("\n");
  }
  return blocks[0] === MARK && blocks.length > 1 ? `${MARK}\n\n${blocks[1]}` : (blocks[0] ?? "");
}
