export type Row = Record<string, string | number>;

const SOURCE = "http://127.0.0.1:8090/rows";

export async function loadRows(timeoutMs: number): Promise<Row[]> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const r = await fetch(SOURCE, { signal: abort.signal });
    if (!r.ok) throw new Error(`rows: status ${r.status}`);
    return (await r.json()) as Row[];
  } finally {
    clearTimeout(timer);
  }
}
