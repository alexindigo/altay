// Home's end of the wake signal: when it is open, and when it stays away. It brings the next visit forward and nothing
// else. Without it Home comes from time to time. See the Home-Facade API, amendment 35.
import type { WakeEvents } from '#altay/net/link-client.ts';
import { LinkError } from '#altay/net/link-error.ts';
import { type Report, watching } from '#altay/store/report.ts';
import { Bell, DISTANCE_MS, ringOrTime, type Timing } from './timing.ts';

/** `LinkClient` of `src/net/`. */
export interface WakeTransport {
  /** One connection of its own. Rejects when it is over, whatever ended it. */
  wake(on: WakeEvents, signal: AbortSignal): Promise<never>;
}

export type WakeNews =
  | { state: 'open' }
  | { state: 'closed'; error: unknown }
  /** Checks were lost beside it more than once. It stays away for a long time now. Told once. */
  | { state: 'away' };

export type WakeSignalOptions = {
  transport: WakeTransport;
  timing: Timing;
  on: WakeEvents;
  onNews?: (news: WakeNews) => void;
  /** Told when `onNews` fails. The signal does not depend on who watches it. */
  report?: Report;
};

const FIRST_PAUSE_MS = 1000;
export const LONGEST_PAUSE_MS = 60_000;
/** After the first visit that was lost beside it, and after each one that follows without a good one between. */
export const AWAY_MS = [LONGEST_PAUSE_MS, 60 * 60_000] as const;

export class WakeSignal {
  readonly #transport: WakeTransport;
  readonly #timing: Timing;
  readonly #on: WakeEvents;
  readonly #onNews: (news: WakeNews) => void;
  readonly #bell = new Bell();
  readonly #stop = new AbortController();
  /** A visit was good, and none goes on. */
  #mayOpen = false;
  /** By the steady clock. */
  #notBefore = -Infinity;
  /** The present connection, also while it is being made. */
  #line: { stop: AbortController; over: Promise<void> } | null = null;
  #openedAt: number | null = null;
  /** When the present visit began. */
  #wasOpen = false;
  /** Lines that did not last. */
  #failures = 0;
  /** How often a visit was lost beside it, since one was good beside it. */
  #losses = 0;
  readonly #running: Promise<void>;

  constructor(
    { transport, timing, on, onNews, report }: WakeSignalOptions,
  ) {
    this.#transport = transport;
    this.#timing = timing;
    this.#on = on;
    this.#onNews = watching(onNews, report);
    this.#running = this.#run();
  }

  /** Is there a connection now? */
  get isBeside(): boolean {
    return this.#line !== null;
  }

  /** A visit begins. What is open stays, but nothing new begins beside it. */
  hold(): void {
    this.#mayOpen = false;
    this.#wasOpen = this.#openedAt !== null;
  }

  /** A visit was good. */
  allow(): void {
    this.#mayOpen = true;
    this.#wait(DISTANCE_MS);
    this.#bell.ring();
  }

  /** A visit was good. If it was open since before that one, the line carries both. */
  noteGood(): void {
    if (this.#wasOpen && this.#openedAt !== null) this.#losses = 0;
  }

  /** Ends the present one. Resolves when nothing of it is left. */
  async giveWay(): Promise<void> {
    this.#line?.stop.abort();
    await this.#line?.over;
  }

  /** A visit was lost beside it, and the next one without it was good. */
  stayAway(): void {
    this.#wait(AWAY_MS[Math.min(this.#losses, AWAY_MS.length - 1)]);
    if (++this.#losses === AWAY_MS.length) this.#onNews({ state: 'away' });
  }

  async close(): Promise<void> {
    this.#stop.abort();
    await this.#running;
  }

  /** Not before `ms` from now. */
  #wait(ms: number): void {
    this.#notBefore = Math.max(this.#notBefore, this.#timing.steady() + ms);
  }

  async #untilMay(): Promise<void> {
    const { signal } = this.#stop;
    while (!signal.aborted) {
      const left = this.#notBefore - this.#timing.steady();
      if (this.#mayOpen && left <= 0) return;
      await (this.#mayOpen
        ? ringOrTime(this.#bell, left, this.#timing, signal)
        : this.#bell.next(signal));
    }
  }

  async #run(): Promise<void> {
    while (true) {
      await this.#untilMay();
      if (this.#stop.signal.aborted) return;
      const stop = new AbortController();
      const over = this.#connect(stop.signal);
      this.#line = { stop, over };
      await over;
    }
  }

  /** One connection, from its beginning to its end. */
  async #connect(signal: AbortSignal): Promise<void> {
    const on: WakeEvents = {
      ...this.#on,
      opened: () => {
        this.#openedAt = this.#timing.steady();
        this.#onNews({ state: 'open' });
        this.#on.opened();
      },
    };
    let error: unknown;
    try {
      await this.#transport.wake(
        on,
        AbortSignal.any([signal, this.#stop.signal]),
      );
    } catch (reason) {
      error = reason;
    }
    const from = this.#openedAt;
    this.#line = this.#openedAt = null;
    if (from !== null) this.#onNews({ state: 'closed', error });
    const hasLasted = from !== null &&
      this.#timing.steady() - from >= LONGEST_PAUSE_MS;
    this.#failures = hasLasted ? 0 : this.#failures + 1;
    // Whoever refuses it will do that again.
    this.#wait(
      error instanceof LinkError ? AWAY_MS[1] : pauseAfter(this.#failures),
    );
  }
}

/** `failures`: lines one after the other that did not last a minute. */
export function pauseAfter(failures: number): number {
  const doubled = FIRST_PAUSE_MS * 2 ** Math.min(Math.max(failures - 1, 0), 10);
  return Math.min(doubled, LONGEST_PAUSE_MS);
}
