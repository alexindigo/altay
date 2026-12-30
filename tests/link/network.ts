// The way between Home and Facade, with the session rule of `src/net/link-server.ts`. Requests and answers can
// come late, twice, in another order or never. An answer only counts for a call that Home still waits for.
import type { Position } from '#altay/contract/ids.ts';
import type { Revision, State } from '#altay/contract/revision.ts';
import { newId } from '#altay/crypto/ids.ts';
import type { LinkTransport } from '#altay/link/home.ts';
import type { FacadeHandlers } from '#altay/link/facade.ts';
import type { Timing } from '#altay/link/timing.ts';
import type {
  AllPage,
  CallName,
  ChangesResponse,
  HelloResponse,
} from '#altay/net/link-calls.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';

export class SimTime {
  /** What the clock says. */
  now: number;
  /** How far somebody has put the clock forward, or back. */
  #jumped = 0;
  readonly #timers = new Set<{ at: number; fire: () => void }>();

  constructor(start: number) {
    this.now = start;
  }

  readonly timing: Timing = {
    now: () => this.now,
    steady: () => this.now - this.#jumped,
    wait: (ms, signal) =>
      new Promise((resolve) => {
        if (signal.aborted) return resolve();
        const fire = () => {
          this.#timers.delete(timer);
          signal.removeEventListener('abort', fire);
          resolve();
        };
        const timer = { at: this.now + ms, fire };
        this.#timers.add(timer);
        signal.addEventListener('abort', fire, { once: true });
      }),
  };

