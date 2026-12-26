// Device passwords: 20 random bytes as text for people. See the Home-Facade API, section 6.
import { type Bytes, fromBase32, randomBytes, toBase32 } from './bytes.ts';

export const PASSWORD_BYTES = 20;

export function newPassword(): Bytes {
  return randomBytes(PASSWORD_BYTES);
}

/** 32 base32 characters in groups of four, separated by hyphens. */
export function formatPassword(password: Bytes): string {
  if (password.length !== PASSWORD_BYTES) {
    throw new TypeError('not a device password');
  }
  return toBase32(password).match(/.{4}/g)!.join('-');
}

/** Ignores spaces, hyphens and letter case. `null` when it cannot be a device password. */
export function parsePassword(typed: string): Bytes | null {
  const text = typed.replace(/[ -]/g, '');
  return /^[A-Za-z2-7]{32}$/.test(text) ? fromBase32(text.toLowerCase()) : null;
}
