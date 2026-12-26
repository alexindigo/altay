// A new pairing gets a new HTTPS key, and what an old Facade had ends (Home-Facade API, 8.6 and 10.4, amendment 23).
// Every step is on disk before the next one, and all of them can be repeated, so a restart goes on where this stopped.
import type { Id } from '#altay/contract/ids.ts';
import { Refusal } from '#altay/admin/refusal.ts';
import { Alarm, realTiming, type Timing } from '#altay/link/timing.ts';
import { lifetime } from '#altay/net/acme/chain.ts';
import { failureDelay, pauseAfter } from '#altay/net/acme/policy.ts';
import { AcmeProblem } from '#altay/net/acme/wire.ts';
import type { Credential } from '#altay/net/certificate.ts';
import type { PutTlsRequest } from '#altay/net/link-calls.ts';
import type {
  HomeCertificate,
  StoredHomeCertificate,
} from '#altay/store/link/keep.ts';
import { kindOf, type Log } from './log.ts';

/** `wanted` has a key that no Facade had before. What is served stays. */
export function atPairing(
  state: HomeCertificate,
  wanted: PutTlsRequest,
): HomeCertificate {
  return { ...state, wanted };
}

/**
 * The key of the old Facade is never sent again. `exposed`: the collections whose keys somebody may have read there, or
 * `null` when nobody had access to it. Then the certificate stays valid, because phones at home still need it.
 */
export function atUnpairing(
  state: HomeCertificate,
  exposed: readonly Id[] | null,
): HomeCertificate {
  const { wanted, served } = state;
  const next = { ...state, wanted: null };
  if (exposed === null) return next;
  // Until the first certificate of a new Facade, Home serves the one of the Facade before, which had another key.
  const isTheirs = served !== null && served.key === wanted?.key;
  return {
    ...next,
    revoke: isTheirs ? withCertificate(state.revoke, served) : state.revoke,
    exposed: [...new Set([...state.exposed, ...exposed])],
  };
}

/** `found` is served now. The one before is of no use any more if it had another key. */
export function withChain(
  state: HomeCertificate,
  found: Credential,
): HomeCertificate {
  const { served, revoke } = state;
  // To revoke a certificate ends its key, and a renewed one has the same key.
  const isReplaced = served !== null && served.key !== found.key;
  return {
    ...state,
    served: found,
    revoke: isReplaced ? withCertificate(revoke, served) : revoke,
  };
}

function withCertificate(
  all: readonly Credential[],
  one: Credential,
): Credential[] {
  return [...all.filter(({ cert }) => cert !== one.cert), one];
}

export type KeyChangeOptions = {
  stored: Pick<StoredHomeCertificate, 'read' | 'change'>;
  /** Gives a collection a new key. Throws `not_found` when there is no such collection. */
  replaceKey: (collection: Id) => Promise<void>;
  /** Returns when the authority has confirmed it, also when it was revoked before. */
  revoke: (credential: Credential, signal: AbortSignal) => Promise<void>;
  log: Log;
  timing?: Timing;
};

/** Finding out what there is to do can fail too. */
const READING = 'reading';

type Task = { id: string; event: string; work: () => Promise<void> };

/** Does what the state says is still to do, and tries again until everything has worked. */
export class KeyChange implements AsyncDisposable {
  readonly #options: KeyChangeOptions;
  readonly #timing: Timing;
  readonly #alarm = new Alarm();
  readonly #stop = new AbortController();
  /** By task. A restart forgets this and tries at once. */
  readonly #failed = new Map<
    string,
    { times: number; at: number; pause: number }
  >();
  #running: Promise<void> | null = null;

  constructor(options: KeyChangeOptions) {
    this.#options = options;
    this.#timing = options.timing ?? realTiming;
  }

  /** What an earlier run has left goes on at once. */
  start(): void {
    this.#running ??= this.#run();
  }

  /** There is something new to do. */
  wake(): void {
    this.#alarm.ring();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#stop.abort();
    await this.#running;
  }

  async #run(): Promise<void> {
    const { signal } = this.#stop;
    while (!signal.aborted) {
      await this.#doAll();
      await this.#alarm.wait(this.#untilNext(), this.#timing, signal);
    }
  }

  /** Each on its own: one that fails or has to wait does not hold up the others. */
  async #doAll(): Promise<void> {
    let tasks: Task[];
    try {
      tasks = this.#tasks();
      this.#failed.delete(READING);
    } catch (error) {
      return this.#noteFailure(READING, 'key-change-failed', error);
    }
    for (const { id, event, work } of tasks) {
      if (this.#stop.signal.aborted) return;
      if (this.#waitOf(id) > 0) continue;
      try {
        await work();
        this.#failed.delete(id);
      } catch (error) {
        if (this.#stop.signal.aborted) return;
        this.#noteFailure(id, event, error);
      }
    }
  }

  #noteFailure(id: string, event: string, error: unknown): void {
    this.#options.log.warning(event, kindOf(error));
    const times = (this.#failed.get(id)?.times ?? 0) + 1;
    const at = this.#timing.now();
    this.#failed.set(id, { times, at, pause: pauseFor(error, times, at) });
  }

  #tasks(): Task[] {
    const { exposed, revoke } = this.#options.stored.read();
    return [
      ...exposed.map((id) => ({
        id,
        event: 'key-not-replaced',
        work: () => this.#replaceKey(id),
      })),
      ...revoke.map((one) => ({
        id: one.cert,
        event: 'certificate-not-revoked',
        work: () => this.#revoke(one),
      })),
    ];
  }

  /** How long this one still has to wait after it failed. */
  #waitOf(id: string): number {
    const failure = this.#failed.get(id);
    if (failure === undefined) return 0;
    const passed = this.#timing.now() - failure.at;
    // The clock was set back, so nobody knows.
    return passed < 0 ? 0 : failure.pause - passed;
  }

  /** `null` when nothing is left. */
  #untilNext(): number | null {
    const waits = [...this.#failed.keys()].map((id) => this.#waitOf(id));
    return waits.length === 0 ? null : Math.max(0, Math.min(...waits));
  }

  async #replaceKey(id: Id): Promise<void> {
    const { stored, replaceKey } = this.#options;
    try {
      await replaceKey(id);
    } catch (error) {
      const isGone = error instanceof Refusal && error.code === 'not_found';
      if (!isGone) throw error;
    }
    stored.change((state) => ({
      ...state,
      exposed: state.exposed.filter((other) => other !== id),
    }));
  }

  async #revoke(credential: Credential): Promise<void> {
    const { stored, revoke, log } = this.#options;
    // One that has ended is worth nothing, and an authority does not revoke it.
    if (lifetime(credential.cert).to > this.#timing.now()) {
      await revoke(credential, this.#stop.signal);
      log.info('certificate-revoked');
    }
    stored.change((state) => ({
      ...state,
      revoke: state.revoke.filter(({ cert }) => cert !== credential.cert),
    }));
  }
}

function pauseFor(problem: unknown, failures: number, now: number): number {
  if (!(problem instanceof AcmeProblem)) return failureDelay(failures);
  const { retryAt, waitUntil } = pauseAfter(problem, failures, now);
  return Math.max(retryAt, waitUntil ?? 0) - now;
}
