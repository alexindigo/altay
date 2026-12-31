// The certificate that apps get at home. Home makes the key, the Facade gets the chain for it, and both serve the
// same (Home-Facade API, 8.6). Certificate files of the operator come first.
import { rootCertificates } from 'node:tls';
import type { Certificate } from '#altay/admin/types.ts';
import type { LinkCalls } from '#altay/net/link-client.ts';
import {
  type ChainProblem,
  chainProblem,
  leadsTo,
  lifetime,
} from '#altay/net/acme/chain.ts';
import {
  createPrivateKeyPem,
  type Credential,
} from '#altay/net/certificate.ts';
import { homeCredential } from '#altay/net/home-certificate.ts';
import type { PutTlsRequest, TlsStatus } from '#altay/net/link-calls.ts';
import type { StoredHomeCertificate } from '#altay/store/link/keep.ts';
import { type CertificateFiles, validUntil } from './certificate-files.ts';
import { withChain } from './key-change.ts';

/** While the Facade is getting one, somebody may be waiting for it. */
export const SOON_MS = 5_000;

/**
 * In how many milliseconds Home should ask again, or `null` when the next usual visit is soon enough. After a failure it
 * comes when the Facade has tried again, unless it has one already and this is only a renewal.
 */
export function askAgain(
  { state, nextTry }: Pick<TlsStatus, 'state' | 'nextTry'>,
  hasOne: boolean,
): number | null {
  if (state === 'none' || state === 'pending') return SOON_MS;
  if (state !== 'failed' || hasOne || nextTry === null) return null;
  return nextTry + SOON_MS;
}

export type CertificateAtHomeOptions = {
  stored: Pick<StoredHomeCertificate, 'read' | 'change'>;
  files: CertificateFiles | null;
  /** The public name. Without one there is nothing to ask for. */
  name: string;
  /** Told when another one has taken the place of the one of an earlier Facade. */
  onReplaced?: () => void;
  /** The authorities that a good certificate comes from, as PEM. Otherwise those that the system knows. */
  roots?: () => readonly string[];
  /** Told when nobody can say which authorities there are. Then no certificate counts as a good one. */
  report?: (error: unknown) => void;
  now?: () => number;
};

export type Unusable = 'no-certificate' | ChainProblem;

export class CertificateAtHome {
  readonly #options: CertificateAtHomeOptions;
  readonly #now: () => number;
  readonly #roots: readonly string[];
  /** What the Facade said last. */
  #status: TlsStatus | null = null;
  /** Why Home does not take the one that is ready there. */
  #problem: 'unusable' | 'untrusted' | null = null;
  #serve: (credential: Credential) => void = () => {};

  constructor(options: CertificateAtHomeOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#roots = readRoots(options);
  }

  /** What to serve now. */
  get credential(): Credential | null {
    const { files, stored } = this.#options;
    return files?.credential ?? stored.read().served;
  }

  /** The same, if an app accepts it now. */
  get usable(): Credential | null {
    return this.unusable === null ? this.credential : null;
  }

