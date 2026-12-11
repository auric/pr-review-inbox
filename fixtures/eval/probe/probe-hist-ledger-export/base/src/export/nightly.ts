import type { LedgerClient } from "./client";
import { exportRows, type Row } from "./rows";

// The nightly job. rows holds the rows that were booked since the last run.
export async function runNightly(client: LedgerClient, rows: Row[]): Promise<void> {
  await exportRows(client, rows);
  console.log(`Exported ${rows.length} rows.`);
}
