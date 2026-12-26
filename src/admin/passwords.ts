// Web passwords. Only a slow hash is stored: PBKDF2 with SHA-256, as text with its rounds and its salt, so that the
// rounds can grow later.
import { timingSafeEqual } from 'node:crypto';
import {
  type Bytes,
  fromBase64,
  randomBytes,
  toBase64,
  toUtf8,
} from '#altay/crypto/bytes.ts';

export const ROUNDS = 600_000;
const ALGORITHM = 'pbkdf2-sha256';
/** Hashing keeps a processor busy, and anybody can ask for it. */
const MAX_WAITING = 20;

async function derive(
  password: string,
  salt: Bytes,
  rounds: number,
): Promise<Bytes> {
  const key = await crypto.subtle.importKey(
    'raw',
    toUtf8(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const algorithm = {
    name: 'PBKDF2',
    hash: 'SHA-256',
    salt,
    iterations: rounds,
  };
  return new Uint8Array(await crypto.subtle.deriveBits(algorithm, key, 256));
}

type Stored = { rounds: number; salt: Bytes; hash: Bytes };

function parse(stored: string): Stored | null {
  const [algorithm, digits, salt, hash, ...rest] = stored.split('$');
  const rounds = Number(digits);
  const isKnown = algorithm === ALGORITHM && hash !== undefined &&
    rest.length === 0 && Number.isSafeInteger(rounds) && rounds > 0;
  if (!isKnown) return null;
  try {
    return { rounds, salt: fromBase64(salt), hash: fromBase64(hash) };
  } catch {
    return null;
  }
}

/** Too many people wait already. */
export class BusyError extends Error {
  override name = 'BusyError';
  constructor() {
    super('too many passwords to check');
  }
}

/** Hashes one password at a time. */
export class Passwords {
  readonly #rounds: number;
  #last: Promise<unknown> = Promise.resolve();
  #waiting = 0;

  constructor(rounds: number = ROUNDS) {
    this.#rounds = rounds;
  }

  #derive(password: string, salt: Bytes, rounds: number): Promise<Bytes> {
    if (this.isBusy) return Promise.reject(new BusyError());
    this.#waiting++;
    const turn = this.#last.then(() => derive(password, salt, rounds))
      .finally(() => this.#waiting--);
    this.#last = turn.catch(() => {});
    return turn;
  }

  /** The next one would be refused with `BusyError`. */
  get isBusy(): boolean {
    return this.#waiting >= MAX_WAITING;
  }

  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const hash = await this.#derive(password, salt, this.#rounds);
    return [ALGORITHM, this.#rounds, toBase64(salt), toBase64(hash)].join('$');
  }

  /** Takes as long without a stored password, so that nobody learns who has one. */
  async verify(password: string, stored: string | null): Promise<boolean> {
    const known = stored === null ? null : parse(stored);
    const { rounds, salt, hash } = known ??
      { rounds: this.#rounds, salt: randomBytes(16), hash: randomBytes(32) };
    const derived = await this.#derive(password, salt, rounds);
    return known !== null && hash.length === derived.length &&
      timingSafeEqual(derived, hash);
  }
}
