// Home's side of the exchange. It starts everything (P1): it checks in with the Facade from time to time, and at once
// when there is something to do. One visit is one connection, with all its calls one after the other: in turns it takes
// and gives what was new when it began, and leaves. What comes meanwhile can wait for the next one. Between two
// visits both nodes are as when the link is down. See the Home-Facade API, sections 8.4, 8.5 and 11.3, and amendment 34.
import type { Cut, Id } from '#altay/contract/ids.ts';
import type { State } from '#altay/contract/revision.ts';
import { toBase64 } from '#altay/crypto/bytes.ts';
import type { CallName, ResponseOf } from '#altay/net/link-calls.ts';
import type { LinkCalls } from '#altay/net/link-client.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import type { Greeting } from '#altay/store/link/exchange.ts';
import {
  FalsePositionError,
  type Guard,
  type LinkStore,
} from '#altay/store/link/link-store.ts';
import type { CatchUp } from '#altay/store/catch-up.ts';
import { safely, watching } from '#altay/store/report.ts';
import {
  beginsAgain,
  type Cause,
  endOf,
  FIRST_PAUSE_MS,
  isUnreached,
  type LinkProblem,
  reactTo,
  StartAgain,
  Unrecoverable,
} from './failure.ts';
import { Goal } from './goal.ts';
import { Needs } from './needs.ts';
import {
  Bell,
  DISTANCE_MS,
  realTiming,
  ringOrTime,
  type Timing,
} from './timing.ts';
import {
  type WakeNews,
  WakeSignal,
  type WakeTransport,
} from './wake-signal.ts';