  /** The clock is set to another time. What waits goes on as before. */
  jump(ms: number): void {
    this.now += ms;
    this.#jumped += ms;
    for (const timer of this.#timers) timer.at += ms;
  }

  advance(ms: number): void {
    this.now += ms;
    for (const { at, fire } of [...this.#timers]) if (at <= this.now) fire();
  }
}

type Name = Exclude<CallName, 'getTls' | 'putTls'>;
type Outcome = { value: unknown } | { error: unknown };

export type Envelope =
  & { id: number; name: Name }
  & (
    | { to: 'facade'; session: string | null; request: unknown }
    | { to: 'home'; outcome: Outcome }
  );

type Pending = {
  name: Name;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

/** What the network needs to know about the world. */
export type Watch = {
  /** Home cannot verify this revision (9). Changing it on the way has the same effect. */
  isInvalid(rev: Position): boolean;
  /** What somebody who controls the Facade makes of its answer to `hello`, and of the pages of `all`. */
  lieInHello(answer: HelloResponse): HelloResponse;
  lieInAll(page: AllPage, isFirst: boolean): void;
  lieInChanges(page: ChangesResponse): void;
  note(text: string): void;
};

export class SimNetwork {
  queue: Envelope[] = [];
  up = false;
  /** How often Home began a full exchange. */
  fullExchanges = 0;
  /** The next one is a full exchange, though nothing asks for it. */
  forceFull = false;
  readonly #watch: Watch;
  readonly #pending = new Map<number, Pending>();
  /** Calls that a handler of the Facade works on, or holds open. */
  readonly #atFacade = new Set<number>();
  #handlers: FacadeHandlers | null = null;
  #session: { id: string; stop: AbortController } | null = null;
  #lastId = 0;

  constructor(watch: Watch) {
    this.#watch = watch;
  }

  /** What the Facade answers with, after its process started. */
  connectFacade(handlers: FacadeHandlers): void {
    this.endSession();
    this.#atFacade.clear();
    this.#handlers = handlers;
  }

  endSession(): void {
    this.#session?.stop.abort();
    this.#session = null;
  }

  /** For one process of Home. */
  transport(): LinkTransport {
    let session: string | null = null;
    let isVisiting = false;
    return {
      visit: async (work, signal) => {
        if (isVisiting) throw new Error('two visits at a time');
        if (!this.up || signal?.aborted) throw new LinkFailure('unreachable');
        isVisiting = true;
        let isCalling = false;
        const send = async (...parts: Parameters<SimNetwork['send']>) => {
          if (isCalling) throw new Error('two calls at a time');
          isCalling = true;
          try {
            return await this.send(...parts);
          } finally {
            isCalling = false;
          }
        };
        try {
          return await work({
            hello: async (state: State) => {
              const answer = await send('hello', null, state, signal);
              session = (answer as HelloResponse).session;
              return answer as HelloResponse;
            },
            call: (name, request) =>
              // deno-lint-ignore no-explicit-any
              send(name as Name, session, request, signal) as Promise<any>,
          });
        } finally {
          isVisiting = false;
        }
      },
    };
  }

  send(
    name: Name,
    session: string | null,
    request: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.up || signal?.aborted) {
      return Promise.reject(new LinkFailure('unreachable'));
    }
    const id = ++this.#lastId;
    if (name === 'all' && (request as { cursor: unknown }).cursor === null) {
      this.fullExchanges++;
      this.#watch.note('    full exchange');
    }
    this.queue.push({
      id,
      name,
      to: 'facade',
      session,
      request: structuredClone(request),
    });
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { name, resolve, reject });
      signal?.addEventListener('abort', () => {
        if (this.#pending.delete(id)) reject(new LinkFailure('unreachable'));
      }, { once: true });
    });
  }

  /** The connection is gone, or Home gives up waiting. */
  abandon(): void {
    for (const [id, { reject }] of [...this.#pending]) {
      this.#pending.delete(id);
      reject(new LinkFailure('unreachable'));
    }
  }

  /** The names of the calls that Home waits for. */
  waiting(): Name[] {
    return [...this.#pending.values()].map(({ name }) => name);
  }

  /** Nobody waits for anything, and nothing is on its way. */
  isQuiet(): boolean {
    return this.queue.length === 0 && this.#pending.size === 0;
  }

  /** Home waits for something that was lost. */
  isStuck(): boolean {
    return this.queue.length === 0 &&
      [...this.#pending.keys()].some((id) => !this.#atFacade.has(id));
  }

  take(index: number): Envelope | undefined {
    return this.queue.splice(index % Math.max(1, this.queue.length), 1)[0];
  }

  deliver(envelope: Envelope): void {
    if (envelope.to === 'facade') void this.#atHandler(envelope);
    else this.#atHome(envelope);
  }

  #atHome({ id, outcome }: Envelope & { to: 'home' }): void {
    const call = this.#pending.get(id);
    if (call === undefined) return;
    this.#pending.delete(id);
    if ('error' in outcome) call.reject(outcome.error);
    else call.resolve(outcome.value);
  }

  async #atHandler(envelope: Envelope & { to: 'facade' }): Promise<void> {
    const { id, name } = envelope;
    const handlers = this.#handlers;
    if (handlers === null) return;
    this.#atFacade.add(id);
    let outcome: Outcome;
    try {
      outcome = { value: await this.#run(handlers, envelope) };
    } catch (error) {
      outcome = { error };
    }
    // Nothing comes from a process that has ended.
    if (this.#handlers !== handlers) return;
    this.#atFacade.delete(id);
    this.queue.push({ id, name, to: 'home', outcome });
  }

  async #run(
    handlers: FacadeHandlers,
    { name, session, request }: Envelope & { to: 'facade' },
  ): Promise<unknown> {
    if (name === 'hello') {
      this.endSession();
      this.#session = { id: newId(), stop: new AbortController() };
    }
    const own = this.#session;
    if (own === null || name !== 'hello' && own.id !== session) {
      throw new LinkError('hello_needed');
    }
    const current = () => this.#session === own;
    const call = { signal: own.stop.signal, current };
    // deno-lint-ignore no-explicit-any
    const handler = handlers[name] as any;
    let value: unknown;
    try {
      value = structuredClone(await handler(structuredClone(request), call));
    } catch (error) {
      throw current() ? error : new LinkError('hello_needed');
    }
    if (!current()) throw new LinkError('hello_needed');
    if (name === 'hello') {
      const answer = value as HelloResponse;
      const filled = answer.filled && !this.forceFull;
      this.forceFull = false;
      return this.#watch.lieInHello({ ...answer, filled, session: own.id });
    }
    if (name === 'changes') {
      for (const entry of (value as ChangesResponse).entries) {
        if ('revision' in entry) this.#spoil(entry.revision);
      }
      this.#watch.lieInChanges(value as ChangesResponse);
    }
    if (name === 'all') {
      const { revisions, refused } = value as AllPage;
      const { cursor } = request as { cursor: string | null };
      this.#watch.lieInAll(value as AllPage, cursor === null);
      for (const one of revisions) this.#spoil(one);
      for (const { revision } of refused) this.#spoil(revision);
    }
    return value;
  }

  #spoil = (revision: Revision): void => {
    if (this.#watch.isInvalid(revision.rev)) revision.time++;
  };
}

export function describe({ to, name, ...rest }: Envelope): string {
  const data = 'request' in rest
    ? rest.request
    : 'error' in rest.outcome
    ? { error: (rest.outcome.error as Error).message }
    : rest.outcome.value;
  return `${to === 'facade' ? 'request' : 'response'} ${name} ` +
    JSON.stringify(
      data,
      (key, value) =>
        key === 'sealed' || key === 'keyring' || key === 'runs' ||
          key === 'peerRuns' || key === 'verifier'
          ? undefined
          : value,
    );
}
