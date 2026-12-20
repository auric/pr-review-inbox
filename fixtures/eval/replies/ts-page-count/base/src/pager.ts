import type { Page } from "./paging";

// The links under a result list: one link per page, from 1 to page.pages.
export function pagerLinks<T>(page: Page<T>, base: string): string[] {
  const links: string[] = [];
  for (let p = 1; p <= page.pages; p++) links.push(`${base}?page=${p}`);
  return links;
}