/** `LinkClient` of `src/net/`. */
export interface LinkTransport {
  /** One connection, for as long as `work` takes. */
  visit<T>(
    work: (calls: LinkCalls) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
}

export type LinkStatus = {
  /** The last visit was good. False before the first one. */
  up: boolean;
  /** Since when `up` is as it is. */
  since: number;
  /** Home is at the Facade just now. */
  checking: boolean;
  /** When a visit last ended with everything on both nodes that was there when it began. */
  lastExchange: number | null;
  /** When Home checks in again, if nothing happens before. `null` while it is there, and when it has stopped. */
  next: number | null;
  /** Since when something at Home waits to be sent. */
  waitingSince: number | null;
  /** As far as Home knows, nothing waits in either direction. */
  inSync: boolean;
  /** The last one, until both nodes have everything again. `false-marks` stays until a full exchange without them. */
  problem: LinkProblem | null;
  /** Why the last visit ended. `null` when it was good, and before the first one has ended. */
  cause: Cause | null;
  /** Home does not try again before `checkNow`. */
  stopped: boolean;
  /** With the problem `unrecoverable`. */
  unrecoverable: Id[];
  /** The Facade's clock minus Home's, in milliseconds. More than a minute deserves a warning (7.2). */
  clockDifference: number | null;
};

export type HomeLinkOptions = {
  store: LinkStore;
  transport: LinkTransport;
  /** For the wake signal. Without it Home comes only by itself. */
  wake?: WakeTransport;
  /** For the log. The status says nothing about the signal, because nothing depends on it. */
  onWake?: (news: WakeNews) => void;
  timing?: Timing;
  onStatus?: (status: LinkStatus) => void;
  /**
   * Something else to do in each visit, on the same connection. Returns in how many milliseconds it wants the next visit
   * at the latest, or `null` when it can wait for the usual one.
   */
  errand?: (calls: Pick<LinkCalls, 'call'>) => Promise<number | null>;
  /** Told about failures that the table of 8.4 does not explain. */
  report?: (error: unknown) => void;
  /** Of the link to the same Facade that this one takes the place of. */
  past?: Past;
};

/** `pause`: when the errand wants the next one. `isWhole`: all that was there when it began has crossed. */
type Visited = { pause: number | null; isWhole: boolean } | { error: unknown };

/** What stays true when the same Facade is reached in another way. */
export type Past = Pick<LinkStatus, 'since' | 'lastExchange'> & {
  hadFalseMarks: boolean;
};

/** What one node has at most while the other one goes on. */
export const EVERY_MS = 5 * 60_000;
/** Several changes within this time go in one visit. */
export const GATHER_MS = 1000;
/**
 * After a visit that a read has asked for, Home stays for a moment: an app reads one calendar after the other, and each
 * read has to ask again.
 */
export const LINGER_MS = 1000;
/** After what was there at the beginning, a visit does this many more turns, for reads and changes that come meanwhile. */
export const MOST_TURNS_AFTER = 8;
/** When somebody waits for the end of a visit: a page in each direction, and the turn that confirms it. */
const TURNS_FOR_ASKING = 2;
/** Whatever passes on the wake signal, it holds a visit up for no longer than this. */
const LONGEST_HOLD_MS = 2 * DISTANCE_MS;
/** Beyond this a Facade that keeps refusing the page it asked for makes no sense. */
const MAX_WRONG_CUTS = 3;
/** The Facade's clock is only read at `hello`. While it is wrong by more, Home looks again every hour. */
const CLOCK_LIMIT_MS = 60_000;
const CLOCK_AGAIN_MS = 60 * 60_000;

export class HomeLink {
  readonly #store: LinkStore;
  readonly #transport: LinkTransport;
  readonly #timing: Timing;
  readonly #onStatus: (status: LinkStatus) => void;
  readonly #errand: NonNullable<HomeLinkOptions['errand']>;
  readonly #report: (error: unknown) => void;
  readonly #needs = new Needs();
  readonly #stop = new AbortController();
  /** Rings when `#due` has changed. */
  readonly #bell = new Bell();
  /** When the next visit begins, by the steady clock. `null`: not before somebody asks. */
  #due: number | null = null;
  /** When the last visit ended, by the steady clock. */
  #lastEnd = -Infinity;
  readonly #signal: WakeSignal | null;
  /** When something passed on the wake signal, by the steady clock. */
  #lastPassed = -Infinity;
  /** The Facade has something that no visit has asked for yet. Only during a visit. */
  #isWoken = false;
  /** The last page that Home took had something in it, so there can be more, and nobody has confirmed it yet. */
  #isLeft = false;
  /** This visit is because of a signal, or one came during it. */
  #hasSignal = false;
  #running: Promise<void> | null = null;
  #failures = 0;
  /** Those who wait for the end of a visit that begins after they asked. */
  #asking: (() => void)[] = [];
  /** The call that an error came from. */
  readonly #failed = new WeakMap<object, Pick<Cause, 'call' | 'waited'>>();
  /** The run of the store in which the session began. It outlives a visit, but neither a failure nor that run. */
  #sessionRun: Id | null = null;
  /** By the steady clock. */
  #lastHello = -Infinity;
  /** Up to where the Facade has this log. */
  #peerHas: Cut;
  /** The number of the last read that has its answer. */
  #needsAnswered = 0;
  /** The highest `ask` of this session, and the highest that was answered. */
  #askSeen = 0;
  #askAnswered = 0;
  /** The number in this session up to which Home has noted who uses the Facade. */
  #seenTo = 0;
  /** The last full exchange had removals or marks that Home never made, or a page since then a false position. */
  #hadFalseMarks: boolean;
  #status: LinkStatus;
  readonly #tried = Promise.withResolvers<void>();
  /** No visit has ended. Whoever has entered the address may wait for this one. */
  #isFirst = true;

