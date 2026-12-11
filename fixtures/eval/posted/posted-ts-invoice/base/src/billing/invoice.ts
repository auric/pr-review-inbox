export type Line = { sku: string; priceCents: number; qty: number };

export function lineTotal(line: Line): number {
  return line.priceCents * line.qty;
}

export function invoiceTotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0);
}
