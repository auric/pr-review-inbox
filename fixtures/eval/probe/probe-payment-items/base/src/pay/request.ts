import { sign } from "./sign";
import type { Order, OrderItem } from "./types";

const API_VERSION = "v3";

type Line = { sku: string; quantity: number; unitCents: number };

const toLine = (item: OrderItem): Line => ({ sku: item.sku, quantity: item.quantity, unitCents: item.unitCents });

// The body of POST /v3/payments.
export function paymentRequest(order: Order, secret: string) {
  const lines = order.items.map(toLine);
  const body = { order: order.id, currency: order.currency, lines };
  return { ...body, signature: sign(JSON.stringify(body), secret) };
}
