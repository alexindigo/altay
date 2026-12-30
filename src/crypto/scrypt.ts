// Derivations that are slow and need memory, because four words can be guessed. See the Home-Facade API, 5.1 and 6.
import { scrypt } from 'node:crypto';
import { type Bytes, joinBytes, toUtf8 } from './bytes.ts';

/** `N`, `r` and `p` of RFC 7914. */
export type Cost = { N: number; r: number; p: number };

/** One of the settings that OWASP recommends. It takes 64 MiB. Changing it makes every device password worthless. */
export const PHRASE_COST: Cost = { N: 2 ** 16, r: 8, p: 2 };

/** For what is only in memory. Every request pays it, so it is a hundred times cheaper. */
export const MEMORY_COST: Cost = { N: 2 ** 11, r: 8, p: 1 };

export const SALT_BYTES = 32;

export type Login = {
  /** As `parsePhrase` gives it. */
  phrase: string;
  username: string;
};

/** Does not hold up the thread that answers requests. `salt` has a fixed length, so the username behind it is clear. */
export function stretch(
  { phrase, username }: Login,
  salt: Bytes,
  { N, r, p }: Cost,
  length: number,
): Promise<Bytes> {
  const input = toUtf8(phrase.replaceAll('-', ''));
  const full = joinBytes(salt, toUtf8(username));
  const options = { N, r, p, maxmem: 256 * N * r };
  return new Promise((resolve, reject) =>
    scrypt(input, full, length, options, (error, key) => {
      if (error) reject(error);
      else resolve(new Uint8Array(key));
    })
  );
}
