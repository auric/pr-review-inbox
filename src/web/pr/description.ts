// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// The Markdown blocks of a description. A first block with only the AI mark (src/server/publish/plan.ts) joins the next block, so the
// folded text shows the first real block.
export function foldBlocks(text: string): string[] {
  const blocks = text.split(/\n\s*\n/);
  return blocks[0] === "\u{1F916}" && blocks.length > 1 ? [`${blocks[0]}\n\n${blocks[1]}`, ...blocks.slice(2)] : blocks;
}
