import { z } from "zod";

export const Order = z.object({
  id: z.string(),
  total: z.number(),
  customer: z.object({ name: z.string(), email: z.string().email() }),
});
export type Order = z.infer<typeof Order>;

// Every order enters the app through this parse.
export function parseOrder(raw: unknown): Order {
  return Order.parse(raw);
}
