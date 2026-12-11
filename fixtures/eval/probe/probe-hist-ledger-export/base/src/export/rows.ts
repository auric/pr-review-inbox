import type { LedgerClient } from "./client";

export type Row = { account: string; amountCents: number; bookedAt: string };

// Sends the rows of one night to the ledger, in order.
export async function exportRows(client: LedgerClient, rows: Row[]): Promise<void> {
  await client.post("/v2/rows", { rows });
}
