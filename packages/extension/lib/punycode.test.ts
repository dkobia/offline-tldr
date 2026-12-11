import { domainToASCII, domainToUnicode } from "node:url";
import { describe, expect, it } from "vitest";
import { decodePunycode, hostToUnicode } from "./punycode";

const codePoints = (...points: number[]): string => String.fromCodePoint(...points);

describe("decodePunycode", () => {
  // RFC 3492, section 7.1: sample strings.
  it.each([
    ["(A) Arabic (Egyptian)", "egbpdaj6bu4bxfgehfvwxn", codePoints(0x644, 0x64a, 0x647, 0x645, 0x627, 0x628, 0x62a, 0x643, 0x644, 0x645, 0x648, 0x634, 0x639, 0x631, 0x628, 0x64a, 0x61f)],
    ["(B) Chinese (simplified)", "ihqwcrb4cv8a8dqg056pqjye", codePoints(0x4ed6, 0x4eec, 0x4e3a, 0x4ec0, 0x4e48, 0x4e0d, 0x8bf4, 0x4e2d, 0x6587)],
    ["(C) Chinese (traditional)", "ihqwctvzc91f659drss3x8bo0yb", codePoints(0x4ed6, 0x5011, 0x7232, 0x4ec0, 0x9ebd, 0x4e0d, 0x8aaa, 0x4e2d, 0x6587)],
    ["(L) 3<nen>B<gumi><kinpachi><sensei>", "3B-ww4c5e180e575a65lsy2b", codePoints(0x33, 0x5e74, 0x42, 0x7d44, 0x91d1, 0x516b, 0x5148, 0x751f)],
    ["(R) <sono><supiido><de>", "d9juau41awczczp", codePoints(0x305d, 0x306e, 0x30b9, 0x30d4, 0x30fc, 0x30c9, 0x3067)],
    ["(S) -> $1.00 <-", "-> $1.00 <--", "-> $1.00 <-"],
  ])("decodes %s", (_name, encoded, decoded) => {
    expect(decodePunycode(encoded)).toBe(decoded);
  });

  it("agrees with the URL parser on international hosts", () => {
    for (const host of ["münchen.test", "bücher.example", "例え.テスト", "ñandú.example", "😀.example"]) {
      const ascii = domainToASCII(host);
      expect(ascii.startsWith("xn--") || ascii.includes(".xn--"), host).toBe(true);
      expect(hostToUnicode(ascii), host).toBe(domainToUnicode(ascii));
    }
    // The decoder itself agrees on every script, including the ones shown as ASCII below.
    for (const host of ["παράδειγμα.δοκιμή", "пример.испытание"]) {
      const labels = domainToASCII(host).split(".");
      expect(labels.map((label) => decodePunycode(label.slice(4))).join("."), host).toBe(domainToUnicode(labels.join(".")));
    }
  });

  it("keeps the ASCII form of a label holding an invisible character", () => {
    // A zero-width joiner inside "example" shows exactly as "example".
    expect(decodePunycode("example-k06c")).toBe("exam\u200dple");
    expect(hostToUnicode("xn--example-k06c.test")).toBe("xn--example-k06c.test");
    // "café" with an invisible character before the "x", encoded as is (the URL parser would map it out).
    const encoded: Record<string, string> = {
      "\u200b": "cafx-dpa4398b",
      "\u200c": "cafx-dpa0498b",
      "\u00ad": "cafx-sga37a",
      "\u2060": "cafx-dpa4449b",
      "\ufeff": "cafx-dpa09310b",
      "\ufe0f": "cafx-dpa05999a",
    };
    for (const [invisible, label] of Object.entries(encoded)) {
      expect(decodePunycode(label), JSON.stringify(invisible)).toBe(`caf\u00e9${invisible}x`);
      expect(hostToUnicode(`xn--${label}.test`), JSON.stringify(invisible)).toBe(`xn--${label}.test`);
    }
  });

  it("keeps the ASCII form of a label in a script drawn to look like Latin", () => {
    // Cyrillic "аррӏе.com" reads as apple.com; address bars keep it as xn--.
    expect(decodePunycode("80ak6aa92e")).toBe("аррӏе");
    expect(hostToUnicode("xn--80ak6aa92e.com")).toBe("xn--80ak6aa92e.com");
    expect(hostToUnicode(domainToASCII("пример.испытание"))).toBe(domainToASCII("пример.испытание"));
    expect(hostToUnicode(domainToASCII("παράδειγμα.example"))).toBe(domainToASCII("παράδειγμα.example"));
    // A Latin name beside it is still shown as written.
    expect(hostToUnicode(`${domainToASCII("münchen.test")}`)).toBe("münchen.test");
  });

  it("decodes a huge label without overflowing the call stack", () => {
    // Valid Punycode for 200,000 "a"s and an "é": spread into one call, it overflows V8's stack.
    const huge = `${"a".repeat(200_000)}-kh024o`;
    expect(decodePunycode(huge)).toBe(`${"a".repeat(200_000)}é`);
  });

  it("shows a label longer than DNS allows in its ASCII form", () => {
    // Valid Punycode for 60 "b"s and an "é": 68 characters with its prefix, over the 63 a label may have.
    const long = `xn--${"b".repeat(60)}-zjf`;
    expect(decodePunycode(long.slice(4))).toBe(`${"b".repeat(60)}é`);
    expect(hostToUnicode(`${long}.example`)).toBe(`${long}.example`);
  });

  it("refuses what is not Punycode", () => {
    for (const input of ["99999999999999", "é-abc", "zzzzzzzzzzzzzz9"]) {
      expect(decodePunycode(input), input).toBeNull();
    }
  });
});

describe("hostToUnicode", () => {
  it("decodes xn-- labels only, and leaves a label that does not decode as it is", () => {
    expect(hostToUnicode("xn--mnchen-3ya.test")).toBe("münchen.test");
    expect(hostToUnicode("mail.xn--bcher-kva.example")).toBe("mail.bücher.example");
    expect(hostToUnicode("example.com")).toBe("example.com");
    expect(hostToUnicode("192.168.1.20")).toBe("192.168.1.20");
    expect(hostToUnicode("xn--.example")).toBe("xn--.example");
    expect(hostToUnicode("xn--zzzzzzzzzzzzzz9.example")).toBe("xn--zzzzzzzzzzzzzz9.example");
  });

  it("keeps the ASCII form of a label that would show a control or bidi character", () => {
    // "a" is valid Punycode for U+0080, a control character.
    expect(decodePunycode("a")).toBe("\u0080");
    expect(hostToUnicode("xn--a.example")).toBe("xn--a.example");
    // A right-to-left override would make the host read as another.
    expect(decodePunycode("abcd-wd7a")).toBe("ab\u202ecd");
    expect(hostToUnicode("xn--abcd-wd7a.example")).toBe("xn--abcd-wd7a.example");
    expect(decodePunycode("9ca421n")).toBe("é\u202e");
    expect(hostToUnicode("xn--9ca421n.example")).toBe("xn--9ca421n.example");
  });
});