  /** Why no app accepts it now: it has to be for this name, not over, and each certificate signed by the next one. */
  get unusable(): Unusable | null {
    const { credential } = this;
    if (credential === null) return 'no-certificate';
    const { cert, key } = credential;
    return chainProblem(cert, this.#options.name, key, this.#now());
  }

  /**
   * Until when others trust it, as far as Home can tell. `null`: nobody accepts it, or the system does not know its
   * authority. If nobody can say which authorities there are, nothing is held against it.
   */
  get verifiedUntil(): number | null {
    const { usable } = this;
    if (usable === null) return null;
    const { cert } = usable;
    const isKnown = this.#roots.length === 0 ||
      leadsTo(cert, this.#roots, this.#now());
    return isKnown ? lifetime(cert).to : null;
  }

  /** `serve` is told about every new one from now on. */
  onChange(serve: (credential: Credential) => void): void {
    this.#serve = serve;
    this.#options.files?.watch(serve);
  }

  /** For the web pages. */
  view(isPaired: boolean): Certificate {
    const { files, stored, name } = this.#options;
    if (files !== null) {
      const until = validUntil(files.credential);
      return until > this.#now()
        ? { state: 'ready', validUntil: until, source: 'files' }
        : { state: 'failed', source: 'files', reason: null, validUntil: null };
    }
    const { served } = stored.read();
    const end = served === null ? 0 : lifetime(served.cert).to;
    const until = end > this.#now() ? end : null;
    if (
      isPaired && (this.#status?.state === 'failed' || this.#problem !== null)
    ) {
      const reason = this.#problem ?? this.#status!.error;
      return { state: 'failed', source: 'server', reason, validUntil: until };
    }
    if (until !== null) {
      return { state: 'ready', validUntil: until, source: 'server' };
    }
    return { state: isPaired && name !== '' ? 'waiting' : 'none' };
  }

  /**
   * Part of each visit: tells the Facade what is wanted, and takes what it has. Returns in how many milliseconds to ask
   * again, or `null` when the next visit is soon enough: also for the news that a renewal has failed, because the
   * certificate from before still works.
   */
  async ask(link: Pick<LinkCalls, 'call'>): Promise<number | null> {
    if (this.#options.name === '') return null;
    const wanted = await this.#wanted();
    // Repeating it changes nothing, and after a restore the Facade may have another one.
    await link.call('putTls', wanted);
    const status = await link.call('getTls', {});
    this.#status = status;
    this.#take(status, wanted);
    return askAgain(status, this.#hasOne(wanted));
  }

  /** Does Home serve what it asks for, and does it work? One from the pairing before only fills the gap. */
  #hasOne({ key }: PutTlsRequest): boolean {
    const { usable } = this;
    return usable !== null &&
      (this.#options.files !== null || usable.key === key);
  }

  /** The Facade is gone, and what it said too. Its last chain works until it ends. */
  forget(): void {
    this.#status = null;
    this.#problem = null;
  }

  /** What a new Facade is asked for. Its key was never used before. */
  async newRequest(): Promise<PutTlsRequest> {
    return {
      name: this.#options.name,
      key: await createPrivateKeyPem(),
      mode: 'production',
    };
  }

  async #wanted(): Promise<PutTlsRequest> {
    const { stored, name } = this.#options;
    const { wanted } = stored.read();
    if (wanted?.name === name) return wanted;
    const made = wanted === null
      ? await this.newRequest()
      : { ...wanted, name };
    // The key is on disk before the Facade has it.
    stored.change((state) => ({ ...state, wanted: made }));
    return made;
  }

  #take(status: TlsStatus, wanted: PutTlsRequest): void {
    const { stored, files, onReplaced } = this.#options;
    const { served } = stored.read();
    const found = homeCredential(status, [wanted.key]);
    const problem = this.#problemWith(found, served, wanted.name);
    // While it gets a new one, the Facade can still have one for the name or the key before.
    this.#problem = status.state === 'ready' ? problem : null;
    // The one that is served stays, or none: phones must be able to use what takes its place.
    if (found === null || problem !== null) return;
    if (found.cert === served?.cert) return;
    const isReplaced = served !== null && served.key !== found.key;
    // Nothing is revoked before this is served.
    if (files === null) this.#serve(found);
    stored.change((state) => withChain(state, found));
    if (isReplaced) onReplaced?.();
  }

  /**
   * A Facade that somebody controls has the key, and can sign a certificate itself. So one that the system trusts gives
   * way only to another such one (amendment 30). If there is none, for example because the list of the system is old, any
   * usable one is better than nothing.
   */
  #problemWith(
    found: Credential | null,
    served: Credential | null,
    name: string,
  ): 'unusable' | 'untrusted' | null {
    const now = this.#now();
    const isTrusted = ({ cert }: Credential) => leadsTo(cert, this.#roots, now);
    if (found === null || !isUsable(found, name, now)) return 'unusable';
    if (served === null || found.cert === served.cert) return null;
    const isGood = isUsable(served, name, now) && isTrusted(served);
    return isGood && !isTrusted(found) ? 'untrusted' : null;
  }
}

/** At the start, so that something wrong with it is known then, and not when the first certificate is renewed. */
function readRoots(
  { roots = () => rootCertificates, report }: CertificateAtHomeOptions,
): readonly string[] {
  try {
    return [...roots()];
  } catch (error) {
    report?.(error);
    return [];
  }
}

function isUsable(
  { cert, key }: Credential,
  name: string,
  now: number,
): boolean {
  return chainProblem(cert, name, key, now) === null;
}
