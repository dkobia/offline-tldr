import { describe, expect, it } from "vitest";
import { fromBase64, toBase64 } from "./base64";

describe("base64", () => {
  it("round-trips bytes across chunk boundaries", () => {
    for (const length of [0, 1, 2, 3, 49_151, 49_152, 49_153, 200_001]) {
      const bytes = new Uint8Array(length).map((_, at) => (at * 31 + 7) % 256);
      const encoded = toBase64(bytes);
      expect(encoded.length).toBe(Math.ceil(length / 3) * 4);
      expect(fromBase64(encoded)).toEqual(bytes);
    }
  });

  it("encodes as standard base64", () => {
    expect(toBase64(new TextEncoder().encode("%PDF-1.4\n"))).toBe("JVBERi0xLjQK");
  });
});
