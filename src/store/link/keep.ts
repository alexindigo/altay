// What the link itself must keep: keys, the peer, pairing and the HTTPS certificate. All of it is secret, and
// all of it is in the database, so that a backup of Home has it. See the Home-Facade API, 8.1, 8.2 and 8.6.
import type { Id } from '#altay/contract/ids.ts';
import {
  createLinkCredential,
  type Credential,
} from '#altay/net/certificate.ts';
import type { PutTlsRequest } from '#altay/net/link-calls.ts';
import type { LinkPeer } from '#altay/net/pairing-code.ts';
import type { PairingState, PairingStore } from '#altay/net/pairing.ts';
import {
  type CertificateState,
  type CertificateStore,
  noCertificate,
} from '#altay/net/public-certificate.ts';
import { type Database, row, run } from '../database.ts';
import type { Store } from '../store.ts';

type Column = 'credential' | 'peer' | 'pairing' | 'certificate';

export function readLink<T>(db: Database, column: Column): T | null {
  const found = row<Record<Column, string | null>>(
    db,
    'SELECT credential, peer, pairing, certificate FROM link',
  )?.[column] ?? null;
  return found === null ? null : JSON.parse(found);
}

/** Part of a transaction. */
export function writeLink(db: Database, column: Column, value: unknown): void {
  run(db, 'INSERT OR IGNORE INTO link (id) VALUES (1)');
  run(
    db,
    `UPDATE link SET ${column} = ?`,
    value === null ? null : JSON.stringify(value),
  );
}

/** The value now. The calls of `src/net/` do not wait. */
const look = <T>(store: Store, column: Column): T | null =>
  store.look((db) => readLink<T>(db, column));

/** This node's certificate and key for the link. Made once. */
export async function linkCredential(store: Store): Promise<Credential> {
  const known = look<Credential>(store, 'credential');
  if (known !== null) return known;
  const made = await createLinkCredential();
  return store.commitNow((db) => {
    const other = readLink<Credential>(db, 'credential');
    if (other !== null) return other;
    writeLink(db, 'credential', made);
    return made;
  });
}

export type Peer = LinkPeer & { node: Id };

/** Home: the Facade it is paired with. */
export function pairedPeer(store: Store): Peer | null {
  return look<Peer>(store, 'peer');
}

/** Home: the same Facade at another address, which is returned. `null` when none is paired. */
export function movePeer(
  store: Store,
  urlFor: (peer: Peer) => string,
): string | null {
  return store.commitNow((db) => {
    const peer = readLink<Peer>(db, 'peer');
    if (peer === null) return null;
    const url = urlFor(peer);
    writeLink(db, 'peer', { ...peer, url });
    return url;
  });
}

/**
 * The Facade's side of pairing. A new Home begins a log here. After `unpair` this database must not be used
 * again: a Facade then starts as a new one (10.3).
 */
export class StoredPairing implements PairingStore {
  constructor(private readonly store: Store) {}

  read(): PairingState {
    return look<PairingState>(this.store, 'pairing') ??
      { secret: null, peer: null };
  }

  write(state: PairingState): void {
    const begins = this.store.commitNow((db) => {
      const old = readLink<PairingState>(db, 'pairing');
      writeLink(db, 'pairing', state);
      if (state.peer === null) {
        run(db, 'UPDATE node SET paired = 0');
        return false;
      }
      if (old?.peer) return false;
      run(db, 'UPDATE node SET paired = 1, pruned = seq');
      return true;
    });
    if (begins) this.store.newView();
  }
}

/** The Facade's certificate for apps. */
export class StoredCertificate implements CertificateStore {
  constructor(private readonly store: Store) {}

  read(): CertificateState {
    return look<CertificateState>(this.store, 'certificate') ?? noCertificate();
  }

  write(state: CertificateState): void {
    this.store.commitNow((db) => writeLink(db, 'certificate', state));
  }
}

/** Home's part. The keys are its own, and the chains come from the Facade. */
export type HomeCertificate = {
  /** For the present Facade, and for no other one. */
  wanted: PutTlsRequest | null;
  /** The last good one, also from a Facade before. */
  served: Credential | null;
  /** Certificates of earlier Facades. The authority has not confirmed yet that they are revoked. */
  revoke: Credential[];
  /** Collections whose keys somebody may have read on a Facade, and that have no new one yet. */
  exposed: Id[];
};

const NO_CERTIFICATE: HomeCertificate = {
  wanted: null,
  served: null,
  revoke: [],
  exposed: [],
};

function readHomeCertificate(db: Database): HomeCertificate {
  return {
    ...NO_CERTIFICATE,
    ...readLink<Partial<HomeCertificate>>(db, 'certificate'),
  };
}

/** How many collections still have a key that a removed Facade knew. */
export function countExposed(db: Database): number {
  return readHomeCertificate(db).exposed.length;
}

export type CertificateChange = (state: HomeCertificate) => HomeCertificate;

/** Part of a transaction. */
export function changeHomeCertificate(
  db: Database,
  change: CertificateChange,
): void {
  writeLink(db, 'certificate', change(readHomeCertificate(db)));
}

export class StoredHomeCertificate {
  constructor(private readonly store: Store) {}

  read(): HomeCertificate {
    return this.store.look(readHomeCertificate);
  }

  change(change: CertificateChange): void {
    this.store.commitNow((db) => changeHomeCertificate(db, change));
  }
}
