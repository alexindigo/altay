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

/** Does what the state says is still to do, and tries again until everything has worked. */
export class KeyChange implements AsyncDisposable {
  readonly #options: KeyChangeOptions;
  readonly #timing: Timing;
  readonly #alarm = new Alarm();
  readonly #stop = new AbortController();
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
    let failures = 0;
    while (!signal.aborted) {
      const problems = await this.#doAll();
      failures = problems.length === 0 ? 0 : failures + 1;
      const now = this.#timing.now();
      const pause = problems.length === 0 ? null : Math.max(
        ...problems.map((problem) => pauseFor(problem, failures, now)),
      );
      await this.#alarm.wait(pause, this.#timing, signal);
    }
  }

  /** One that fails does not hold up the others. Returns what went wrong. */
  async #doAll(): Promise<unknown[]> {
    const problems: unknown[] = [];
    const attempt = async (event: string, work: () => Promise<void>) => {
      if (this.#stop.signal.aborted) return;
      try {
        await work();
      } catch (error) {
        if (this.#stop.signal.aborted) return;
        problems.push(error);
        this.#options.log.warning(event, kindOf(error));
      }
    };
    const { stored } = this.#options;
    await attempt('keys-not-replaced', async () => {
      for (const id of stored.read().exposed) await this.#replaceKey(id);
    });
    let old: Credential[] = [];
    await attempt('certificate-not-revoked', () => {
      old = stored.read().revoke;
      return Promise.resolve();
    });
    for (const one of old) {
      await attempt('certificate-not-revoked', () => this.#revoke(one));
    }
    return problems;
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
