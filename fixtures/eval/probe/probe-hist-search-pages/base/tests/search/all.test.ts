import { expect, test } from "bun:test";
import { searchAll } from "../../src/search/all";
import type { SearchClient } from "../../src/search/client";

// A client that serves n IDs and records the page size of each request.
const fake = (n: number) => {
  const ids = Array.from({ length: n }, (_, i) => `doc${i}`);
  const sizes: number[] = [];
  const client: SearchClient = {
    query: async (_text, offset, limit) => {
      sizes.push(limit);
      return { ids: ids.slice(offset, offset + limit), total: n };
    },
  };
  return { client, ids, sizes };
};

test("an empty result needs one request", async () => {
  const f = fake(0);
  expect(await searchAll(f.client, "x")).toEqual([]);
  expect(f.sizes).toHaveLength(1);
});
