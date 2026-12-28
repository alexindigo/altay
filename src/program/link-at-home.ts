// The Facade as Home and its web pages see it: pairing, the running link, and what a full exchange has found.
import type {
  Exchange,
  Found,
  LinkStatus as View,
  PublicServer,
} from '#altay/admin/ports.ts';
import { LinkHistory } from '#altay/admin/link-minutes.ts';
import type { Certificate, LinkProblem as Shown } from '#altay/admin/types.ts';
import type { Id } from '#altay/contract/ids.ts';
import type { LinkProblem } from '#altay/link/failure.ts';
import {
  HomeLink,
  type LinkStatus,
  type LinkTransport,
} from '#altay/link/home.ts';
import { enroll, LinkClient } from '#altay/net/link-client.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import type { PairingCode } from '#altay/net/pairing-code.ts';
import { type Database, row, rows, run } from '#altay/store/database.ts';
import { ownedCollections } from '#altay/store/admin/household.ts';
import {
  changeHomeCertificate,
  linkCredential,
  pairedPeer,
  type Peer,
} from '#altay/store/link/keep.ts';
import { readExchange } from '#altay/store/link/exchange.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { readNode } from '#altay/store/log.ts';
import type { Store } from '#altay/store/store.ts';
import type { CertificateAtHome } from './certificate-at-home.ts';
import { atPairing, atUnpairing } from './key-change.ts';
import { kindOf, type Log } from './log.ts';

const AGAIN_MS = 60_000;

const SHOWN: Record<LinkProblem, Shown | null> = {
  'facade-full': 'storage-full',
  'version': 'version',
  'refused': 'refused',
  'failed': 'failed',
  'false-marks': 'false-marks',
  // The overview says it, also without a Facade.
  'home-full': null,
  // The pages show it as a paused restore.
  'unrecoverable': null,
  // The overview asks, also while Home cannot reach the Facade.
  'unexpected-rollback': null,
};

export class LinkAtHome implements PublicServer, Exchange, AsyncDisposable {
  readonly #store: Store;
  readonly #links: LinkStore;
  readonly #certificate: CertificateAtHome;
  readonly #log: Log;
  readonly #onUnpaired: () => void;
  #running: Running | null = null;
  /** Pairing, unpairing and the end, one after the other. */
  #turn: Promise<unknown> = Promise.resolve();

  /** `onUnpaired`: there may be something to do for `KeyChange`. */
  constructor(
    store: Store,
    certificate: CertificateAtHome,
    log: Log,
    onUnpaired: () => void = () => {},
  ) {
    this.#store = store;
    this.#onUnpaired = onUnpaired;
    this.#links = new LinkStore(store);
    this.#certificate = certificate;
    this.#log = log;
  }

  /** Goes on with the Facade of the last time, if there is one. */
  start(): Promise<void> {
    return this.#next(async () => {
      const peer = pairedPeer(this.#store);
      if (peer !== null) await this.#connect(peer);
    });
  }

  link(): View | null {
    return this.#running?.view() ?? null;
  }

  certificate(): Certificate {
    return this.#certificate.view(this.#running !== null);
  }

  pair(code: PairingCode): Promise<void> {
    return this.#next(async () => {
      if (this.#running !== null) throw new LinkError('paired');
      const own = await linkCredential(this.#store);
      const id = this.#store.look((db) => readNode(db).node);
      const { node, peer } = await enroll(code, own, id);
      const wanted = await this.#certificate.newRequest();
      await this.#links.pair(
        { ...peer, node },
        (db) => changeHomeCertificate(db, (state) => atPairing(state, wanted)),
      );
      this.#log.info('paired');
      await this.#connect({ ...peer, node });
    });
  }

  unpair(isExposed: boolean): Promise<void> {
    return this.#next(async () => {
      await this.#running?.close();
      this.#running = null;
      try {
        await this.#links.unpair((db) => {
          const exposed = isExposed ? ownedCollections(db) : null;
          changeHomeCertificate(db, (state) => atUnpairing(state, exposed));
        });
      } catch (error) {
        // It is still paired, so it goes on with that.
        const peer = pairedPeer(this.#store);
        if (peer !== null) await this.#connect(peer);
        throw error;
      }
      this.#certificate.forget();
      this.#log.info('unpaired');
      this.#onUnpaired();
    });
  }

  found(db: Database): Found {
    const status = this.#running?.status;
    return {
      waiting: status !== undefined && status.lastExchange === null,
      unrecoverable: status?.unrecoverable ?? [],
      asked: readExchange(db).asked,
      lostDevices: row<{ n: number }>(
        db,
        'SELECT count(*) AS n FROM lost_devices',
      )!.n,
      // Each row is an object of its own, without a prototype.
      differences: rows<Found['differences'][number]>(
        db,
        'SELECT device, collection, home, facade FROM access_differences',
      ).map((one) => ({ ...one })),
    };
  }

  async acceptLoss(collections: Id[]): Promise<void> {
    await this.#links.giveUp(collections);
    this.#running?.retry();
  }

  retry(): void {
    this.#running?.retry();
  }

  forget(db: Database): void {
    run(db, 'DELETE FROM access_differences');
    run(db, 'DELETE FROM lost_devices');
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#next(async () => {
      await this.#running?.close();
    });
  }

  async #connect(peer: Peer): Promise<void> {
    const credential = await linkCredential(this.#store);
    this.#running = new Running(
      this.#links,
      new LinkClient(peer, credential),
      this.#certificate,
      this.#log,
    );
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#turn.then(work);
    this.#turn = turn.catch(() => {});
    return turn;
  }
}

