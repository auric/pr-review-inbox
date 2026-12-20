import type { Order } from "./orders";

export function receiptSubject(order: Order): string {
  return `Your order ${order.id}`;
}
