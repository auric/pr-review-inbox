const enc = new TextEncoder();
const HEADER = Uint8Array.of(0x1b, 0x40);
const CUT = Uint8Array.of(0x1d, 0x56, 0x00);

// The chunks of one label: the header, the text, and the cut command.
export function encodeLabel(lines: string[]): Uint8Array[] {
  return [HEADER, enc.encode(lines.join("\n")), CUT];
}
