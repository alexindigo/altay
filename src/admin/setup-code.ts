// The code that proves that the first admin can read the log of Home.
import { timingSafeEqual } from 'node:crypto';
import { randomBytes, sha256, toBase32, toUtf8 } from '#altay/crypto/bytes.ts';

/** 16 characters, such as `k3v9-q2mt-7hxa-b4cd`: too many to guess, and few enough to type. */
export function newSetupCode(): string {
  return toBase32(randomBytes(10)).match(/.{4}/g)!.join('-');
}

/** Ignores spaces, hyphens and letter case. */
export async function isSetupCode(
  typed: string,
  code: string,
): Promise<boolean> {
  if (!typed.isWellFormed()) return false;
  const digest = (text: string) =>
    sha256(toUtf8(text.replace(/[\s-]/g, '').toLowerCase()));
  return timingSafeEqual(await digest(typed), await digest(code));
}
