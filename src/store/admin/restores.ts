// The review after Home was restored from a backup. See the Home-Facade API, sections 10.1 and 10.2.
import type { Id } from '#altay/contract/ids.ts';
import type { Exchange, Found } from '#altay/admin/ports.ts';
import { Refusal } from '#altay/admin/refusal.ts';
import type {
  AccessDifference,
  LostCollection,
  Recovery,
  Restored,
} from '#altay/admin/types.ts';
import { OpenError } from '#altay/crypto/errors.ts';
import { KEEP_MS } from '../clean.ts';
import { expectRollback, readExchange } from '../link/exchange.ts';
import { type Database, row, run } from '../database.ts';
import { readNode } from '../log.ts';
import type { Store } from '../store.ts';
import { describeCollection } from './collections.ts';
import { listDevices, viewDevice } from './devices.ts';
import { readGrants } from './household.ts';

/**
 * Part of a transaction, also in a backup before anyone uses it. `backup`: when it was made, if that is known.
 * Everyone signs in again: a session that was ended since then must not come back.
 */
export function markRestored(db: Database, backup: number | null): void {
  expectRollback(db);
  run(db, 'INSERT OR REPLACE INTO restores VALUES (1, ?)', backup);
  run(db, 'DELETE FROM sessions');
}

/** The program calls this when it has put a backup in place that was not marked. */
export async function beginReview(
  store: Store,
  backup: number | null,
): Promise<void> {
  await store.write((db) => {
    store.commit(() => markRestored(db, backup));
    return Promise.resolve();
  });
}

/**
 * The admin says that Home was restored, and the exchange may go on (amendment 25). Nothing happens when nobody asks any
 * more. As after every restore, the devices have to be looked at (10.2).
 */
export async function confirmRestore(
  store: Store,
  exchange: Pick<Exchange, 'retry'>,
): Promise<void> {
  await store.write((db) => {
    if (readExchange(db).asked) {
      store.commit(() => {
        expectRollback(db);
        run(db, 'INSERT OR IGNORE INTO restores VALUES (1, NULL)');
      });
    }
    return Promise.resolve();
  });
  exchange.retry();
}

function restoredAt(db: Database): { backup: number | null } | undefined {
  return row(db, 'SELECT backup FROM restores');
}

/** Also without a restore that the program knows about: the link notices a rollback by itself. */
export function recoveryState(
  db: Database,
  { unrecoverable, lostDevices, differences }: Found,
): Recovery['state'] {
  if (unrecoverable.length > 0) return 'paused';
  const isNews = lostDevices > 0 || differences.length > 0 ||
    restoredAt(db) !== undefined;
  return isNews ? 'review' : 'none';
}

export async function viewRecovery(
  db: Database,
  found: Found,
  now: number,
): Promise<Recovery> {
  const state = recoveryState(db, found);
  if (state === 'none') return { state };
  const backupAt = restoredAt(db)?.backup ?? null;
  const restored: Restored = {
    backupAt,
    old: backupAt !== null && now - backupAt > KEEP_MS,
    paired: readNode(db).paired === 1,
  };
  if (state === 'paused') {
    const unrecoverable: LostCollection[] = [];
    for (const id of found.unrecoverable) {
      unrecoverable.push(await describeLost(db, id));
    }
    return { state, ...restored, unrecoverable };
  }
  const devices = [];
  for (const { id } of listDevices(db)) devices.push(await viewDevice(db, id));
  return {
    state,
    ...restored,
    waiting: found.waiting,
    devices,
    lostDevices: found.lostDevices,
    differences: await describeDifferences(db, found),
  };
}

async function describeLost(db: Database, id: Id): Promise<LostCollection> {
  try {
    const known = await describeCollection(db, id);
    return {
      id,
      name: known?.name ?? null,
      contents: known?.contents ?? null,
    };
  } catch (error) {
    if (!(error instanceof OpenError)) throw error;
    return { id, name: null, contents: null };
  }
}

/** Those of devices and collections that are still there. */
async function describeDifferences(
  db: Database,
  { differences }: Found,
): Promise<AccessDifference[]> {
  const devices = listDevices(db);
  const grants = readGrants(db);
  const described: AccessDifference[] = [];
  for (const { device, collection, home, facade } of differences) {
    const known = devices.find(({ id }) => id === device);
    const owned = grants.some((one) => one.collection === collection);
    const ref = owned ? await describeCollection(db, collection) : null;
    if (known === undefined || ref === null) continue;
    const { id, name, kind, person } = known;
    const grant = grants.find((one) =>
      one.collection === collection && one.person === person.id
    );
    described.push({
      device: { id, name, kind },
      person,
      collection: ref,
      backup: home,
      away: facade,
      now: grant?.access ?? null,
    });
  }
  return described;
}

export async function acceptLoss(
  store: Store,
  exchange: Exchange,
  collections: Id[],
): Promise<void> {
  const { unrecoverable } = await store.read((db) =>
    Promise.resolve(exchange.found(db))
  );
  const isSame = unrecoverable.length > 0 &&
    unrecoverable.length === collections.length &&
    unrecoverable.every((id) => collections.includes(id));
  if (!isSame) throw new Refusal('changed');
  await exchange.acceptLoss(collections);
}

export async function finishReview(
  store: Store,
  exchange: Exchange,
): Promise<void> {
  await store.write((db) => {
    const { waiting, unrecoverable } = exchange.found(db);
    if (waiting || unrecoverable.length > 0) throw new Refusal('not_ready');
    store.commit(() => {
      run(db, 'DELETE FROM restores');
      exchange.forget(db);
    });
    return Promise.resolve();
  });
}
