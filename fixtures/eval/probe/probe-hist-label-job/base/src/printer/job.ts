import type { Port } from "./port";

// Sends the chunks of one label in order. Returns the number of bytes sent.
export async function sendJob(port: Port, chunks: Uint8Array[]): Promise<number> {
  let sent = 0;
  for (const chunk of chunks) {
    await port.write(chunk);
    sent += chunk.length;
  }
  return sent;
}
