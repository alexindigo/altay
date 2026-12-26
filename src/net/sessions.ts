// One session at a time. A call that belongs to an ended one must change nothing. See section 8.4.
import type { Id } from '#altay/contract/ids.ts';
import { randomBytes, toBase32 } from '#altay/crypto/bytes.ts';

export type LinkSession = {
  readonly id: Id;
  readonly pin: string;
  /** Aborted when the session ends. */
  readonly signal: AbortSignal;
};

export class Sessions {
  #present: LinkSession | null = null;
  #stop = new AbortController();

  /** Ends the session before. */
  begin(pin: string): LinkSession {
    this.end();
    this.#stop = new AbortController();
    this.#present = {
      id: toBase32(randomBytes(16)),
      pin,
      signal: this.#stop.signal,
    };
    return this.#present;
  }

  /** The present session, if `id` names it and it belongs to this peer. */
  find(id: string | undefined, pin: string): LinkSession | null {
    const session = this.#present;
    return session && session.id === id && session.pin === pin ? session : null;
  }

  isPresent(session: LinkSession): boolean {
    return this.#present === session;
  }

  end(): void {
    this.#present = null;
    this.#stop.abort();
  }
}
