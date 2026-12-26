import { encodeBase32 } from '@std/encoding/base32';

/** Random bytes as lowercase base32 without padding. See section 4. */
export function randomBase32(bytes: number): string {
  return encodeBase32(crypto.getRandomValues(new Uint8Array(bytes)))
    .replaceAll('=', '').toLowerCase();
}
