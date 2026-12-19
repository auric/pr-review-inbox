export type OrderItem = { sku: string; name: string; quantity: number; unitCents: number };
export type Order = { id: string; currency: string; items: OrderItem[] };
