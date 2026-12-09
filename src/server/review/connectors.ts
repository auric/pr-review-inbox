// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Ihor Lifanov

// claude.ai connectors through the mcp_status control request of Claude Code (docs/plans/review-v2/claude-connectors.md D1 and D2,
// Gate B39). A connector URL and ID are account IDs. They leave this module only in Connector.config, which goes only into the run's
// mcp.json. Raw reply lines and row error texts never leave this module and never reach the log.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { MCP_CONNECTOR_STATUSES, type McpConnectorDto, type McpConnectorStatus, type McpToolDto, mcpName } from "../../shared/dto";
import { childEnv, killTree, readText, removeCwdFolders } from "./claude";
import { readJson } from "./skills";

export const POLL_MS = 500;
export const LIST_MAX_MS = 30_000;
// Gate B39 run 2 (U121.allowlist): this allowlist keeps the connectors once the listing polls until connectorsPending clears. It stops
// stdio servers, also those of plugins.
export const ALLOWLIST = { allowedMcpServers: [{ serverUrl: "https://*" }] };
// U118: the CLI exits on stdin EOF.
const EXIT_MS = 5_000;
// The read of the last stdout lines after the exit.
const DRAIN_MS = 1_000;
const MAX_DESCRIPTION = 500;

// A failure with a message that holds no URL, header, or command text.
export class McpListError extends Error {
  override name = "McpListError";
}

