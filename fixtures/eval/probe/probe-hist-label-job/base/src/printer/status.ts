import type { Port } from "./port";

const STATUS = Uint8Array.of(0x10, 0x04, 0x01);

// Asks the printer for its status. The answer comes with the next read.
export async function askStatus(port: Port): Promise<void> {
  await port.write(STATUS);
}
