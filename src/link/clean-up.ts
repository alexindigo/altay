// Runs the clean-up of section 7.4 from time to time, on both nodes, also on a Home without a Facade, and at once when
// the admin changes what is deleted.
import { clean } from '#altay/store/clean.ts';
import type { Store } from '#altay/store/store.ts';
import { Bell, realTiming, ringOrTime, type Timing } from './timing.ts';

const FIRST_MS = 10 * 60_000;
const EVERY_MS = 6 * 60 * 60_000;

export type CleanUpOptions = {
  timing?: Timing;
  /** The next one is tried as usual. */
  report?: (error: unknown) => void;
};

export type CleanUp = {
  /** Does not wait for the usual time. */
  now(): void;
  close(): Promise<void>;
};

export function startCleanUp(
  store: Store,
  { timing = realTiming, report = () => {} }: CleanUpOptions = {},
): CleanUp {
  const stop = new AbortController();
  const bell = new Bell();
  /** Also asked for while a clean-up runs, which may have read the settings already. */
  let asked = false;
  const pause = async (ms: number) => {
    if (!asked) await ringOrTime(bell, ms, timing, stop.signal);
    asked = false;
  };
  const run = async () => {
    await pause(FIRST_MS);
    while (!stop.signal.aborted) {
      try {
        await clean(store);
      } catch (error) {
        report(error);
      }
      await pause(EVERY_MS);
    }
  };
  const running = run();
  return {
    now: () => {
      asked = true;
      bell.ring();
    },
    close: async () => {
      stop.abort();
      await running;
    },
  };
}
