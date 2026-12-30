// The Facade's side of the exchange: what it does for each call of Home. See the Home-Facade API, 8.4, 8.5
// and 11.3, and amendment 34. The certificate calls of 8.6 are not here.
import type { Id } from '#altay/contract/ids.ts';
import { fromBase64 } from '#altay/crypto/bytes.ts';
import type { LinkCall, LinkHandlers } from '#altay/net/link-server.ts';
import { LinkError } from '#altay/net/link-error.ts';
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
  /** The run of this node when the session began. */
  #run: Id;

  constructor(store: LinkStore) {
    this.#store = store;
    this.#run = store.run;
    // Nobody can reach Home from here. It sends at once what it has, so a read does not wait; but the next visit answers.
    store.catchUp(() => {
      this.#question ??= this.#needs.add().done;
      return { done: this.#question, isSoon: false };
    });
    this.handlers = {
      hello: this.#call(async (state, _call, guard) => {
        this.#run = store.run;
        const answer = await store.greet(state, guard);
        this.#run = store.run;
        return answer;
      }),
      changes: this.#call(async ({ after, rejected }, _call, guard) => {
        await store.confirm(after, guard, rejected);
        const page = store.outgoing(after);
        if (page === 'full-needed') throw new LinkError('full_needed');
        this.#question = null;
        return { ...page, ask: this.#needs.isWaiting ? this.#needs.last : 0 };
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
    this.#store.catchUp(null);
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
