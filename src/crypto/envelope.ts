// Padding and AES-256-GCM. See the Home-Facade API, section 5.2.
import {
  type Bytes,
  fromBase64,
  joinBytes,
  randomBytes,
  toBase64,
} from './bytes.ts';
import { TooLargeError } from './errors.ts';

const VERSION = 0x01;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BLOCK = 512;

export type Parts = { header: Bytes; body: Bytes };
export type Limits = { header: number; body: number };

/** Header and body with their lengths, then zero bytes to a multiple of 512. */
export function pad(parts: Parts, limits: Limits): Bytes {
  const { header, body } = parts;
  if (header.length > limits.header || body.length > limits.body) {
    throw new TooLargeError();
  }
  const plaintext = new Uint8Array(paddedLength(header.length, body.length));
  const view = new DataView(plaintext.buffer);
  view.setUint32(0, header.length);
  plaintext.set(header, 4);
  view.setUint32(4 + header.length, body.length);
  plaintext.set(body, 8 + header.length);
  return plaintext;
}

/** The reverse of `pad`. Accepts nothing that `pad` cannot have made. */
export function unpad(plaintext: Bytes, limits: Limits): Parts {
  const view = new DataView(
    plaintext.buffer,
    plaintext.byteOffset,
    plaintext.byteLength,
  );
  const headerLength = view.getUint32(0);
  if (headerLength > limits.header) throw new TypeError('wrong padding');
  const bodyLength = view.getUint32(4 + headerLength);
  if (
    bodyLength > limits.body ||
    plaintext.length !== paddedLength(headerLength, bodyLength)
  ) throw new TypeError('wrong padding');
  const bodyStart = 8 + headerLength;
  const bodyEnd = bodyStart + bodyLength;
  if (plaintext.subarray(bodyEnd).some((byte) => byte !== 0)) {
    throw new TypeError('wrong padding');
  }
  return {
    header: plaintext.slice(4, 4 + headerLength),
    body: plaintext.slice(bodyStart, bodyEnd),
  };
}

/** Base64 of the version, a new random nonce, the ciphertext and the tag. */
export function seal(
  key: CryptoKey,
  associated: Bytes,
  plaintext: Bytes,
): Promise<string> {
  return sealWithNonce(key, randomBytes(NONCE_BYTES), associated, plaintext);
}

/**
 * Only for `seal` and the fixed test vectors. Two texts sealed with the same key and nonce
 * reveal each other.
 */
export async function sealWithNonce(
  key: CryptoKey,
  nonce: Bytes,
  associated: Bytes,
  plaintext: Bytes,
): Promise<string> {
  if (nonce.length !== NONCE_BYTES) throw new TypeError('wrong nonce length');
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(gcm(nonce, associated), key, plaintext),
  );
  return toBase64(joinBytes(Uint8Array.of(VERSION), nonce, encrypted));
}

/** The padded plaintext. Call it inside `opening`. */
export async function unseal(
  key: CryptoKey,
  associated: Bytes,
  sealed: string,
  limits: Limits,
): Promise<Bytes> {
  if (sealed.length > sealedLength(limits)) throw new TypeError('too long');
  const bytes = fromBase64(sealed);
  if (bytes[0] !== VERSION) throw new TypeError('unknown version');
  const nonce = bytes.slice(1, 1 + NONCE_BYTES);
  const encrypted = bytes.subarray(1 + NONCE_BYTES);
  return new Uint8Array(
    await crypto.subtle.decrypt(gcm(nonce, associated), key, encrypted),
  );
}

/** The length of the longest base64 text that `limits` allow. */
export function sealedLength(limits: Limits): number {
  const bytes = 1 + NONCE_BYTES + paddedLength(limits.header, limits.body) +
    TAG_BYTES;
  return Math.ceil(bytes / 3) * 4;
}

function paddedLength(header: number, body: number): number {
  return Math.ceil((8 + header + body) / BLOCK) * BLOCK;
}

function gcm(nonce: Bytes, associated: Bytes): AesGcmParams {
  return {
    name: 'AES-GCM',
    iv: nonce,
    additionalData: associated,
    tagLength: TAG_BYTES * 8,
  };
}
