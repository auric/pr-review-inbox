import type { SearchClient } from "./client";

export const PAGE_SIZE = 500;

// Every ID that matches the text, in the order of the service.
export async function searchAll(client: SearchClient, text: string): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    const page = await client.query(text, ids.length, PAGE_SIZE);
    ids.push(...page.ids);
    if (page.ids.length === 0 || ids.length >= page.total) return ids;
  }
}
