// The Facade's certificate for apps: what Home asked for, what is served, and when to renew.
// See section 8.6 of the Home-Facade API.
import { chainPin, lifetime } from './acme/chain.ts';
import { obtainChain, OrderEnded, type OrderOptions } from './acme/order.ts';
import { pauseAfter, renewAt } from './acme/policy.ts';
import { AcmeProblem, AcmeWire, createSigner } from './acme/wire.ts';
import {
  createPrivateKeyPem,
  type Credential,
  readPrivateKey,
} from './certificate.ts';
import type { Answer, Challenges } from './challenge-server.ts';
import type { PutTlsRequest, TlsMode, TlsStatus } from './link-calls.ts';
import { LinkError } from './link-error.ts';

export const DIRECTORIES: Record<TlsMode, string> = {
  production: 'https://acme-v02.api.letsencrypt.org/directory',
  staging: 'https://acme-staging-v02.api.letsencrypt.org/directory',
};
/** The clock can jump, so no wait is longer. */
const LONGEST_SLEEP = 60 * 60_000;

export type CertificateState = {
  wanted: PutTlsRequest | null;
  /** The last good certificate. It is served until a new one is valid. */
  served: (PutTlsRequest & { chain: string }) | null;
  accounts: Partial<Record<TlsMode, { key: string; url: string | null }>>;
  /** An order for `wanted` that is not finished, and the answer to the authority's question about it. */
  order: { url: string; answer: Answer | null } | null;
  failures: number;
  error: string | null;
  /** No attempt for `wanted` before this time. */
  retryAt: number;
  /** The authority wants no request before this time. A new `wanted` does not change it. */
  waitUntil: Partial<Record<TlsMode, number>>;
};

export const noCertificate = (): CertificateState => ({
  wanted: null,
  served: null,
  accounts: {},
  order: null,
  failures: 0,
  error: null,
  retryAt: 0,
  waitUntil: {},
});

/** Holds private keys. `write` returns when the state is on disk. */
export interface CertificateStore {
  read(): CertificateState;
  write(state: CertificateState): void;
}

const sameRequest = (a: PutTlsRequest | null, b: PutTlsRequest | null) =>
  a?.name === b?.name && a?.key === b?.key && a?.mode === b?.mode;

/** When to ask the authority next, or `null` for never. */
export function nextAttempt(state: CertificateState): number | null {
  const { wanted, served } = state;
  if (!wanted) return null;
  let due = 0;
  if (served && sameRequest(wanted, served)) {
    const { from, to } = lifetime(served.chain);
    due = renewAt(from, to);
  }
  return Math.max(due, state.retryAt, state.waitUntil[wanted.mode] ?? 0);
}

/** How long until the next attempt after a failure. `null`: nothing has failed. */
export function nextTry(state: CertificateState, now: number): number | null {
  const at = state.error === null ? null : nextAttempt(state);
  return at === null ? null : Math.max(0, Math.round(at - now));
}

export function tlsStatus(state: CertificateState, now: number): TlsStatus {
  const { wanted, served, error } = state;
  return {
    state: !wanted
      ? 'none'
      : error
      ? 'failed'
      : served && sameRequest(wanted, served)
      ? 'ready'
      : 'pending',
    name: wanted?.name ?? null,
    chain: served?.chain ?? null,
    keyPin: served && chainPin(served.chain),
    notAfter: served && lifetime(served.chain).to,
    error,
    nextTry: nextTry(state, now),
  };
}

/** The state after a failed attempt. */
export function afterFailure(
  state: CertificateState,
  problem: AcmeProblem,
  now: number,
): CertificateState {
  const mode = state.wanted!.mode;
  const failures = state.failures + 1;
  const { retryAt, waitUntil } = pauseAfter(problem, failures, now);
  const account = state.accounts[mode];
  const lost = problem.code === 'accountDoesNotExist';
  return {
    ...state,
    failures,
    retryAt,
    error: problem.code,
    order: lost || problem instanceof OrderEnded ? null : state.order,
    accounts: lost && account
      ? { ...state.accounts, [mode]: { ...account, url: null } }
      : state.accounts,
    waitUntil: waitUntil === null
      ? state.waitUntil
      : { ...state.waitUntil, [mode]: waitUntil },
  };
}

