// The Facade's side of the exchange: what it does for each call of Home. See the Home-Facade API, 8.4, 8.5
// and 11.3. The certificate calls of 8.6 are not here.
import type { Cut, Id } from '#altay/contract/ids.ts';
import { fromBase64 } from '#altay/crypto/bytes.ts';
import type { LinkCall, LinkHandlers } from '#altay/net/link-server.ts';
import { LinkError } from '#altay/net/link-error.ts';
import { WrongCutError } from '#altay/store/link/link-store.ts';
import type { Guard, LinkStore } from '#altay/store/link/link-store.ts';
import { StorageFullError } from '#altay/store/store.ts';
import { Needs } from './needs.ts';
import { Bell, realTiming, ringOrTime, type Timing } from './timing.ts';

export type FacadeHandlers = Omit<LinkHandlers, 'getTls' | 'putTls'>;

/** Home always has a call open, for at most 30 seconds. After a longer silence it is gone. */
const SILENCE_MS = 35_000;

export class FacadeLink {
  readonly handlers: FacadeHandlers;
  readonly #store: LinkStore;
  readonly #timing: Timing;
  readonly #needs = new Needs();
  /** Rings when the log grows, and when `ask` was raised. */
  readonly #bell = new Bell();
  readonly #stopListening: () => void;
  /** The highest `ask` that Home got in this session. */
  #askSent = 0;
  #session = false;
  /** The run of this node when the session began. */
  #run: Id;
  #open = 0;
  #lastCall = 0;

  constructor(store: LinkStore, timing: Timing = realTiming) {
    this.#store = store;
    this.#run = store.run;
    this.#timing = timing;
    this.#stopListening = store.onGrowth(() => this.#bell.ring());
    store.catchUp(() => this.#catchUp());
    this.handlers = {
      hello: this.#call(async (state, _call, guard) => {
        this.#session = false;
        this.#run = store.run;
        const answer = await store.greet(state, guard);
        this.#run = store.run;
        this.#session = true;
        this.#askSent = this.#needs.isWaiting ? 0 : this.#needs.last;
        return answer;
      }),
      changes: this.#call(async ({ after, wait, rejected }, call, guard) => {
        await store.confirm(after, guard, rejected);
        await this.#untilNews(after, wait, call.signal);
        guard();
        const page = store.outgoing(after);
        if (page === 'full-needed') throw new LinkError('full_needed');
        const ask = this.#needs.last;
        this.#askSent = Math.max(this.#askSent, ask);
        return { ...page, ask };
      }),
      push: this.#call(async ({ after, answers, ...page }, _call, guard) => {
        await store.apply(page, after, guard);
        if (page.through === page.head) this.#needs.settle(answers);
        return { processed: page.through };
      }),
      all: this.#call(({ cursor }, _call, guard) => {
        guard();
        return Promise.resolve(store.all(cursor));
      }),
      merge: this.#call(async (page, _call, guard) => {
        await store.putAside(page, guard);
        return {};
      }),
      resume: this.#call(async ({ home, runs, salt }, _call, guard) => {
        await store.resume(home, runs, fromBase64(salt), guard);
        return {};
      }),
    };
  }

  /** The program ends, or the Facade was unpaired. */
  close(): void {
    this.#stopListening();
    this.#store.catchUp(null);
    this.#session = false;
    this.#needs.giveUp();
  }

  #call<Request, Response>(
    work: (request: Request, call: LinkCall, guard: Guard) => Promise<Response>,
  ): (request: Request, call: LinkCall) => Promise<Response> {
    return async (request, call) => {
      this.#open++;
      const guard = () => {
        const isOver = !call.current() || this.#store.run !== this.#run;
        if (isOver) throw new LinkError('hello_needed');
      };
      try {
        return await work(request, call, guard);
      } catch (error) {
        throw toLinkError(error);
      } finally {
        this.#open--;
        this.#lastCall = this.#timing.now();
      }
    };
  }

  /** Until the log grows, a read needs Home, or the time is over. */
  async #untilNews(
    after: Cut,
    wait: number,
    signal: AbortSignal,
  ): Promise<void> {
    const end = this.#timing.now() + wait * 1000;
    while (
      !signal.aborted && this.#store.head() === after &&
      this.#needs.last <= this.#askSent
    ) {
      const left = end - this.#timing.now();
      if (left <= 0) return;
      await ringOrTime(this.#bell, left, this.#timing, signal);
    }
  }

  #isUp(): boolean {
    return this.#session &&
      (this.#open > 0 || this.#timing.now() - this.#lastCall < SILENCE_MS);
  }

  #catchUp(): Promise<boolean> {
    if (!this.#isUp()) return Promise.resolve(false);
    const { done } = this.#needs.add();
    this.#bell.ring();
    return done;
  }
}

/** Other errors are not expected, and the server reports them. */
function toLinkError(error: unknown): unknown {
  if (error instanceof WrongCutError) {
    return new LinkError('wrong_cut', error.processed);
  }
  if (error instanceof StorageFullError) return new LinkError('storage_full');
  if (error instanceof TypeError) return new LinkError('bad_request');
  return error;
}
