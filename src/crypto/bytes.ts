// Text and bytes. See the Home-Facade API, section 4. Errors never repeat the input: it can be a secret.
import {
  decodeBase32,
  decodeBase64,
  encodeBase32,
  encodeBase64,
} from '@std/encoding';

export type Bytes = Uint8Array<ArrayBuffer>;

/** Refuses lone surrogates, which UTF-8 cannot hold and an encoder would replace silently. */
export function toUtf8(text: string): Bytes {
  if (!text.isWellFormed()) throw new TypeError('text is not well-formed');
  return new TextEncoder().encode(text);
}

/** Exact: refuses invalid UTF-8 and keeps a byte order mark. */
export function fromUtf8(bytes: Bytes): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(bytes);
}

export function toBase64(bytes: Bytes): string {
  return encodeBase64(bytes);
}

/** Accepts only the one standard spelling of the bytes, with padding. */
export function fromBase64(text: string): Bytes {
  let bytes: Bytes | null = null;
  try {
    bytes = decodeBase64(text);
  } catch {
    // Refused below, without the message of the decoder.
  }
  if (bytes === null || encodeBase64(bytes) !== text) {
    throw new TypeError('not standard base64');
  }
  return bytes;
}

/** Lowercase, without padding. */
export function toBase32(bytes: Bytes): string {
  return encodeBase32(bytes).replace(/=+$/, '').toLowerCase();
}

/** Accepts only the one lowercase spelling of the bytes, without padding. */
export function fromBase32(text: string): Bytes {
  let bytes: Bytes | null = null;
  try {
    const padding = '='.repeat((8 - text.length % 8) % 8);
    bytes = decodeBase32(text.toUpperCase() + padding);
  } catch {
    // Refused below, without the message of the decoder.
  }
  if (bytes === null || toBase32(bytes) !== text) {
    throw new TypeError('not lowercase base32');
  }
  return bytes;
}

export function joinBytes(...parts: Bytes[]): Bytes {
  const joined = new Uint8Array(
    parts.reduce((length, part) => length + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}

export async function sha256(bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}
