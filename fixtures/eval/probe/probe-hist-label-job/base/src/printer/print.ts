import { encodeLabel } from "./encode";
import { sendJob } from "./job";
import type { Port } from "./port";

// Prints one label. Returns the number of bytes sent.
export async function printLabel(port: Port, lines: string[]): Promise<number> {
  const chunks = encodeLabel(lines);
  if (chunks.length === 0) return 0;
  return sendJob(port, chunks);
}
