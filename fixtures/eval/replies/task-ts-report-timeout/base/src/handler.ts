import { createReport } from "./report";

export interface Reply {
  status: number;
  body: string;
}

// GET /report?format=<json or ndjson>
export async function reportHandler(query: { format?: string }): Promise<Reply> {
  const format = query.format === "ndjson" ? "ndjson" : "json";
  return { status: 200, body: await createReport({ format }) };
}
