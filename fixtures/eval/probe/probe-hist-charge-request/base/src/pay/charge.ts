import type { ChargeRequest, Gateway } from "./gateway";

export type Order = { id: string; currency: string; totalCents: number };

// Charges the total of the order. Returns the charge ID of the gateway.
export async function chargeOrder(gateway: Gateway, order: Order): Promise<string> {
  const body: ChargeRequest = { orderId: order.id, currency: order.currency, amount: order.totalCents };
  return (await gateway.post("/charges", body)).id;
}
