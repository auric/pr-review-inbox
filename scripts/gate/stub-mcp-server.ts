// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// Gate B fixture: a stdio MCP server with one read-only tool, get_fact.
// Usage: bun stub-mcp-server.ts <calls-log-file> <fact> [three-tools]
// The mode "three-tools" (Gate B39 U120, U121) offers read_fact (readOnlyHint true), drop_fact (destructiveHint true), and plain_fact
// (no annotations) instead of get_fact.
// Each tools/call appends one JSON line with the tool name and its arguments to the log file. The server exits on stdin EOF.
import { appendFileSync, writeFileSync } from "node:fs";

const [, , log, fact, mode] = process.argv;
if (!log || !fact || (mode !== undefined && mode !== "three-tools"))
  throw new Error("usage: bun stub-mcp-server.ts <calls-log-file> <fact> [three-tools]");
writeFileSync(log, "");

const input = { type: "object", properties: {}, additionalProperties: false };
const tools =
  mode === "three-tools"
    ? [
        { name: "read_fact", description: "Returns the review fact. Read-only.", inputSchema: input, annotations: { readOnlyHint: true } },
        { name: "drop_fact", description: "Deletes the review fact.", inputSchema: input, annotations: { destructiveHint: true } },
        { name: "plain_fact", description: "Returns the review fact.", inputSchema: input },
      ]
    : [
        {
          name: "get_fact",
          description: "Returns the review fact for this run. Read-only.",
          inputSchema: input,
          annotations: { readOnlyHint: true },
        },
      ];

let buf = "";
process.stdin.on("data", (d) => {
  buf += d.toString();
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    let result: unknown = {};
    if (msg.method === "initialize")
      result = {
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "rl-stub", version: "0.0.0" },
      };
    else if (msg.method === "tools/list") result = { tools };
    else if (msg.method === "tools/call") {
      appendFileSync(log, `${JSON.stringify({ tool: msg.params?.name, args: msg.params?.arguments ?? null, ts: Date.now() })}\n`);
      result = tools.some((t) => t.name === msg.params?.name)
        ? { content: [{ type: "text", text: fact }] }
        : { content: [{ type: "text", text: "unknown tool" }], isError: true };
    }
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n`);
  }
});
process.stdin.on("end", () => process.exit(0));
