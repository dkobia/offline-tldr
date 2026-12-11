// Punycode (RFC 3492) decoding, to show an internationalized host as the
// reader writes it. Hosts are stored and matched in their ASCII form (what
// the URL parser gives, `xn--mnchen-3ya.test`); only what the panel shows is
// decoded. Browsers offer no toUnicode, and the decoder is small, so it lives
// here rather than as a dependency.

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;
const MAX_INT = 0x7fffffff;

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

function digitOf(code: number): number {
  if (code >= 0x30 && code <= 0x39) {
    return code - 22;
  }
  if (code >= 0x41 && code <= 0x5a) {
    return code - 0x41;
  }
  if (code >= 0x61 && code <= 0x7a) {
    return code - 0x61;
  }
  return BASE;
}

/**
 * Decodes a Punycode string (without its `xn--` prefix) to Unicode, or
 * returns null when it is not valid Punycode.
 */
export function decodePunycode(input: string): string | null {
  const output: number[] = [];
  const delimiter = input.lastIndexOf("-");
  for (let j = 0; j < Math.max(delimiter, 0); j++) {
    const code = input.charCodeAt(j);
    if (code >= 0x80) {
      return null;
    }
    output.push(code);
  }
  let n = INITIAL_N;
  let bias = INITIAL_BIAS;
  let i = 0;
  for (let index = delimiter > 0 ? delimiter + 1 : 0; index < input.length; ) {
    const oldI = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (index >= input.length) {
        return null;
      }
      const digit = digitOf(input.charCodeAt(index++));
      if (digit >= BASE || digit > Math.floor((MAX_INT - i) / w)) {
        return null;
      }
      i += digit * w;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (digit < t) {
        break;
      }
      if (w > Math.floor(MAX_INT / (BASE - t))) {
        return null;
      }
      w *= BASE - t;
    }
    const length = output.length + 1;
    bias = adapt(i - oldI, length, oldI === 0);
    if (Math.floor(i / length) > MAX_INT - n) {
      return null;
    }
    n += Math.floor(i / length);
    i %= length;
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) {
      return null;
    }
    output.splice(i++, 0, n);
  }
  // One call per code point: spreading a huge label into one call overflows the stack.
  return output.map((codePoint) => String.fromCodePoint(codePoint)).join("");
}

/**
 * Characters that could make a shown host read as another: controls, the
 * bidi controls, and every invisible one (zero-width joiners, soft hyphens,
 * word joiners, variation selectors: Unicode's default-ignorable set), which
 * would show "exa\u200dmple" exactly as "example".
 */
const UNSHOWABLE = /[\p{Cc}\p{Default_Ignorable_Code_Point}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/** The DNS limit for one label; anything longer is not a real name. */
const MAX_LABEL = 63;

/**
 * Scripts with letters drawn to look like Latin ones (a Cyrillic "аррӏе"
 * reads as "apple"): a label using any of them stays in its ASCII form, as
 * browsers' address bars keep such names, since this text names a rule the
 * reader is trusting.
 */
const LATIN_LOOKALIKE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u;

/**
 * A host as a reader would write it: each `xn--` label decoded, any other
 * label left as it is. A label that is longer than DNS allows, does not
 * decode, decodes to plain ASCII (never a real international name), holds
 * control, bidi, or invisible characters, or uses a script that imitates Latin stays in
 * its ASCII form.
 */
export function hostToUnicode(host: string): string {
  return host
    .split(".")
    .map((label) => {
      if (!label.toLowerCase().startsWith("xn--") || label.length > MAX_LABEL) {
        return label;
      }
      const decoded = decodePunycode(label.slice(4));
      return decoded === null || !/[^\x00-\x7f]/.test(decoded) || UNSHOWABLE.test(decoded) || LATIN_LOOKALIKE.test(decoded) ? label : decoded;
    })
    .join(".");
}
