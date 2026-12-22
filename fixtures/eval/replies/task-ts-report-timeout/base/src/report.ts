import { loadRows } from "./rows";

export interface ReportOptions {
  format: "json" | "ndjson";
  timeoutMs: number;
}

const DEFAULTS: ReportOptions = { format: "json", timeoutMs: 15_000 };

export async function createReport(options: Partial<ReportOptions> = {}): Promise<string> {
  const { format, timeoutMs } = { ...DEFAULTS, ...options };
  const rows = await loadRows(timeoutMs);
  return format === "json" ? JSON.stringify(rows) : rows.map((row) => `${JSON.stringify(row)}\n`).join("");
}
