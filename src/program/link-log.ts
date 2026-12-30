// What the log of either node says about the link: one line when an outage begins, with the reason, and one when it
// ends, with its length. Nothing at the tries between.
import { type Cause, endOf } from '#altay/link/failure.ts';
import type { WakeNews } from '#altay/link/wake-signal.ts';
import type { LinkStatus } from '#altay/link/home.ts';
import type { PresenceChange } from '#altay/net/link-presence.ts';
import type { Details, Log } from './log.ts';

/** On Home. One for each address. A visit where all went well is only told at the level `debug`. */
export class LinkLog {
  readonly #log: Log;
  /** Since when it is down, if that is known and was not said yet to be over. */
  #downSince: number | null;
  #isUp = false;
  /** The reason of this outage is in the log. */
  #isTold = false;
  #lastExchange: number | null = null;

  /** `downSince`: of the connection that this one takes the place of. */
  constructor(log: Log, downSince: number | null = null) {
    this.#log = log;
    this.#downSince = downSince;
  }

  /** `since`: since when it is up or down. */
  note(
    { up, since, cause, lastExchange }: Pick<
      LinkStatus,
      'up' | 'since' | 'cause' | 'lastExchange'
    >,
  ): void {
    if (up && lastExchange !== this.#lastExchange) {
      this.#lastExchange = lastExchange;
      this.#log.debug('link-checked');
    }
    const wasUp = this.#isUp;
    this.#isUp = up;
    if (up) {
      if (wasUp) return;
      const from = this.#downSince;
      this.#log.info(
        'link-up',
        from === null ? {} : { after: lengthOf(since - from) },
      );
      this.#downSince = null;
      this.#isTold = false;
    } else if (cause !== null && !this.#isTold) {
      this.#log.info('link-down', causeDetails(cause));
      this.#downSince ??= since;
      this.#isTold = true;
    } else if (wasUp) this.#log.info('link-down', { end: 'closed by Home' });
  }
}

function causeDetails({ call, waited, end }: Cause): Details {
  return call === null ? { end } : { call, waited: lengthOf(waited), end };
}

/** On Home. Nothing depends on the wake signal, so only that it stays away is worth a word. */
export function logWake(log: Log, news: WakeNews): void {
  switch (news.state) {
    case 'open':
      return log.debug('wake-signal', { state: 'open' });
    case 'closed':
      return log.debug('wake-signal', {
        state: 'closed',
        end: endOf(news.error),
      });
    case 'away':
      return log.info('wake-signal', {
        state: 'away',
        end: 'checks did not get through beside it',
      });
  }
}

/** On the Facade, which can only say what did not come. */
export function logPresence(log: Log, change: PresenceChange): void {
  if (change.isUp) {
    const { away } = change;
    log.info('link-up', away === null ? {} : { after: lengthOf(away) });
  } else {
    log.info('link-down', {
      waited: lengthOf(change.silent),
      end: change.hellos > 0
        ? 'Home said hello, but no other call came'
        : 'no call came from Home',
    });
  }
}

/** For people, in whole seconds. From an hour on without them. */
export function lengthOf(ms: number): string {
  if (ms < 1000) return 'less than 1 s';
  // A timer of 15 s can end after 14.99.
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const parts = [
    [hours, 'h'],
    [Math.floor(seconds / 60) % 60, 'min'],
    [hours > 0 ? 0 : seconds % 60, 's'],
  ] as const;
  return parts.filter(([value]) => value > 0)
    .map(([value, unit]) => `${value} ${unit}`).join(' ');
}
