// Results of the slow derivation, in memory only. Each is sealed with a key that only the password gives, so that they
// open nothing without it. See the Home-Facade API, section 6, "The memory".
import { type Bytes, randomBytes } from '#altay/crypto/bytes.ts';

export const MAX_RIGHT = 1000;
export const MAX_WRONG = 5000;
export const UNUSED_MS = 24 * 60 * 60_000;

type Entry = { nonce: Bytes; sealed: Bytes; used: number };

/** Where a result is, and what opens it. Both come from the password. */
export type Slot = { name: string; key: CryptoKey };

export class Remembered {
  readonly #clock: () => number;
  /** The longest unused is first in both. Wrong ones must not push out right ones. */
  readonly #right = new Map<string, Entry>();
  readonly #wrong = new Map<string, Entry>();
  /** What the clock said last. */
  #last = -Infinity;

  constructor(clock: () => number) {
    this.#clock = clock;
  }

  get size(): { right: number; wrong: number } {
    return { right: this.#right.size, wrong: this.#wrong.size };
  }

  /** `null` at once when there is none. */
  find({ name, key }: Slot): Promise<Bytes> | null {
    this.#dropUnused();
    const entry = this.#right.get(name) ?? this.#wrong.get(name);
    return entry === undefined ? null : unseal(key, entry);
  }

  /** Counts as wrong until `settle`. */
  async keep({ name, key }: Slot, result: Bytes): Promise<void> {
    const nonce = randomBytes(12);
    const algorithm = { name: 'AES-GCM', iv: nonce };
    const sealed = await crypto.subtle.encrypt(algorithm, key, result);
    this.#put(this.#wrong, MAX_WRONG, name, {
      nonce,
      sealed: new Uint8Array(sealed),
      used: this.#now(),
    });
  }

  /** The password was right or wrong this time. The next time can be different. */
  settle({ name }: Slot, isRight: boolean): void {
    const entry = this.#right.get(name) ?? this.#wrong.get(name);
    if (entry === undefined) return;
    this.#right.delete(name);
    this.#wrong.delete(name);
    entry.used = this.#now();
    if (isRight) this.#put(this.#right, MAX_RIGHT, name, entry);
    else this.#put(this.#wrong, MAX_WRONG, name, entry);
  }

  #put(
    all: Map<string, Entry>,
    most: number,
    name: string,
    entry: Entry,
  ): void {
    all.set(name, entry);
    if (all.size > most) all.delete(all.keys().next().value!);
  }

  /** A clock that was set back must not keep anything for longer, and the first in both must stay the oldest. */
  #now(): number {
    const now = this.#clock();
    if (now < this.#last) {
      for (const all of [this.#right, this.#wrong]) {
        for (const entry of all.values()) {
          entry.used = Math.min(entry.used, now);
        }
      }
    }
    return this.#last = now;
  }

  #dropUnused(): void {
    const now = this.#now();
    for (const all of [this.#right, this.#wrong]) {
      for (const [name, entry] of all) {
        if (now - entry.used < UNUSED_MS) break;
        all.delete(name);
      }
    }
  }
}

async function unseal(
  key: CryptoKey,
  { nonce: iv, sealed }: Entry,
): Promise<Bytes> {
  const algorithm = { name: 'AES-GCM', iv };
  return new Uint8Array(await crypto.subtle.decrypt(algorithm, key, sealed));
}
