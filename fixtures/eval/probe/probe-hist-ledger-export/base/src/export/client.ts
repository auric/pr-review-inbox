// The HTTP client of the ledger service.
export type LedgerClient = {
  // Rejects when the service does not answer with a 2xx status.
  post(path: string, body: unknown): Promise<void>;
};