  constructor(options: HomeLinkOptions) {
    this.#store = options.store;
    this.#transport = options.transport;
    this.#timing = options.timing ?? realTiming;
    this.#errand = options.errand ?? (() => Promise.resolve(null));
    this.#report = safely(options.report);
    // The link does not depend on who watches it.
    this.#onStatus = watching(options.onStatus, options.report);
    const now = this.#timing.now();
    const { since, lastExchange, hadFalseMarks } = options.past ?? {
      since: now,
      lastExchange: null,
      hadFalseMarks: false,
    };
    this.#hadFalseMarks = hadFalseMarks;
    this.#peerHas = this.#store.state().confirmed;
    this.#status = {
      up: false,
      since,
      checking: false,
      lastExchange,
      next: now,
      waitingSince: this.#store.hasUnsent(this.#peerHas) ? now : null,
      inSync: false,
      problem: this.#standing,
      cause: null,
      stopped: false,
      unrecoverable: [],
      clockDifference: null,
    };
    const { wake, onWake } = options;
    this.#signal = wake === undefined ? null : new WakeSignal({
      transport: wake,
      timing: this.#timing,
      onNews: onWake,
      report: this.#report,
      on: {
        // What happened there while nobody listened. It also shows whether the line carries both.
        opened: () => this.#comeSoon(),
        passed: () => this.#lastPassed = this.#timing.steady(),
        woken: () => this.#woken(),
      },
    });
  }

  get status(): LinkStatus {
    if (this.#status.next === null) return this.#status;
    // The clock can have been put back or forward since the visit was planned.
    return { ...this.#status, next: this.#next ?? this.#status.next };
  }

  start(): void {
    if (this.#running !== null) return;
    this.#due = this.#timing.steady();
    const stopListening = this.#store.onGrowth(() => this.#grown());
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
    await Promise.all([this.#running, this.#signal?.close()]);
  }

  /** Somebody asks for it, also after a problem that stopped the link. Resolves when that visit is over. */
  checkNow(): Promise<void> {
    if (this.#stop.signal.aborted) return Promise.resolve();
    this.#failures = 0;
    // The admin has acted, so what stopped the link may be over.
    if (this.#status.stopped) {
      this.#set({
        stopped: false,
        problem: this.#standing,
        unrecoverable: [],
      });
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#asking.push(resolve);
    this.#dueIn(0);
    // A visit that only waits for more ends now.
    this.#bell.ring();
    return promise;
  }

  /** Resolves when the first visit has ended, or when it is closed. */
  tried(): Promise<void> {
    return this.#tried.promise;
  }

  /** For the link that takes the place of this one, after `close`. */
  get past(): Past {
    const { since, lastExchange } = this.#status;
    return { since, lastExchange, hadFalseMarks: this.#hadFalseMarks };
  }

  #set(change: Partial<LinkStatus>): void {
    const old = this.#status;
    const now = { ...old, ...change };
    if (now.up !== old.up) now.since = this.#timing.now();
    this.#status = now;
    this.#onStatus(now);
  }

  // When

  /** The next visit begins in `ms`, if it was not to begin sooner. */
  #dueIn(ms: number): void {
    const at = Math.max(
      this.#timing.steady() + ms,
      this.#lastEnd + DISTANCE_MS,
    );
    if (this.#due !== null && this.#due <= at) return;
    this.#due = at;
    if (!this.#status.checking) this.#set({ next: this.#next });
    this.#bell.ring();
  }

  /** The next visit does not begin directly after something has passed on the wake signal. */
  get #begins(): number | null {
    if (this.#due === null) return null;
    const free = this.#lastPassed + DISTANCE_MS;
    return Math.max(this.#due, Math.min(free, this.#due + LONGEST_HOLD_MS));
  }

  /** When the next visit begins, by the clock that people see. */
  get #next(): number | null {
    if (this.#due === null) return null;
    const left = this.#due - this.#timing.steady();
    return Math.round(this.#timing.now() + left);
  }

  #since(from: number): number {
    return Math.round(this.#timing.steady() - from);
  }

  /** What was asked for during the visit keeps its distance too. */
  #noteEnd(): void {
    this.#lastEnd = this.#timing.steady();
    if (this.#due === null) return;
    this.#due = Math.max(this.#due, this.#lastEnd + DISTANCE_MS);
  }

  async #untilDue(): Promise<void> {
    const { signal } = this.#stop;
    while (!signal.aborted) {
      const begins = this.#begins;
      const left = begins === null ? null : begins - this.#timing.steady();
      if (left !== null && left <= 0) return;
      await (left === null
        ? this.#bell.next(signal)
        : ringOrTime(this.#bell, left, this.#timing, signal));
    }
  }

  async #run(): Promise<void> {
    const { signal } = this.#stop;
    while (true) {
      await this.#untilDue();
      if (signal.aborted) break;
      const asking = this.#asking.splice(0);
      this.#due = null;
      this.#set({ checking: true, next: null });
      const isAwaited = asking.length > 0 || this.#isFirst;
      const result = await this.#visitInAnyCase(isAwaited);
      this.#isFirst = false;
      this.#noteEnd();
      this.#hasSignal = false;
      if (!signal.aborted) {
        if ('error' in result) this.#hasFailed(result.error);
        else this.#hasSucceeded(result);
      }
      this.#tried.resolve();
      for (const resolve of asking) resolve();
    }
    this.#set({ up: false, checking: false, inSync: false, cause: null });
    this.#tried.resolve();
    for (const resolve of this.#asking.splice(0)) resolve();
  }

  #hasSucceeded(
    { pause, isWhole }: Exclude<Visited, { error: unknown }>,
  ): void {
    this.#failures = 0;
    this.#signal?.allow();
    const { clockDifference } = this.#status;
    const age = this.#since(this.#lastHello);
    const isWrong = Math.abs(clockDifference ?? 0) > CLOCK_LIMIT_MS;
    if (isWrong && age >= CLOCK_AGAIN_MS) this.#sessionRun = null;
    // What this visit has left, and what came too late for it.
    const isMore = !isWhole || this.#isLeft || this.#isWoken ||
      this.#needs.isWaiting || this.#asking.length > 0;
    if (isMore) this.#dueIn(0);
    else if (this.#isUnsent) this.#dueIn(GATHER_MS);
    else this.#dueIn(Math.min(pause ?? EVERY_MS, EVERY_MS));
    this.#set({
      up: true,
      checking: false,
      next: this.#next,
      ...isWhole && { lastExchange: this.#timing.now() },
      inSync: !this.#isUnsent && !this.#isLeft,
      problem: this.#standing,
      cause: null,
    });
  }

  #hasFailed(error: unknown): void {
    this.#sessionRun = null;
    this.#failures++;
    if (error instanceof FalsePositionError) this.#hadFalseMarks = true;
    const lost = error instanceof Unrecoverable ? error.collections : [];
    const { problem, pause } = lost.length > 0
      ? { problem: 'unrecoverable' as const, pause: null }
      : reactTo(error, this.#failures);
    if (problem === 'failed') this.#report(error);
    // What waits for this visit has its answer. What asked since then gets the next one.
    this.#due = null;
    this.#isWoken = false;
    if (this.#asking.length > 0) this.#dueIn(0);
    else if (pause !== null) this.#dueIn(pause);
    this.#needs.giveUp();
    this.#set({
      up: false,
      checking: false,
      next: this.#next,
      inSync: false,
      problem: problem ?? this.#standing,
      cause: this.#causeOf(error),
      stopped: this.#due === null,
      unrecoverable: lost,
    });
  }

  /** Home has something new to send. */
  #grown(): void {
    const { stopped, waitingSince, inSync, checking } = this.#status;
    if (waitingSince === null || inSync) {
      this.#set({
        waitingSince: waitingSince ?? this.#timing.now(),
        inSync: false,
      });
    }
    // A visit that goes on sends it, or the next one, which follows at once.
    if (checking) this.#bell.ring();
    else if (!stopped) this.#dueIn(GATHER_MS);
  }

  /** The Facade has something new, or somebody there asks. */
  #woken(): void {
    this.#hasSignal = true;
    if (this.#status.checking) {
      this.#isWoken = true;
      this.#bell.ring();
    } else this.#comeSoon();
  }

  /** Also when a visit goes on: another one follows it. */
  #comeSoon(): void {
    const { stopped, cause } = this.#status;
    if (stopped || this.#stop.signal.aborted) return;
    this.#dueIn(cause === null ? DISTANCE_MS : FIRST_PAUSE_MS);
  }

  /** A read asks what the Facade has now. */
  #catchUp(): ReturnType<CatchUp> {
    const { stopped, cause } = this.#status;
    const no = { done: Promise.resolve(false), isSoon: false };
    if (stopped || this.#stop.signal.aborted) return no;
    if (cause !== null) {
      // The last visit failed. The next one is made soon, but nobody waits for it.
      this.#dueIn(FIRST_PAUSE_MS);
      return no;
    }
    const { done } = this.#needs.add();
    // A visit that goes on looks again, or the next one, which follows at once.
    if (this.#status.checking) this.#bell.ring();
    else this.#dueIn(0);
    return { done, isSoon: true };
  }

  // A visit

  /**
   * A line can lose each connection that begins beside another one. So a visit that reaches nobody beside the wake signal
   * is made again without it, and only that one counts. When it is good, the signal was the reason, and stays away.
   */
  async #visitInAnyCase(isAwaited: boolean): Promise<Visited> {
    const signal = this.#signal;
    signal?.hold();
    const result = await this.#visit(isAwaited);
    if (signal === null) return result;
    if (!('error' in result)) {
      signal.noteGood();
      return result;
    }
    if (!isUnreached(result.error) || !signal.isBeside) return result;
    await signal.giveWay();
    await this.#timing.wait(DISTANCE_MS, this.#stop.signal);
    // As after any visit that failed.
    this.#sessionRun = null;
    const alone = await this.#visit(isAwaited);
    if (!('error' in alone)) signal.stayAway();
    return alone;
  }

  /** `isAwaited`: somebody waits for its end. */
  async #visit(isAwaited: boolean): Promise<Visited> {
    const { signal } = this.#stop;
    this.#set({ stopped: false, unrecoverable: [] });
    const from = this.#timing.steady();
    // Before the connection, which can take long: what comes from now on may be left for the next visit.
    const goal = new Goal(this.#store.head());
    const begun = this.#timing.now();
    const asked = this.#needsAnswered;
    try {
      const pause = await this.#transport.visit(async (bare) => {
        const calls = this.#watched(bare);
        const turn = this.#turns(calls, goal, begun);
        await turn();
        // Early, so that it has its place in every visit, however short that is.
        const pause = await this.#errand(calls);
        await this.#goOn(turn, goal, { isAwaited, asked });
        return pause;
      }, signal);
      return { pause, isWhole: goal.isReached };
    } catch (error) {
      this.#noteWay(error, from);
      return { error };
    }
  }

  /**
   * The turns after the first one. Whoever asks for a visit meanwhile gets one of their own, so this one makes room.
   * `asked`: the last need from before this visit.
   */
  async #goOn(
    turn: () => Promise<void>,
    goal: Goal,
    { isAwaited, asked }: { isAwaited: boolean; asked: number },
  ): Promise<void> {
    let after = 0;
    for (let turns = 1; this.#asking.length === 0; turns++) {
      if (!goal.isReached) {
        if (isAwaited && turns >= TURNS_FOR_ASKING) return;
      } else {
        if (isAwaited || after++ >= MOST_TURNS_AFTER) return;
        if (!await this.#hasMore(asked)) return;
      }
      await turn();
    }
  }

  /** Has something come during this visit, or does it come in a moment? `asked`: the last need from before it. */
  async #hasMore(asked: number): Promise<boolean> {
    const has = () => this.#needs.isWaiting || this.#isUnsent || this.#isWoken;
    if (!has() && (this.#hasSignal || this.#needs.last > asked)) {
      const { signal } = this.#stop;
      await ringOrTime(this.#bell, LINGER_MS, this.#timing, signal);
      signal.throwIfAborted();
    }
    return this.#asking.length === 0 && has();
  }

  /**
   * One page in each direction, so that neither waits for the end of the other. The order of calls is one that the rules
   * have always allowed: `hello` if needed, `changes`, `push`. `begun`: when the goal was set.
   */
  #turns(calls: LinkCalls, goal: Goal, begun: number): () => Promise<void> {
    return async () => {
      let hasBegunAgain = false;
      while (true) {
        try {
          const guard = this.#guard();
          if (this.#sessionRun !== this.#store.run) {
            await this.#begin(calls, guard);
          }
          await this.#take(calls, guard, goal);
          await this.#send(calls, guard, goal);
          if (goal.hasSent) this.#noteSent(begun);
          return;
        } catch (error) {
          if (!beginsAgain(error) || hasBegunAgain) throw error;
          hasBegunAgain = true;
          this.#sessionRun = null;
        }
      }
    };
  }

  /** Nothing may change after the link was closed or the store has begun another run. */
  #guard(): Guard {
    const { signal } = this.#stop;
    const { run } = this.#store;
    return () => {
      signal.throwIfAborted();
      if (this.#store.run !== run) throw new StartAgain();
    };
  }

  #watched(calls: LinkCalls): LinkCalls {
    const watch = async <T>(call: CallName, answer: Promise<T>) => {
      const from = this.#timing.steady();
      try {
        return await answer;
      } catch (error) {
        const waited = this.#since(from);
        if (error instanceof Error) this.#failed.set(error, { call, waited });
        throw error;
      }
    };
    return {
      hello: (state) => watch('hello', calls.hello(state)),
      call: (name, request) => watch(name, calls.call(name, request)),
    };
  }

  #causeOf(error: unknown): Cause {
    const failed = error instanceof Error ? this.#failed.get(error) : undefined;
    return { call: null, waited: 0, ...failed, end: endOf(error) };
  }

  /** What fails outside of all calls is the way there. */
  #noteWay(error: unknown, from: number): void {
    if (!(error instanceof LinkFailure) || this.#failed.has(error)) return;
    this.#failed.set(error, { call: 'connect', waited: this.#since(from) });
  }

  /** The refusals of this call together make no sense. It is still the call that failed. */
  #noSense(refusal: LinkError): LinkFailure {
    const failure = new LinkFailure('bad_answer');
    const failed = this.#failed.get(refusal);
    if (failed !== undefined) this.#failed.set(failure, failed);
    return failure;
  }

  /** `hello`, and a full exchange if one is needed. */
  async #begin(calls: LinkCalls, guard: Guard): Promise<void> {
    this.#askSeen = this.#askAnswered = this.#seenTo = 0;
    const before = this.#timing.now();
    const answer = await calls.hello(this.#store.state());
    this.#lastHello = this.#timing.steady();
    const middle = (before + this.#timing.now()) / 2;
    this.#set({ clockDifference: Math.round(answer.time - middle) });
    const greeting = await this.#store.greeted(answer, answer.filled, guard);
    guard();
    this.#peerHas = greeting.full
      ? await this.#exchangeAll(calls, guard, answer, greeting)
      : answer.processed;
    this.#sessionRun = this.#store.run;
  }

  /** Section 8.5. */
  async #exchangeAll(
    calls: LinkCalls,
    guard: Guard,
    { head: facade, runs }: State,
    { rollback, restored }: Greeting,
  ): Promise<Cut> {
    const store = this.#store;
    let cursor: string | null = null;
    do {
      const page: ResponseOf<'all'> = await calls.call('all', { cursor });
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
    for (const page of store.mergePages()) await calls.call('merge', page);
    await calls.call('resume', {
      home: merged,
      facade,
      runs: store.runs(),
      salt: toBase64(store.salt()),
    });
    await store.resumed(runs, guard);
    return merged;
  }

  /** One page of the Facade's log. */
  async #take(calls: LinkCalls, guard: Guard, goal: Goal): Promise<void> {
    const after = this.#store.processed();
    const rejected = this.#store.unreported();
    // Every need that came before this call is answered by it.
    const needs = this.#needs.last;
    this.#isWoken = false;
    const page = await calls.call('changes', {
      after,
      rejected,
      seenTo: this.#seenTo,
    });
    await this.#store.reported(rejected, guard);
    await this.#store.apply(page, after, guard);
    guard();
    this.#noteUses(page);
    this.#askSeen = Math.max(this.#askSeen, page.ask);
    const isAll = page.through === page.head;
    // Asking again confirms what came, and says which of it Home refused.
    this.#isLeft = !isAll || page.entries.length > 0;
    goal.noteTaken(after, page);
    if (!isAll) return;
    this.#needs.settle(needs);
    this.#needsAnswered = needs;
  }

  /** Without a call of its own: the next one confirms it. If that never comes, the Facade says it again. */
  #noteUses({ seen, seenTo, time }: ResponseOf<'changes'>): void {
    if (this.#store.noteUsesAway(seen, time)) this.#seenTo = seenTo;
  }

  /** One page of this log, if there is something in it or the Facade waits for an answer. */
  async #send(calls: LinkCalls, guard: Guard, goal: Goal): Promise<void> {
    let refused = 0;
    while (this.#isUnsent || this.#askSeen > this.#askAnswered) {
      guard();
      // Read first: the answer needs a `head` from after the question.
      const answers = this.#askSeen;
      const after = this.#peerHas;
      const page = this.#store.outgoing(after);
      if (page === 'full-needed') throw new StartAgain();
      try {
        const { processed } = await calls.call('push', {
          ...page,
          after,
          answers,
        });
        this.#peerHas = processed;
      } catch (error) {
        if (!(error instanceof LinkError) || error.code !== 'wrong_cut') {
          throw error;
        }
        if (error.processed === undefined || ++refused > MAX_WRONG_CUTS) {
          throw this.#noSense(error);
        }
        this.#peerHas = error.processed;
        continue;
      }
      await this.#store.confirm(this.#peerHas, guard);
      if (page.through === page.head) this.#askAnswered = answers;
      break;
    }
    goal.noteSent(this.#peerHas);
  }

  /** The Facade has everything from before this visit. What waits now is newer. */
  #noteSent(begun: number): void {
    const { waitingSince } = this.#status;
    if (waitingSince === null) return;
    const now = this.#isUnsent ? Math.max(waitingSince, begun) : null;
    if (now !== waitingSince) this.#set({ waitingSince: now });
  }

  get #isUnsent(): boolean {
    return this.#store.head() !== this.#peerHas;
  }

  /** What is still wrong when everything works. */
  get #standing(): LinkProblem | null {
    return this.#hadFalseMarks ? 'false-marks' : null;
  }
}
