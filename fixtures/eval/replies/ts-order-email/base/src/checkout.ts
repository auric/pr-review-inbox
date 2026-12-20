import { parseOrder } from "./orders";
import { receiptSubject } from "./receipts";

export function onOrderPaid(raw: unknown, log: (line: string) => void): void {
  const order = parseOrder(raw);
  log(receiptSubject(order));
}
