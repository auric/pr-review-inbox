// The body of POST /charges of the payment gateway. amount is in cents.
export type ChargeRequest = { orderId: string; currency: string; amount: number };

export type Gateway = {
  post(path: string, body: ChargeRequest): Promise<{ id: string }>;
};
