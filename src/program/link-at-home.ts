// The Facade as Home and its web pages see it: pairing, the running link, and what a full exchange has found.
import type {
  Exchange,
  Found,
  LinkStatus as View,
  PublicServer,
} from '#altay/admin/ports.ts';
import { LinkHistory } from '#altay/admin/link-minutes.ts';
import type {
  Certificate,
  LinkProblem as Shown,
  LinkWaits,
} from '#altay/admin/types.ts';
import type { Id } from '#altay/contract/ids.ts';
import type { LinkProblem } from '#altay/link/failure.ts';
import {
  HomeLink,
  type LinkStatus,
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
import { enroll, type LinkCalls, LinkClient } from '#altay/net/link-client.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import type { PairingCode } from '#altay/net/pairing-code.ts';
import { within } from '#altay/net/settled.ts';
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
import { LinkLog, logWake } from './link-log.ts';
import {
  Asked,
  downSince,
  isUnanswered,
  standsStill,
  Standstill,
} from './link-trouble.ts';
import { kindOf, type Log } from './log.ts';
import type { Notify } from './settings.ts';

/** How long somebody waits for the end of a visit that is made for them. It goes on without them. */
const PATIENCE_MS = 20_000;

const SHOWN: Record<LinkProblem, Shown | null> = {
  'facade-full': 'storage-full',
  'version': 'version',
  'refused': 'refused',
  'no-address': 'no-address',
  'wrong-server': 'wrong-server',
  'failed': 'failed',
  'false-marks': 'false-marks',
  // Nothing is wrong with the Facade: see `WAITS`.
  'home-full': null,
  'unrecoverable': null,
  'unexpected-rollback': null,
};

/** The Facade was reached, and Home has to do something first. The overview has words of its own for each. */
const WAITS: Partial<Record<LinkProblem, LinkWaits>> = {
  'home-full': 'space',
  'unrecoverable': 'decision',
  'unexpected-rollback': 'answer',
};

/** What the link waits for at Home. */
export const waitsFor = (problem: LinkProblem | null): LinkWaits | null =>
  problem === null ? null : WAITS[problem] ?? null;

export type LinkAtHomeOptions = {
  store: Store;
  certificate: CertificateAtHome;
  log: Log;
  /** Where apps go. In the home network it leads to Home, so it is never the address of the Facade. */
  publicName: string;
  notify?: Notify;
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

  /**
   * Returns when Home has tried the new address once, so that whoever changed it sees what came of it. If that takes
   * long, because much has to cross, it goes on without them.
   */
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
    if (running !== null) await within(running.tried(), PATIENCE_MS);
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
    this.retry();
  }

  retry(): void {
    void this.#running?.checkNow();
  }

  async checkNow(): Promise<boolean> {
    if (this.#running === null) return false;
    await within(this.#running.checkNow(), PATIENCE_MS);
    return true;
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
    const { publicName, lookup, notify = 'stream' } = this.#options;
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
      notify,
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

/** The link to one address, from its start to its end. Another address begins another one. */
class Running {
  readonly #link: HomeLink;
  readonly #linkLog: LinkLog;
  readonly #log: Log;
  /** Of the whole pairing. */
  readonly #history: LinkHistory;
  readonly #where: Where;
  #lastProblem: LinkProblem | null = null;
  readonly #asked: Asked;
  readonly #standstill = new Standstill();

  constructor(
    store: LinkStore,
    client: LinkClient,
    where: Where,
    certificate: CertificateAtHome,
    log: Log,
    notify: Notify,
    past?: Past,
  ) {
    this.#history = past?.history ?? new LinkHistory();
    this.#asked = new Asked(past !== undefined); // Another address, which somebody has entered.
    this.#where = where;
    this.#log = log;
    this.#linkLog = new LinkLog(log, past?.link.since);
    this.#link = new HomeLink({
      store,
      transport: client,
      ...notify === 'stream' && {
        wake: client,
        onWake: (news) => logWake(log, news),
      },
      errand: (calls) => this.#askFor(certificate, calls),
      onStatus: (status) => this.#note(status),
      report: (error) => log.error('link-failed', kindOf(error)),
      past: past?.link,
    });
    this.#link.start();
  }

  get status(): LinkStatus {
    return this.#link.status;
  }

  view(): View {
    const { status } = this;
    const { problem, lastExchange, inSync, clockDifference } = status;
    const since = this.#noteDown(status);
    return {
      state: since === null ? 'up' : 'down',
      ...this.#where,
      unanswered: isUnanswered(status),
      since: since ?? status.since,
      checking: status.checking,
      nextCheck: status.next,
      lastSync: lastExchange,
      inSync,
      problem: problem && SHOWN[problem],
      waits: waitsFor(problem),
      clockDifference,
      changes: this.#history.changes,
    };
  }

  checkNow(): Promise<void> {
    return this.#asked.until(
      () => this.#link.checkNow(),
      () => this.status.up,
    );
  }

  /** Resolves when Home has been there, or when it is known why not, or at the end. */
  tried(): Promise<void> {
    return this.#link.tried();
  }

  /** After `close`. */
  get past(): Past {
    return { link: this.#link.past, history: this.#history };
  }

  async close(): Promise<void> {
    await this.#link.close();
  }

  /** The certificate is asked for at each visit. What is wrong with it does not make the visit a bad one. */
  async #askFor(
    certificate: CertificateAtHome,
    calls: Pick<LinkCalls, 'call'>,
  ): Promise<number | null> {
    try {
      return await certificate.ask(calls);
    } catch (error) {
      if (error instanceof LinkFailure) throw error;
      if (!(error instanceof LinkError)) {
        this.#log.error('certificate-failed', kindOf(error));
      }
      return null;
    }
  }

  #note(status: LinkStatus): void {
    const { up, checking, problem } = status;
    this.#linkLog.note(status);
    // At the latest when the next good visit begins it is known whether this was worth a word.
    this.#noteDown(status);
    if (up && !checking) {
      this.#history.note('up', Date.now());
      this.#asked.noteGood();
    }
    if (problem !== null && problem !== this.#lastProblem) {
      this.#log.warning('link-problem', { problem });
    }
    this.#lastProblem = problem;
  }

  /** Returns since when, if it is worth a word. */
  #noteDown(status: LinkStatus): number | null {
    const now = Date.now();
    const isStanding = standsStill(status);
    this.#standstill.note(isStanding, now);
    // When somebody has to act at Home, that is worth a word at once.
    const isDown = waitsFor(status.problem) !== null ||
      downSince(status, now, this.#asked.isOpen) !== null;
    if (!isDown) return null;
    const since = this.#standstill.from(status.since);
    // Nobody was out of reach while the link only stood still.
    this.#history.note(isStanding ? 'unknown' : 'down', since);
    return since;
  }
}