// D1, the CLI name rule: each character outside [A-Za-z0-9_-] becomes "_".
export const idOf = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "_");
// U119: each connector name starts with "claude.ai ", so each connector ID starts with this prefix.
export const CONNECTOR_PREFIX = idOf("claude.ai ");
// D1: a full tool name is mcp__<ID>__<tool>. A lazy match breaks on an ID with "__" in it.
export function bareTool(id: string, name: string) {
  const prefix = `mcp__${id}__`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

// D2 listing argv. --tools "" and no prompt: the process runs no turn, so it makes no model call and no tool call.
export const listingArgs = (settings?: object) => [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--restricted",
  "--tools",
  "",
  ...(settings ? ["--settings", JSON.stringify(settings)] : []),
  "--no-session-persistence",
];
export const controlLine = (id: string, request: Record<string, unknown>) =>
  `${JSON.stringify({ type: "control_request", request_id: id, request })}\n`;
export const statusLine = (id: string) => controlLine(id, { subtype: "mcp_status" });

// D2 poll: ask again every pollMs while pending, for at most maxMs. It stops at the first request with no reply.
export async function poll<R>(
  ask: (id: string) => Promise<R | undefined>,
  pending: (r: R) => boolean,
  o: { pollMs?: number; maxMs?: number; sleep?: (ms: number) => Promise<unknown>; now?: () => number } = {},
) {
  const { pollMs = POLL_MS, maxMs = LIST_MAX_MS, sleep = Bun.sleep, now = Date.now } = o;
  const start = now();
  let reply: R | undefined;
  for (let polls = 1; ; polls++) {
    const r = await ask(`status-${polls}`);
    if (r) reply = r;
    if (!r || !pending(r) || now() - start >= maxMs) return { reply, polls };
    await sleep(pollMs);
  }
}

// id: the mcp.json key. label: the Claude Code name. config: null without a claudeai-proxy config with an https URL and a string ID.
export type Connector = {
  id: string;
  label: string;
  status: McpConnectorStatus;
  tools: McpToolDto[];
  config: { url: string; id: string } | null;
};

// Each schema keeps only the fields that it names. Every other field of a row drops in the parse.
const toolSchema = z.object({
  name: z.string(),
  // Display text only, so a bad value reads as no description.
  description: z.string().optional().catch(undefined),
  // U120: a mark that is not set is absent, not false.
  annotations: z.object({ readOnly: z.boolean().optional(), destructive: z.boolean().optional() }).optional(),
});
const httpsUrl = z.string().refine((u) => URL.canParse(u) && new URL(u).protocol === "https:");
const configSchema = z.object({ type: z.literal("claudeai-proxy"), url: httpsUrl, id: z.string().min(1) });
const rowSchema = z.object({
  scope: z.literal("claudeai"),
  name: z.string(),
  status: z.enum(MCP_CONNECTOR_STATUSES).catch("failed"),
  // Gate B39 run 2: a row that needs a sign-in has no tools key. Only connected rows give tools, so a bad value drops no row.
  tools: z.array(z.unknown()).optional().catch(undefined),
  config: z.unknown(),
});
const replySchema = z.object({ connectorsPending: z.boolean().optional(), mcpServers: z.array(z.unknown()) });
const responseSchema = z.object({
  type: z.literal("control_response"),
  response: z.object({ subtype: z.string(), request_id: z.string(), response: z.unknown() }),
});

// Unicode control, format, and line or paragraph separator characters. The label goes into gap lines, logs, and DTOs.
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

// D1 and D2: only rows with scope claudeai. taken: the IDs of the user, plugin, and app servers, which win a clash. The first connector
// wins a duplicate ID. Tools come only from a connected row, so the sign-in tools of a connector that needs a sign-in never show. A run
// cannot load a connector without a claudeai-proxy config, so such a row reads as failed.
export function connectorRows(servers: unknown[], taken: ReadonlySet<string>): Connector[] {
  const seen = new Set(taken);
  const out: Connector[] = [];
  for (const raw of servers) {
    const r = rowSchema.safeParse(raw);
    if (!r.success) continue;
    const id = idOf(r.data.name);
    if (!mcpName.safeParse(id).success || seen.has(id)) continue;
    seen.add(id);
    const c = configSchema.safeParse(r.data.config);
    const status = r.data.status === "connected" && !c.success ? "failed" : r.data.status;
    out.push({
      id,
      label: r.data.name.replace(CONTROL, ""),
      status,
      tools: status === "connected" ? toolsOf(id, r.data.tools ?? []) : [],
      config: c.success ? { url: c.data.url, id: c.data.id } : null,
    });
  }
  return out;
}

function toolsOf(id: string, raw: unknown[]): McpToolDto[] {
  return raw.flatMap((x) => {
    const t = toolSchema.safeParse(x);
    const name = t.success ? bareTool(id, t.data.name) : "";
    if (!t.success || !mcpName.safeParse(name).success) return [];
    return [
      {
        name,
        description: (t.data.description ?? "").slice(0, MAX_DESCRIPTION),
        readOnlyHint: t.data.annotations?.readOnly ?? null,
        destructiveHint: t.data.annotations?.destructive ?? null,
      },
    ];
  });
}

// D3: the DTO names each field, so the URL and ID never reach it.
export const connectorDto = (c: Connector): McpConnectorDto => ({
  name: c.id,
  transport: "http",
  source: "claudeai",
  label: c.label,
  status: c.status,
  tools: c.tools,
});

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const quiet = (f: () => unknown) => {
  try {
    const v = f();
    if (v instanceof Promise) v.catch(() => {});
  } catch {}
};

// taken: see connectorRows. configDir: the Claude Code config folder. projectsDir: the per-cwd session folders that the CLI can write
// (Gate B4). pollMs and maxMs: tests pass short times.
export type ListOptions = { taken: ReadonlySet<string>; configDir: string; projectsDir?: string; pollMs?: number; maxMs?: number };

// D2: starts the CLI in a new empty folder with no prompt and asks for mcp_status until no connector is pending. --restricted ignores
// the user settings file, so the app reads disableClaudeAiConnectors itself. Rows that are still pending at the time cap come back as
// pending. No reply, or connectorsPending still true at the cap, raises McpListError.
export async function listConnectors(command: string[], o: ListOptions): Promise<Connector[]> {
  const settings = readJson(join(o.configDir, "settings.json"));
  if (record(settings) && settings.disableClaudeAiConnectors === true) return [];
  const { pollMs = POLL_MS, maxMs = LIST_MAX_MS } = o;
  // The long path, as the runner uses: the CLI names its per-cwd folders after it, and tmpdir() can be an 8.3 path on Windows.
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "rl-connectors-")));
  let proc: Bun.Subprocess<"pipe", "pipe", "ignore"> | undefined;
  try {
    try {
      proc = Bun.spawn([...command, ...listingArgs(ALLOWLIST)], {
        cwd,
        env: childEnv(),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        // POSIX: a new process group, so one kill ends the tree.
        detached: process.platform !== "win32",
      });
    } catch {
      throw new McpListError("Claude Code did not start");
    }
    const p = proc;
    let exited = false;
    void p.exited.then(() => {
      exited = true;
    });
    const replies = new Map<string, { ok: boolean; body: unknown }>();
    let buf = "";
    const reading = readText(p.stdout, (text) => {
      buf += text;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let json: unknown;
        try {
          json = JSON.parse(line);
        } catch {
          continue;
        }
        const r = responseSchema.safeParse(json);
        if (r.success)
          replies.set(r.data.response.request_id, { ok: r.data.response.subtype === "success", body: r.data.response.response });
      }
    }).catch(() => {});
    const end = Date.now() + maxMs;
    const ask = async (id: string) => {
      quiet(() => p.stdin.write(statusLine(id)));
      quiet(() => p.stdin.flush());
      while (!replies.has(id) && !exited && Date.now() < end) await Bun.sleep(25);
      // The process can exit before its last line is read. A child that keeps the stdout handle keeps the read open, so the wait has a cap.
      if (!replies.has(id) && exited) await Promise.race([reading, Bun.sleep(DRAIN_MS)]);
      const r = replies.get(id);
      if (!r) return undefined;
      const body = replySchema.safeParse(r.body);
      if (!r.ok) throw new McpListError("Claude Code refused the status request");
      if (!body.success) throw new McpListError("Claude Code sent an unknown status reply");
      const connectors = connectorRows(body.data.mcpServers, o.taken);
      return { waiting: body.data.connectorsPending === true, connectors };
    };
    const { reply } = await poll(ask, (r) => r.waiting || r.connectors.some((c) => c.status === "pending"), { pollMs, maxMs });
    const secs = Math.ceil(maxMs / 1000);
    if (!reply) throw new McpListError(exited ? "Claude Code ended before it answered" : `no answer in ${secs} s`);
    if (reply.waiting) throw new McpListError(`no connector list in ${secs} s`);
    return reply.connectors;
  } finally {
    if (proc) {
      const p = proc;
      quiet(() => p.stdin.end());
      const done = await Promise.race([p.exited.then(() => true), Bun.sleep(EXIT_MS).then(() => false)]);
      if (!done) {
        await killTree(p.pid).catch(() => {});
        // POSIX: the group kill returns at once, and the process stays a zombie until Bun reaps it.
        await Promise.race([p.exited, Bun.sleep(EXIT_MS)]);
      }
    }
    // Windows locks the cwd of a live process. The retries cover the exit after the kill. A folder left behind does not fail the listing.
    try {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {}
    if (o.projectsDir) removeCwdFolders(cwd, o.projectsDir);
  }
}
