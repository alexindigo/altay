// Runs the clean-up of section 7.4 from time to time, on both nodes, also on a Home without a Facade.
import { clean } from '#altay/store/clean.ts';
import type { Store } from '#altay/store/store.ts';
import { realTiming, type Timing } from './timing.ts';

const FIRST_MS = 10 * 60_000;
const EVERY_MS = 6 * 60 * 60_000;

export type CleanUpOptions = {
  timing?: Timing;
  /** The next one is tried as usual. */
  report?: (error: unknown) => void;
};

export function startCleanUp(
  store: Store,
  { timing = realTiming, report = () => {} }: CleanUpOptions = {},
): { close(): Promise<void> } {
  const stop = new AbortController();
  const run = async () => {
    await timing.wait(FIRST_MS, stop.signal);
    while (!stop.signal.aborted) {
      try {
        await clean(store);
      } catch (error) {
        report(error);
      }
      await timing.wait(EVERY_MS, stop.signal);
    }
  };
  const running = run();
  return {
    close: async () => {
      stop.abort();
      await running;
    },
  };
}
