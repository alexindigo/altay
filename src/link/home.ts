// Home's side of the exchange. It starts everything (P1): one session at a time, in which it either exchanges
// everything or goes on where both were, and then waits for news in both directions. See the Home-Facade API,
// sections 8.4, 8.5 and 11.3.
import type { Cut, Id } from '#altay/contract/ids.ts';
import type { State } from '#altay/contract/revision.ts';
import { toBase64 } from '#altay/crypto/bytes.ts';
import {
  type CallName,
  type HelloResponse,
  MAX_WAIT_SECONDS,
  type RequestOf,
  type ResponseOf,
} from '#altay/net/link-calls.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import type { Greeting } from '#altay/store/link/exchange.ts';
import {
  FalsePositionError,
  type Guard,
  type LinkStore,
} from '#altay/store/link/link-store.ts';
import { safely } from '#altay/store/report.ts';
import {
  type Cause,
  endOf,
  type LinkProblem,
  reactTo,
  StartAgain,
} from './failure.ts';
import { Needs } from './needs.ts';
import { Bell, realTiming, ringOrTime, type Timing } from './timing.ts';

/** `LinkClient` of `src/net/`. */
export interface LinkTransport {
  hello(state: State, signal?: AbortSignal): Promise<HelloResponse>;
  call<Name extends Exclude<CallName, 'hello'>>(
    name: Name,
    request: RequestOf<Name>,
    signal?: AbortSignal,
  ): Promise<ResponseOf<Name>>;
}

export type LinkStatus = {
  /** Data passes. `hello` alone says nothing about that: on a bad line it can be the only call that gets through. */
  up: boolean;
  /** Since when it is up or down. */
  since: number;
  /** When everything that both nodes had was last exchanged. */
  lastExchange: number | null;
  /** As far as Home knows, nothing waits in either direction. */
  inSync: boolean;
  /** The last one, until both nodes have everything again. `false-marks` stays until a full exchange without them. */
  problem: LinkProblem | null;
  /** Why the last session ended. `null` while it is up, before that is known, and when nothing ended it but `close`. */
  cause: Cause | null;
  /** Home does not try again before `retry`. */
  stopped: boolean;
  /** With the problem `unrecoverable`. */
  unrecoverable: Id[];
  /** The Facade's clock minus Home's, in milliseconds. More than a minute deserves a warning (7.2). */
  clockDifference: number | null;
};

export type HomeLinkOptions = {
  store: LinkStore;
  transport: LinkTransport;
  timing?: Timing;
  onStatus?: (status: LinkStatus) => void;
  /** Told about failures that the table of 8.4 does not explain. */
  report?: (error: unknown) => void;
  /** Of the link to the same Facade that this one takes the place of. */
  past?: Past;
};

/** What stays true when the same Facade is reached in another way. */
export type Past = Pick<LinkStatus, 'since' | 'lastExchange'> & {
  hadFalseMarks: boolean;
};

/** Beyond this a Facade that keeps refusing the page it asked for makes no sense. */
const MAX_WRONG_CUTS = 3;

type Session = { signal: AbortSignal; guard: Guard };

class Unrecoverable extends Error {
  constructor(readonly collections: Id[]) {
    super('collections cannot be opened');
  }
}

export class HomeLink {
  readonly #store: LinkStore;
  /** Remembers which call failed. */
  readonly #transport: LinkTransport;
  readonly #timing: Timing;
  readonly #onStatus: (status: LinkStatus) => void;
  readonly #report: (error: unknown) => void;
  readonly #needs = new Needs();
  readonly #retry = new Bell();
  /** For `push`: the log grew, or the Facade asks. */
  readonly #news = new Bell();
  readonly #stop = new AbortController();
  #running: Promise<void> | null = null;
  #failures = 0;
  /** Between a failure and the next `hello` nobody has to wait for the link. */
  #pausing = false;
  /** Ends the long poll that is open. */
  #poll: AbortController | null = null;
  #askSeen = 0;
  /** The call that an error came from. */
  readonly #failed = new WeakMap<object, Pick<Cause, 'call' | 'waited'>>();
  /** What is still missing for `inSync`. */
  #pulled = false;
  #pushed = false;
  /** The last full exchange had removals or marks that Home never made, or a page since then a false position. */
  #hadFalseMarks: boolean;
  #status: LinkStatus;
  readonly #tried = Promise.withResolvers<void>();

