// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// docs/plans/review-v2/line-history.md section 4.2 and AC-LH18: what one recorded run of the fake CLI holds of the line history. The
// fake CLI records the parsed --mcp-config and --agents files of each run (fake-claude.ts record).
import { GIT_SERVER, LINE_HISTORY_LINES } from "../../src/server/review/catalog";
import { LINE_HISTORY_TOOL } from "../../src/server/review/git-mcp";

console.log(`line-history.ts imported from ${Bun.resolveSync("../../src/server/review/catalog", import.meta.dir)}`);

type Recorded = {
  mcp?: Record<string, { args?: string[] }> | null;
  agents?: Record<string, { prompt: string; tools?: string[] }> | null;
};
export const LINE_HISTORY_NAME = `mcp__${GIT_SERVER}__${LINE_HISTORY_TOOL}`;
const PROJECTS = "--task-projects=";

// tool: the rl-git args hold --line-history. projects: the --task-projects list, or null without the flag. lines: the agents that hold
// LINE_HISTORY_LINES once and in one piece. tools: the agents with git_line_history in their tools. An agent with a part of the lines
// throws.
export function lineHistory(call: object) {
  const c = call as Recorded;
  const args = c.mcp?.[GIT_SERVER]?.args ?? [];
  const agents = Object.entries(c.agents ?? {});
  const lines = agents.filter(([name, a]) => {
    const l = a.prompt.split("\n");
    const counts = LINE_HISTORY_LINES.map((x) => l.filter((y) => y === x).length);
    if (counts.every((n) => n === 0)) return false;
    const at = l.indexOf(LINE_HISTORY_LINES[0] as string);
    if (counts.some((n) => n !== 1) || LINE_HISTORY_LINES.some((x, i) => l[at + i] !== x))
      throw new Error(`${name} holds a part of the lines.`);
    return true;
  });
  const projects = args.find((a) => a.startsWith(PROJECTS));
  return {
    tool: args.includes("--line-history"),
    projects: projects === undefined ? null : projects.slice(PROJECTS.length),
    lines: lines.map(([name]) => name),
    tools: agents.filter(([, a]) => a.tools?.includes(LINE_HISTORY_NAME)).map(([name]) => name),
  };
}

// AC-LH18: each agent with the lines has the tool, and then the server registers it.
export function paired(call: object) {
  const h = lineHistory(call);
  return h.lines.every((n) => h.tools.includes(n)) && (h.lines.length === 0 || h.tool) && (h.tools.length === 0 || h.tool);
}
