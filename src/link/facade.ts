// The Facade's side of the exchange: what it does for each call of Home. See the Home-Facade API, 8.4, 8.5
// and 11.3, and amendment 34. The certificate calls of 8.6 are not here.
import type { Id } from '#altay/contract/ids.ts';
import { fromBase64 } from '#altay/crypto/bytes.ts';
import type { LinkCall, LinkHandlers } from '#altay/net/link-server.ts';
import { LinkError } from '#altay/net/link-error.ts';
import type { Listen } from '#altay/net/wake-stream.ts';
import { CATCH_UP_MS } from '#altay/store/catch-up.ts';
import { WrongCutError } from '#altay/store/link/link-store.ts';
import type { Guard, LinkStore } from '#altay/store/link/link-store.ts';
import { StorageFullError } from '#altay/store/store.ts';
import { Needs } from './needs.ts';

export type FacadeHandlers = Omit<LinkHandlers, 'getTls' | 'putTls'>;

export class FacadeLink {
  readonly handlers: FacadeHandlers;
  readonly #store: LinkStore;
  readonly #needs = new Needs();
  /** One for all who ask before Home hears of it. They can be many while Home is away. */
  #question: Promise<boolean> | null = null;
  readonly #steady: () => number;
  readonly #stopWatching: () => void;
  /** Sends the wake signal, while Home listens. */
  #ring: (() => void) | null = null;
  /** When Home was told to come, by the steady clock. `null` once it has. One signal is enough until then. */
  #toldAt: number | null = null;
  /** The run of this node when the session began. */
  #run: Id;

  constructor(store: LinkStore, steady = () => performance.now()) {
    this.#store = store;
    this.#run = store.run;
    this.#steady = steady;
    // The next visit answers. Only with the wake signal can that be so soon that a read waits for it.
    store.catchUp(() => {
      this.#question ??= this.#needs.add().done;
      return { done: this.#question, isSoon: this.#tell() };
    });
    this.#stopWatching = store.onGrowth(() => this.#tell());
    // Somebody at Home may look at the page of this device. Later uses can wait for the next visit.
    store.onFirstUse(() => this.#tell());
    this.handlers = {
      hello: this.#call(async (state, _call, guard) => {
        this.#run = store.run;
        const answer = await store.greet(state, guard);
        this.#run = store.run;
        return answer;
      }),
      changes: this.#call(async (request, _call, guard) => {
        const { after, rejected } = request;
        await store.confirm(after, guard, rejected);
        const page = store.outgoing(after);
        if (page === 'full-needed') throw new LinkError('full_needed');
        this.#question = null;
        this.#toldAt = null;
        const { uses: seen, through: seenTo } = store.usesSince(request.seenTo);
        const ask = this.#needs.isWaiting ? this.#needs.last : 0;
        return { ...page, ask, time: store.now(), seen, seenTo };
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

  /**
   * Home listens: `ring` makes it come. Returns how to stop that. What happened before needs no signal, because Home
   * comes by itself when it has begun to listen.
   */
  readonly listen: Listen = (ring) => {
    this.#ring = ring;
    this.#toldAt = null;
    return () => {
      if (this.#ring === ring) this.#ring = null;
    };
  };

  /** Home should come. Is it likely to be here soon? Not when it was told and has not come. */
  #tell(): boolean {
    if (this.#ring === null) return false;
    if (this.#toldAt !== null) {
      return this.#steady() - this.#toldAt < CATCH_UP_MS;
    }
    this.#toldAt = this.#steady();
    this.#ring();
    return true;
  }

  /** The program ends, or the Facade was unpaired. */
  close(): void {
    this.#stopWatching();
    this.#store.catchUp(null);
    this.#store.onFirstUse(null);
    this.#needs.giveUp();
  }

  #call<Request, Response>(
    work: (request: Request, call: LinkCall, guard: Guard) => Promise<Response>,
  ): (request: Request, call: LinkCall) => Promise<Response> {
    return async (request, call) => {
      const guard = () => {
        const isOver = !call.current() || this.#store.run !== this.#run;
        if (isOver) throw new LinkError('hello_needed');
      };
      try {
        return await work(request, call, guard);
      } catch (error) {
        throw toLinkError(error);
      }
    };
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