  constructor(options: HomeLinkOptions) {
    this.#store = options.store;
    this.#transport = this.#watched(options.transport);
    this.#timing = options.timing ?? realTiming;
    this.#onStatus = options.onStatus ?? (() => {});
    this.#report = safely(options.report);
    const { since, lastExchange, hadFalseMarks } = options.past ?? {
      since: this.#timing.now(),
      lastExchange: null,
      hadFalseMarks: false,
    };
    this.#hadFalseMarks = hadFalseMarks;
    this.#status = {
      up: false,
      since,
      lastExchange,
      inSync: false,
      problem: this.#standing,
      cause: null,
      stopped: false,
      unrecoverable: [],
      clockDifference: null,
    };
  }

  get status(): LinkStatus {
    return this.#status;
  }

  start(): void {
    if (this.#running !== null) return;
    const stopListening = this.#store.onGrowth(() => {
      this.#pushed = false;
      this.#news.ring();
      if (this.#status.inSync) this.#set({ inSync: false });
    });
    this.#store.catchUp(() => this.#catchUp());
    this.#running = this.#run().finally(() => {
      stopListening();
      this.#store.catchUp(null);
      this.#needs.giveUp();
    });
  }

  /** Before unpairing, and when the program ends. Afterwards nothing changes any more. */
  async close(): Promise<void> {
    this.#stop.abort();
    await this.#running;
  }

  /** Says `hello` now, also after a problem that stopped the link. */
  retry(): void {
    this.#failures = 0;
    this.#retry.ring();
  }

  /** Resolves when the link is up for the first time, or when it is known why not, or when it is closed. */
  tried(): Promise<void> {
    return this.#tried.promise;
  }

  /** For the link that takes the place of this one, after `close`. */
  get past(): Past {
    const { since, lastExchange } = this.#status;
    return { since, lastExchange, hadFalseMarks: this.#hadFalseMarks };
  }

  /** For the certificate calls of 8.6. Fails without a session. */
  call<Name extends 'getTls' | 'putTls'>(
    name: Name,
    request: RequestOf<Name>,
  ): Promise<ResponseOf<Name>> {
    return this.#transport.call(name, request, this.#stop.signal);
  }

  #watched(transport: LinkTransport): LinkTransport {
    const watch = async <T>(call: CallName, answer: Promise<T>) => {
      const from = this.#timing.now();
      try {
        return await answer;
      } catch (error) {
        const waited = this.#timing.now() - from;
        if (error instanceof Error) this.#failed.set(error, { call, waited });
        throw error;
      }
    };
    return {
      hello: (state, signal) => watch('hello', transport.hello(state, signal)),
      call: (name, request, signal) =>
        watch(name, transport.call(name, request, signal)),
    };
  }

  #causeOf(error: unknown): Cause {
    const failed = error instanceof Error ? this.#failed.get(error) : undefined;
    return { call: null, waited: 0, ...failed, end: endOf(error) };
  }

  /** The Facade has answered something that needs a working line. */
  #passed(): void {
    if (this.#status.up) return;
    this.#set({ up: true, cause: null });
    this.#tried.resolve();
  }

  #set(change: Partial<LinkStatus>): void {
    const old = this.#status;
    const now = { ...old, ...change };
    if (now.up !== old.up) now.since = this.#timing.now();
    this.#status = now;
    try {
      this.#onStatus(now);
    } catch (error) {
      this.#report(error); // The link does not depend on who watches it.
    }
  }

  async #run(): Promise<void> {
    const { signal } = this.#stop;
    while (!signal.aborted) {
      const error = await this.#session();
      if (signal.aborted) break;
      await this.#rest(error);
    }
    this.#set({ up: false, inSync: false, cause: null });
    this.#tried.resolve();
  }

  /** The pause after a session has ended with this error. */
  async #rest(error: unknown): Promise<void> {
    const { signal } = this.#stop;
    this.#failures++;
    if (error instanceof FalsePositionError) this.#hadFalseMarks = true;
    const lost = error instanceof Unrecoverable ? error.collections : [];
    const { problem, pause } = lost.length > 0
      ? { problem: 'unrecoverable' as const, pause: null }
      : reactTo(error, this.#failures);
    if (problem === 'failed') this.#report(error);
    this.#pausing = pause !== 0;
    // Before anybody is told, because that can already lead to `retry`.
    const over = pause === null
      ? this.#retry.next(signal)
      : pause === 0
      ? Promise.resolve()
      : ringOrTime(this.#retry, pause, this.#timing, signal);
    this.#set({
      up: false,
      inSync: false,
      problem: problem ?? this.#standing,
      cause: this.#causeOf(error),
      stopped: pause === null,
      unrecoverable: lost,
    });
    if (this.#pausing) {
      this.#needs.giveUp();
      this.#tried.resolve();
    }
    await over;
    this.#pausing = false;
    // The admin has acted, so what stopped the link may be over.
    if (pause === null) {
      this.#set({
        stopped: false,
        problem: this.#standing,
        unrecoverable: [],
      });
    }
  }

  /** From `hello` until something ends it. Returns the reason. */
  async #session(): Promise<unknown> {
    const end = new AbortController();
    const signal = AbortSignal.any([this.#stop.signal, end.signal]);
    const { run } = this.#store;
    const guard = () => {
      signal.throwIfAborted();
      if (this.#store.run !== run) throw new StartAgain();
    };
    const session = { signal, guard };
    try {
      const peerHas = await this.#begin(session);
      const loops = [this.#pullAll(session), this.#pushAll(session, peerHas)];
      try {
        return await Promise.race(loops);
      } finally {
        // The other one must be over before a new session begins.
        end.abort();
        await Promise.allSettled(loops);
      }
    } catch (error) {
      return error;
    } finally {
      end.abort();
    }
  }

  /** `hello`, and a full exchange if one is needed. Returns up to where the Facade has this log. The link is not up yet. */
  async #begin({ signal, guard }: Session): Promise<Cut> {
    this.#askSeen = 0;
    const before = this.#timing.now();
    const answer = await this.#transport.hello(this.#store.state(), signal);
    const middle = (before + this.#timing.now()) / 2;
    this.#set({ clockDifference: Math.round(answer.time - middle) });
    const greeting = await this.#store.greeted(answer, answer.filled, guard);
    guard();
    const peerHas = greeting.full
      ? await this.#exchangeAll({ signal, guard }, answer, greeting)
      : answer.processed;
    this.#pulled = this.#pushed = false;
    return peerHas;
  }

  /** Section 8.5. */
  async #exchangeAll(
    { signal, guard }: Session,
    { head: facade, runs }: State,
    { rollback, restored }: Greeting,
  ): Promise<Cut> {
    const [store, transport] = [this.#store, this.#transport];
    let cursor: string | null = null;
    do {
      const page: ResponseOf<'all'> = await transport.call(
        'all',
        { cursor },
        signal,
      );
      await store.putAside(page, guard);
      cursor = page.next;
    } while (cursor !== null);
    const from = { facade, rollback, restored };
    const result = await store.takeOver(from, guard);
    if ('unrecoverable' in result) {
      await store.dropAside();
      throw new Unrecoverable(result.unrecoverable);
    }
    const { merged, falseRemovals } = result;
    this.#hadFalseMarks = Object.values(falseRemovals)
      .some((all) => all.length > 0);
    for (const page of store.mergePages()) {
      await transport.call('merge', page, signal);
    }
    const resume = {
      home: merged,
      facade,
      runs: store.runs(),
      salt: toBase64(store.salt()),
    };
    await transport.call('resume', resume, signal);
    await store.resumed(runs, guard);
    return merged;
  }

  /** The Facade's log, for as long as the session lasts. */
  async #pullAll({ signal, guard }: Session): Promise<never> {
    // The first call does not wait, so that Home soon knows whether both have everything.
    let more = true;
    while (true) {
      const after = this.#store.processed();
      const rejected = this.#store.unreported();
      // Every need that came before this call is answered by it.
      const needs = this.#needs.last;
      const wait = more || this.#needs.isWaiting ? 0 : MAX_WAIT_SECONDS;
      const page = await this.#ask({ after, wait, rejected }, signal);
      if (page === null) continue;
      this.#passed();
      await this.#store.reported(rejected, guard);
      await this.#store.apply(page, after, guard);
      if (page.ask > this.#askSeen) {
        this.#askSeen = page.ask;
        this.#pushed = false; // Not before it has its answer.
        this.#news.ring();
      }
      more = page.through !== page.head;
      if (!more) this.#needs.settle(needs);
      this.#pulled = !more;
      this.#succeeded();
    }
  }

  /** `null` when a read could not wait for the end of the long poll. */
  async #ask(
    request: RequestOf<'changes'>,
    signal: AbortSignal,
  ): Promise<ResponseOf<'changes'> | null> {
    if (request.wait === 0) {
      return await this.#transport.call('changes', request, signal);
    }
    const poll = this.#poll = new AbortController();
    try {
      return await this.#transport.call(
        'changes',
        request,
        AbortSignal.any([signal, poll.signal]),
      );
    } catch (error) {
      if (poll.signal.aborted && !signal.aborted) return null;
      throw error;
    } finally {
      this.#poll = null;
    }
  }

  /** This log, for as long as the session lasts. `peerHas` is what the Facade has processed. */
  async #pushAll({ signal, guard }: Session, peerHas: Cut): Promise<never> {
    let answered = 0;
    let refused = 0;
    while (true) {
      signal.throwIfAborted();
      if (this.#store.head() === peerHas && this.#askSeen <= answered) {
        this.#pushed = true;
        this.#succeeded();
        await this.#news.next(signal);
        continue;
      }
      // Read first: the answer needs a `head` from after the question.
      const answers = this.#askSeen;
      const page = this.#store.outgoing(peerHas);
      if (page === 'full-needed') throw new StartAgain();
      try {
        const request = { ...page, after: peerHas, answers };
        const { processed } = await this.#transport.call(
          'push',
          request,
          signal,
        );
        peerHas = processed;
        refused = 0;
        this.#passed();
      } catch (error) {
        if (!(error instanceof LinkError) || error.code !== 'wrong_cut') {
          throw error;
        }
        if (error.processed === undefined || ++refused > MAX_WRONG_CUTS) {
          throw new LinkFailure('bad_answer');
        }
        peerHas = error.processed;
        continue;
      }
      await this.#store.confirm(peerHas, guard);
      if (page.through === page.head) answered = answers;
    }
  }

  /** What is still wrong when everything works. */
  get #standing(): LinkProblem | null {
    return this.#hadFalseMarks ? 'false-marks' : null;
  }

  #succeeded(): void {
    const inSync = this.#pulled && this.#pushed;
    // One direction can work while the other fails each time.
    if (inSync) this.#failures = 0;
    this.#set(
      inSync
        ? { inSync, lastExchange: this.#timing.now(), problem: this.#standing }
        : { inSync },
    );
  }

  /** Asks the Facade now, instead of waiting for the end of the long poll. */
  #catchUp(): Promise<boolean> {
    if (this.#pausing || this.#stop.signal.aborted) {
      return Promise.resolve(false);
    }
    const { done } = this.#needs.add();
    this.#poll?.abort();
    return done;
  }
}
