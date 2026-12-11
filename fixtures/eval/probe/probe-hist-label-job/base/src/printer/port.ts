// The serial port of a label printer.
export type Port = {
  // Sends the bytes to the printer. Resolves when the printer took them.
  send(data: Uint8Array): Promise<void>;
  // The old name of send.
  write(data: Uint8Array): Promise<void>;
};
