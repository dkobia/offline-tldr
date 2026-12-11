// Bytes as base64 and back. Extension messaging carries JSON only, so a PDF's
// bytes travel from the content script to the PDF reader this way.

/** Bytes per btoa call: a multiple of 3, so the pieces join into one valid string. */
const CHUNK = 3 * 16_384;

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let start = 0; start < bytes.length; start += CHUNK) {
    out += btoa(String.fromCharCode(...bytes.subarray(start, start + CHUNK)));
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) {
    bytes[at] = binary.charCodeAt(at);
  }
  return bytes;
}
