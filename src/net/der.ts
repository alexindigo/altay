// The few parts of DER (ITU-T X.690) that certificates and requests need.

export type Bytes = Uint8Array<ArrayBuffer>;

export const concat = (...parts: Uint8Array[]): Bytes => join(parts);

/** For lists of any length: an engine takes only so many arguments. */
export function join(parts: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function encodeLength(length: number): Bytes {
  if (length < 0x80) return Uint8Array.of(length);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

export function tlv(tag: number, ...content: Uint8Array[]): Bytes {
  const body = concat(...content);
  return concat(Uint8Array.of(tag), encodeLength(body.length), body);
}

export const sequence = (...items: Uint8Array[]) => tlv(0x30, ...items);
export const set = (...items: Uint8Array[]) => tlv(0x31, ...items);
/** The order of a list without an order: that of the bytes. A signature over it depends on that. */
export const setOf = (...items: Uint8Array[]) => set(...inOrder(items));
export const octets = (value: Uint8Array) => tlv(0x04, value);
export const bits = (value: Uint8Array) => tlv(0x03, Uint8Array.of(0), value);
export const utf8 = (value: string) =>
  tlv(0x0c, new TextEncoder().encode(value));
export const TRUE = tlv(0x01, Uint8Array.of(0xff));
export const NULL = tlv(0x05);

export function inOrder(items: readonly Uint8Array[]): Uint8Array[] {
  return [...items].sort((a, b) => {
    const at = a.findIndex((byte, i) => byte !== b[i]);
    // Whichever ends first is the smaller one.
    return at < 0 ? a.length - b.length : a[at] - (b[at] ?? -1);
  });
}

/** A constructed field with a context tag, such as `[0]`. */
export const tagged = (number: number, ...items: Uint8Array[]) =>
  tlv(0xa0 | number, ...items);

/** A whole number that is not negative, given as big-endian bytes. */
export function integer(bytes: Uint8Array): Bytes {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const digits = bytes.subarray(start);
  return digits[0] >= 0x80
    ? tlv(0x02, Uint8Array.of(0), digits)
    : tlv(0x02, digits);
}

export function oid(text: string): Bytes {
  const [first, second, ...rest] = text.split('.').map(Number);
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const group = [arc % 128];
    for (let more = Math.floor(arc / 128); more > 0;) {
      group.unshift(0x80 | (more % 128));
      more = Math.floor(more / 128);
    }
    bytes.push(...group);
  }
  return tlv(0x06, Uint8Array.from(bytes));
}

/** `YYYYMMDDHHMMSSZ`. Certificates need it for years from 2050. */
export const generalizedTime = (text: string) =>
  tlv(0x18, new TextEncoder().encode(text));
/** `YYMMDDHHMMSSZ`. Certificates need it for years up to 2049. */
export const utcTime = (text: string) =>
  tlv(0x17, new TextEncoder().encode(text));

/** A time as certificates and signatures want it: with two digits for the year as long as that is clear. */
export function timeOf(at: number): Bytes {
  const text = new Date(at).toISOString().replace(/[-:T]|\.\d+/g, '');
  return text < '2050' ? utcTime(text.slice(2)) : generalizedTime(text);
}

export type Element = { tag: number; content: Uint8Array; end: number };

/** Reads one element, or returns `null` when it is not complete, short DER. */
export function readElement(bytes: Uint8Array, at = 0): Element | null {
  const tag = bytes[at];
  const first = bytes[at + 1];
  if (tag === undefined || first === undefined) return null;
  let start = at + 2;
  let length = first;
  if (first >= 0x80) {
    const count = first & 0x7f;
    if (count === 0 || count > 4 || start + count > bytes.length) return null;
    length = 0;
    for (const byte of bytes.subarray(start, start + count)) {
      length = length * 256 + byte;
    }
    start += count;
  }
  const end = start + length;
  if (end > bytes.length) return null;
  return { tag, content: bytes.subarray(start, end), end };
}

/** What is inside an element, one after the other, each also as it stands there. `null` when it is no DER. */
export function readElements(
  bytes: Uint8Array,
): (Element & { raw: Uint8Array })[] | null {
  const found = [];
  for (let at = 0; at < bytes.length;) {
    const element = readElement(bytes, at);
    if (element === null) return null;
    found.push({ ...element, raw: bytes.subarray(at, element.end) });
    at = element.end;
  }
  return found;
}
