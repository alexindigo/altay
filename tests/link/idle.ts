// Runs everything until only the simulated network and clock can go on. The only real waiting in the store and
// the link is for WebCrypto, so counting its calls is enough. Import this file before anything opens a store.
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers';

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

// Nothing waits for the disk: only a power cut could tell, and a synced write takes long.
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql: string) {
  const fast = sql === 'PRAGMA synchronous = FULL';
  return prepare.call(this, fast ? 'PRAGMA synchronous = OFF' : sql);
};

/** One turn of the event loop. Every microtask before it has run. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The end of a WebCrypto call and a turn can come together, so one quiet turn is not enough. */
export async function idle(): Promise<void> {
  for (let quiet = 0; quiet < 2;) {
    await turn();
    quiet = pending === 0 ? quiet + 1 : 0;
  }
}
