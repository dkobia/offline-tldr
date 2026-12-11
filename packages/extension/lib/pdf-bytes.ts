// A PDF's bytes, as both readers fetch them: the content script (a web PDF,
// from the page's own origin) and the background (a local file, which a
// web page's content script is not allowed to fetch).

/** How far into the bytes the `%PDF-` signature may start (some files lead with junk). */
const PDF_SIGNATURE_WINDOW = 1024;

/**
 * A response's body, at most `limit` bytes: a larger one is not read past
 * the limit, whatever its Content-Length says, and one whose
 * Content-Length is already over it is not read at all.
 */
export async function readCapped(response: Response, limit: number): Promise<Uint8Array | "too-large"> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    return "too-large";
  }
  if (!response.body) {
    const whole = new Uint8Array(await response.arrayBuffer());
    return whole.length > limit ? "too-large" : whole;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    length += value.length;
    if (length > limit) {
      await reader.cancel().catch(() => {});
      return "too-large";
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** Whether the bytes start like a PDF. */
export function hasPdfSignature(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, PDF_SIGNATURE_WINDOW));
  return head.includes("%PDF-");
}