/** One pairing, from its start to its end. */
class Running {
  readonly #link: HomeLink;
  readonly #certificate: CertificateAtHome;
  readonly #log: Log;
  readonly #history = new LinkHistory();
  readonly #stop = new AbortController();
  readonly #asking: Promise<void>;
  /** Ends the pause before the next question about the certificate. */
  #wake: () => void = () => {};
  #isTrying = false;
  #last = { up: false, problem: null as LinkProblem | null };

  constructor(
    store: LinkStore,
    client: LinkTransport,
    certificate: CertificateAtHome,
    log: Log,
  ) {
    this.#certificate = certificate;
    this.#log = log;
    this.#link = new HomeLink({
      store,
      transport: this.#watched(client),
      onStatus: (status) => this.#note(status),
      report: (error) => log.error('link-failed', kindOf(error)),
    });
    this.#history.note('down', Date.now());
    this.#link.start();
    this.#asking = this.#askAgainAndAgain();
  }

  get status(): LinkStatus {
    return this.#link.status;
  }

  view(): View {
    const { up, since, lastExchange, inSync, problem, clockDifference } =
      this.status;
    return {
      state: up ? 'up' : 'down',
      since,
      retrying: !up && this.#isTrying,
      lastSync: lastExchange,
      inSync,
      problem: problem && SHOWN[problem],
      clockDifference,
      changes: this.#history.changes,
    };
  }

  retry(): void {
    this.#link.retry();
  }

  async close(): Promise<void> {
    this.#stop.abort();
    this.#wake();
    await this.#link.close();
    await this.#asking;
  }

  /** The link says when it is up, but not when it begins to try again. */
  #watched(client: LinkTransport): LinkTransport {
    const watch = async <T>(work: Promise<T>): Promise<T> => {
      try {
        return await work;
      } catch (error) {
        this.#isTrying = false;
        throw error;
      }
    };
    return {
      hello: (state, signal) => {
        this.#isTrying = true;
        return watch(client.hello(state, signal));
      },
      call: (name, request, signal) =>
        watch(client.call(name, request, signal)),
    };
  }

  #note({ up, problem }: LinkStatus): void {
    this.#history.note(up ? 'up' : 'down', Date.now());
    const last = this.#last;
    this.#last = { up, problem };
    if (up && !last.up) {
      this.#log.info('link-up');
      this.#wake();
    } else if (!up && last.up) this.#log.info('link-down');
    if (problem !== null && problem !== last.problem) {
      this.#log.warning('link-problem', { problem });
    }
  }

  async #askAgainAndAgain(): Promise<void> {
    while (!this.#stop.signal.aborted) {
      let pause = AGAIN_MS;
      if (this.status.up) {
        try {
          pause = await this.#certificate.ask(this.#link);
        } catch (error) {
          // The link itself reports what is wrong with it, and wakes this when it is up again.
          const isLink = error instanceof LinkError ||
            error instanceof LinkFailure || this.#stop.signal.aborted;
          if (!isLink) this.#log.error('certificate-failed', kindOf(error));
        }
      }
      await this.#rest(pause);
    }
  }

  #rest(ms: number): Promise<void> {
    if (this.#stop.signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.#wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}
