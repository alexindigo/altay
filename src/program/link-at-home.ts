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
  type Past as LinkPast,
} from '#altay/link/home.ts';
import type { LookupFunction } from 'node:net';
import {
  AddressRefused,
  isPublicName,
  linkAddress,
  placeOf,
  urlOf,
} from '#altay/net/link-address.ts';
import { enroll, LinkClient } from '#altay/net/link-client.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import type { PairingCode } from '#altay/net/pairing-code.ts';
import { type Database, row, rows, run } from '#altay/store/database.ts';
import { ownedCollections } from '#altay/store/admin/household.ts';
import {
  changeHomeCertificate,
  linkCredential,
  movePeer,
  pairedPeer,
  type Peer,
} from '#altay/store/link/keep.ts';
import { readExchange } from '#altay/store/link/exchange.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { readNode } from '#altay/store/log.ts';
import type { Store } from '#altay/store/store.ts';
import type { CertificateAtHome } from './certificate-at-home.ts';
import { atPairing, atUnpairing } from './key-change.ts';
import { LinkLog } from './link-log.ts';
import { kindOf, type Log } from './log.ts';

const AGAIN_MS = 60_000;

const SHOWN: Record<LinkProblem, Shown | null> = {
  'facade-full': 'storage-full',
  'version': 'version',
  'refused': 'refused',
  'no-address': 'no-address',
  'wrong-server': 'wrong-server',
  'failed': 'failed',
  'false-marks': 'false-marks',
  // The overview says it, also without a Facade.
  'home-full': null,
  // The pages show it as a paused restore.
  'unrecoverable': null,
  // The overview asks, also while Home cannot reach the Facade.
  'unexpected-rollback': null,
};

export type LinkAtHomeOptions = {
  store: Store;
  certificate: CertificateAtHome;
  log: Log;
  /** Where apps go. In the home network it leads to Home, so it is never the address of the Facade. */
  publicName: string;
  /** Does this address lead to Home itself? */
  isHere?: (address: string) => Promise<boolean>;
  lookup?: LookupFunction;
  /** There may be something to do for `KeyChange`. */
  onUnpaired?: () => void;
};

export class LinkAtHome implements PublicServer, Exchange, AsyncDisposable {
  readonly #store: Store;
  readonly #links: LinkStore;
  readonly #certificate: CertificateAtHome;
  readonly #log: Log;
  readonly #options: LinkAtHomeOptions;
  #running: Running | null = null;
  /** Pairing, unpairing and the end, one after the other. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(options: LinkAtHomeOptions) {
    this.#options = options;
    this.#store = options.store;
    this.#links = new LinkStore(options.store);
    this.#certificate = options.certificate;
    this.#log = options.log;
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

  pair({ name, port, pin, secret }: PairingCode, typed: string): Promise<void> {
    return this.#next(async () => {
      if (this.#running !== null) throw new LinkError('paired');
      const url = urlOf({ address: await this.#usable(typed, name), port });
      const own = await linkCredential(this.#store);
      const id = this.#store.look((db) => readNode(db).node);
      const { node, peer } = await enroll(
        { url, pin, secret },
        own,
        id,
        this.#options.lookup,
      );
      const wanted = await this.#certificate.newRequest();
      await this.#links.pair(
        { ...peer, node },
        (db) => changeHomeCertificate(db, (state) => atPairing(state, wanted)),
      );
      this.#log.info('paired');
      await this.#connect({ ...peer, node });
    });
  }

  /** Returns when Home has tried the new address once, so that whoever changed it sees what came of it. */
  async changeAddress(typed: string): Promise<boolean> {
    const running = await this.#next(async () => {
      if (this.#running === null) return null;
      const address = await this.#usable(typed);
      const url = movePeer(
        this.#store,
        (peer) => urlOf({ address, port: placeOf(peer.url).port }),
      );
      if (url === null) return null;
      this.#log.info('address-changed');
      // Nothing from the old address can come any more when the new one begins.
      const old = this.#running;
      await old.close();
      return await this.#connect(
        { ...pairedPeer(this.#store)!, url },
        old.past,
      );
    });
    await running?.tried();
    return running !== null;
  }

  /** What the admin typed, if it can lead to a Facade. The pin decides later whether it is the right one. */
  async #usable(typed: string, nameInCode = ''): Promise<string> {
    const { publicName, isHere } = this.#options;
    const address = linkAddress(typed, [publicName, nameInCode]);
    if (await isHere?.(address)) throw new AddressRefused('itself');
    return address;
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
      this.#options.onUnpaired?.();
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

  async #connect(peer: Peer, past?: Past): Promise<Running> {
    const credential = await linkCredential(this.#store);
    const { publicName, lookup } = this.#options;
    // A pairing from before the link had an address of its own, or a name that has become the public one.
    const isUnknown = isPublicName(placeOf(peer.url).address, publicName);
    const url = isUnknown ? null : peer.url;
    return this.#running = new Running(
      this.#links,
      new LinkClient({ url, pin: peer.pin }, credential, lookup),
      {
        address: url === null ? null : placeOf(url).address,
        port: placeOf(peer.url).port,
      },
      this.#certificate,
      this.#log,
      past,
    );
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#turn.then(work);
    this.#turn = turn.catch(() => {});
    return turn;
  }
}

/** Where Home connects. `address` is `null` while it has none for the link. */
type Where = Pick<View, 'address' | 'port'>;

/** What a connection leaves to the one after it, when only the address has changed. */
type Past = { link: LinkPast; history: LinkHistory };

/** The connection to one address, from its start to its end. Another address begins another one. */
class Running {
  readonly #link: HomeLink;
  readonly #certificate: CertificateAtHome;
  readonly #log: Log;
  readonly #linkLog: LinkLog;
  /** Of the whole pairing. */
  readonly #history: LinkHistory;
  readonly #stop = new AbortController();
  readonly #asking: Promise<void>;
  /** Ends the pause before the next question about the certificate. */
  #wake: () => void = () => {};
  #isTrying = false;
  /** The last try ended without any answer. */
  #isUnanswered = false;
  readonly #where: Where;
  #last = { up: false, problem: null as LinkProblem | null };

  constructor(
    store: LinkStore,
    client: LinkTransport,
    where: Where,
    certificate: CertificateAtHome,
    log: Log,
    past?: Past,
  ) {
    this.#history = past?.history ?? new LinkHistory();
    this.#where = where;
    this.#certificate = certificate;
    this.#log = log;
    this.#linkLog = new LinkLog(log, past?.link.since);
    this.#link = new HomeLink({
      store,
      transport: this.#watched(client),
      onStatus: (status) => this.#note(status),
      report: (error) => log.error('link-failed', kindOf(error)),
      past: past?.link,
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
      ...this.#where,
      unanswered: !up && this.#isUnanswered,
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

  /** Resolves when the link is up, or when it is known why not, or at the end. */
  tried(): Promise<void> {
    return this.#link.tried();
  }

  /** After `close`. */
  get past(): Past {
    return { link: this.#link.past, history: this.#history };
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
        return watch(client.hello(state, signal)).then((answer) => {
          this.#isUnanswered = false;
          return answer;
        }, (error) => {
          this.#isUnanswered = error instanceof LinkFailure &&
            error.reason === 'unreachable';
          throw error;
        });
      },
      call: (name, request, signal) =>
        watch(client.call(name, request, signal)),
    };
  }

  #note(status: LinkStatus): void {
    const { up, problem } = status;
    this.#linkLog.note(status);
    this.#history.note(up ? 'up' : 'down', Date.now());
    const last = this.#last;
    this.#last = { up, problem };
    if (up && !last.up) this.#wake();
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
