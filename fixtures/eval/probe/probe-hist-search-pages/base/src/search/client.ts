// The client of the search service.
export type SearchClient = {
  // Rejects when the service does not answer with a 2xx status.
  query(text: string, offset: number, limit: number): Promise<{ ids: string[]; total: number }>;
};
