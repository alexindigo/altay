// Runs the clean-up of section 7.4 from time to time, on both nodes, also on a Home without a Facade, and at once when
// the admin changes what is deleted.
import { clean } from '#altay/store/clean.ts';
import type { Store } from '#altay/store/store.ts';
import { Alarm, realTiming, type Timing } from './timing.ts';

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
  // Also rung while a clean-up runs, which may have read the settings already.
  const alarm = new Alarm();
  const run = async () => {
    await alarm.wait(FIRST_MS, timing, stop.signal);
    while (!stop.signal.aborted) {
      try {
        await clean(store);
      } catch (error) {
        report(error);
      }
      await alarm.wait(EVERY_MS, timing, stop.signal);
    }
  };
  const running = run();
  return {
    now: () => alarm.ring(),
    close: async () => {
      stop.abort();
      await running;
    },
  };
}
