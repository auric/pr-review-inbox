export type Page<T> = { items: T[]; page: number; pages: number };

export function pageOf<T>(all: T[], page: number, size: number): Page<T> {
  const start = (page - 1) * size;
  return { items: all.slice(start, start + size), page, pages: pageCount(all.length, size) };
}

export function pageCount(total: number, size: number): number {
  return Math.ceil(total / size);
}