/** The same answer again keeps its end, so that asking often does not keep it for ever. */
export function withAnswer(
  order: CertificateState['order'],
  answer: Answer | null | undefined,
): CertificateState['order'] {
  if (!order || answer === undefined) return order;
  const known = order.answer;
  return answer && known?.authorization === answer.authorization
    ? {
      ...order,
      answer: { ...answer, until: Math.min(known.until, answer.until) },
    }
    : { ...order, answer };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export type CertificateFailure = {
  /** As in the status. */
  code: string;
  /** Until when the certificate that is served still works. `null`: there is none, or it has ended. */
  validUntil: number | null;
  /** What was thrown, if it was nothing that the authority said. */
  cause?: unknown;
};

export type PublicCertificateOptions = {
  store: CertificateStore;
  challenges: Challenges;
  /** Told about every new certificate, and once about the one from before a restart. */
  onChange(credential: Credential): void;
  /**
   * Told why there is no new certificate, for each reason once until there is one or something else is wanted, and not at
   * every attempt. Also once about a failure from before a restart.
   */
  onFailure?: (failure: CertificateFailure) => void;
  /** Told when the store or `onChange` has failed. */
  report?: (error: unknown) => void;
  directories?: Record<TlsMode, string>;
  roots?: string[];
  now?: () => number;
  /** Returns early, without an error, when the signal is aborted. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export class PublicCertificate {
  readonly #options: PublicCertificateOptions;
  readonly #now: () => number;
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly #closed = new AbortController();
  /** Aborted when `wanted` changes: an attempt for the old one is of no use. */
  #changed = new AbortController();
  #loop: Promise<void> | null = null;
  #step: Promise<number | null> | null = null;
  /** The chain that `onChange` has taken. */
  #handedOver: string | null = null;
  /** The reasons that `onFailure` has heard since the last success. */
  readonly #told = new Set<string>();

  constructor(options: PublicCertificateOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? sleep;
  }

  /** Port 80 follows the state: an answer is given exactly as long as its order is kept. */
  #write(state: CertificateState): void {
    this.#options.store.write(state);
    this.#answer(state);
  }

  #answer({ wanted, order }: CertificateState): void {
    this.#options.challenges.show(wanted?.name ?? '', order?.answer ?? null);
  }

  /** `PUT tls`. The same request again changes nothing, so it cannot shorten a wait. */
  put(request: PutTlsRequest): void {
    if (!readPrivateKey(request.key)) throw new LinkError('bad_request');
    const { store } = this.#options;
    const state = store.read();
    if (sameRequest(state.wanted, request)) return;
    const { name, key, mode } = request;
    this.#write({
      ...state,
      wanted: { name, key, mode },
      order: null,
      failures: 0,
      error: null,
      retryAt: 0,
    });
    this.#changed.abort();
    this.#changed = new AbortController();
  }

  /** `GET tls`. */
  status(): TlsStatus {
    return tlsStatus(this.#options.store.read(), this.#now());
  }

  /** What to serve now. */
  credential(): Credential | null {
    const { served } = this.#options.store.read();
    return served && { cert: served.chain, key: served.key };
  }

  /**
   * Asks the authority if it is time, and returns when to call again. A call during another one shares
   * its result: two attempts at once would mix up their accounts and orders.
   */
  step(): Promise<number | null> {
    return this.#step ??= this.#runStep().finally(() => this.#step = null);
  }

  /** Also after a restart or after `onChange` has failed. */
  #handOver(): void {
    const credential = this.credential();
    if (!credential || credential.cert === this.#handedOver) return;
    this.#options.onChange(credential);
    this.#handedOver = credential.cert;
  }

  /** By what is stored, so also after a restart. */
  #tell(cause?: unknown): void {
    const { error, served } = this.#options.store.read();
    if (error === null) return this.#told.clear();
    if (this.#told.has(error)) return;
    this.#told.add(error);
    const end = served === null ? 0 : lifetime(served.chain).to;
    const validUntil = end > this.#now() ? end : null;
    this.#options.onFailure?.({ code: error, validUntil, cause });
  }

  async #runStep(): Promise<number | null> {
    const { store } = this.#options;
    this.#handOver();
    this.#tell();
    this.#answer(store.read());
    const { wanted } = store.read();
    const due = nextAttempt(store.read());
    if (!wanted || due === null || due > this.#now()) return due;
    const signal = AbortSignal.any([
      this.#closed.signal,
      this.#changed.signal,
    ]);
    try {
      const chain = await this.#attempt(wanted, signal);
      signal.throwIfAborted();
      this.#write({
        ...store.read(),
        served: { ...wanted, chain },
        order: null,
        failures: 0,
        error: null,
        retryAt: 0,
      });
    } catch (error) {
      // Not a failure: there is something new to ask for, or the Facade stops.
      if (!signal.aborted) {
        const problem = error instanceof AcmeProblem
          ? error
          : new AcmeProblem('internal');
        this.#write(afterFailure(store.read(), problem, this.#now()));
        this.#tell(problem === error ? undefined : error);
      }
      return nextAttempt(store.read());
    }
    this.#tell();
    this.#handOver();
    return nextAttempt(store.read());
  }

  async #attempt(wanted: PutTlsRequest, signal: AbortSignal): Promise<string> {
    const { store, directories = DIRECTORIES, roots } = this.#options;
    const { mode, name, key } = wanted;
    const account = store.read().accounts[mode] ??
      { key: await createPrivateKeyPem(), url: null };
    const save: OrderOptions['save'] = (change) => {
      signal.throwIfAborted();
      const state = store.read();
      if (change.answer === null && !state.order?.answer) return;
      const url = change.account ?? state.accounts[mode]?.url ?? null;
      this.#write({
        ...state,
        accounts: { ...state.accounts, [mode]: { key: account.key, url } },
        order: change.order === undefined
          ? withAnswer(state.order, change.answer)
          : { url: change.order, answer: null },
      });
    };
    save({}); // The account key is on disk before the authority hears of it.
    const wire = new AcmeWire(directories[mode], roots);
    try {
      return await obtainChain({
        wire,
        signer: await createSigner(account.key),
        name,
        key,
        account: account.url,
        order: store.read().order?.url ?? null,
        save,
        now: this.#now,
        sleep: this.#sleep,
        signal,
      });
    } finally {
      wire.close();
    }
  }

  start(): void {
    this.#loop ??= (async () => {
      while (!this.#closed.signal.aborted) {
        const changed = this.#changed.signal;
        let next: number | null = null;
        try {
          next = await this.step();
        } catch (error) {
          this.#options.report?.(error); // The store failed. Try again later.
        }
        const wait = next === null
          ? LONGEST_SLEEP
          : Math.min(LONGEST_SLEEP, Math.max(1000, next - this.#now()));
        await this.#sleep(
          wait,
          AbortSignal.any([this.#closed.signal, changed]),
        );
      }
    })();
  }

  async close(): Promise<void> {
    this.#closed.abort();
    await this.#loop;
    await this.#step?.catch(() => {}); // Its caller hears of it.
    this.#options.challenges.show('', null);
  }
}
