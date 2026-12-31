// What is replaced around the real code. `idle` runs everything until only the simulated network and clock can
// go on: the only real waiting in the store and the link is for WebCrypto, for the turns of device passwords, and of reads
// that let others go between two events. So counting these is enough. Import this file before anything opens a store.
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers';
import { type Place, Turns } from '#altay/login/turns.ts';
import { Store } from '#altay/store/store.ts';

let pending = 0;

const methods = [
  'digest',
  'importKey',
  'deriveBits',
  'encrypt',
  'decrypt',
  'sign',
] as const;
// deno-lint-ignore no-explicit-any
const subtle = SubtleCrypto.prototype as any;
for (const name of methods) {
  const original = subtle[name];
  subtle[name] = function (...args: unknown[]) {
    pending++;
    return original.apply(this, args).finally(() => {
      pending--;
    });
  };
}

const take = Turns.prototype.take;
Turns.prototype.take = function <T>(place: Place, work: () => Promise<T>) {
  pending++;
  return take.call(this, place, work).finally(() => {
    pending--;
  }) as Promise<T>;
};

const read = Store.prototype.read;
Store.prototype.read = function (work) {
  pending++;
  return read.call(this, work).finally(() => {
    pending--;
  }) as ReturnType<typeof work>;
};

const getRandomValues = crypto.getRandomValues.bind(crypto);
let bytes: (() => number) | null = null;

/** From now on every ID and key follows from the seed, so that a failing run can be repeated. */
export function seedRandom(next: () => number): void {
  bytes = next;
}

crypto.getRandomValues = (array) => {
  if (bytes === null || !(array instanceof Uint8Array)) {
    return getRandomValues(array);
  }
  for (let i = 0; i < array.length; i++) array[i] = bytes() >>> 24;
  return array;
};

// Nothing waits for the disk: only a power cut could tell, and a synced write takes long.
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql: string) {
  const fast = sql === 'PRAGMA synchronous = FULL';
  return prepare.call(this, fast ? 'PRAGMA synchronous = OFF' : sql);
};

/** One turn of the event loop. Every microtask before it has run. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The end of such a call and a turn can come together, so one quiet turn is not enough. */
export async function idle(): Promise<void> {
  for (let quiet = 0; quiet < 2;) {
    await turn();
    quiet = pending === 0 ? quiet + 1 : 0;
  }
}
