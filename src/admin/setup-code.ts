// The code that proves that the first admin can read the log of Home.
import { timingSafeEqual } from 'node:crypto';
import { sha256, toUtf8 } from '#altay/crypto/bytes.ts';
import { newPhrase, parsePhrase } from '#altay/crypto/password.ts';

/** Four words, like a device password: too many to guess in a few tries. */
export const newSetupCode = newPhrase;

/** Ignores spaces, hyphens and letter case. */
export async function isSetupCode(
  typed: string,
  code: string,
): Promise<boolean> {
  const phrase = parsePhrase(typed);
  if (phrase === null) return false;
  const digest = (text: string) => sha256(toUtf8(text));
  return timingSafeEqual(await digest(phrase), await digest(code));
}
