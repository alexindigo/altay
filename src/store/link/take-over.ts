// Home imports everything the Facade has, in one transaction. See the Home-Facade API, 8.5 step 3, 9 and 10.1.
import type { Cut, Id, Position } from '#altay/contract/ids.ts';
import type {
  Access,
  ClearedMark,
  DeviceRecord,
  Keyring,
  RefusedEntry,
  Revision,
} from '#altay/contract/revision.ts';
import type { AllPage } from '#altay/net/link-calls.ts';
import { randomBytes, toBase32 } from '#altay/crypto/bytes.ts';
import { openKeyring, sealKeyring } from '#altay/crypto/keyring.ts';
import {
  deviceById,
  type DeviceRow,
  forgetDevice,
  type HomeDevice,
  isPathUsed,
  rootsOf,
  storeDevice,
} from '../access.ts';
import { followDecisions } from '../admin/decided.ts';
import {
  prepareCleared,
  type PreparedCleared,
  takeCleared,
} from '../cleared.ts';
import { type Database, row, rows, run } from '../database.ts';
import { Draft } from '../draft.ts';
import {
  applyImport,
  type Arrival,
  isRemoved,
  keysFrom,
  prepareImport,
} from '../import.ts';
import { appendEntries } from '../log.ts';
import {
  applyRefused,
  type PreparedRefused,
  prepareRefused,
} from '../refuse.ts';
import type { Store } from '../store.ts';
import { addReadyKey, dropCollection } from './apply.ts';
import { asidePages, dropAside, removedIds } from './aside.ts';
import {
  accessIn,
  decideAccess,
  type Difference,
  entriesFor,
  freePath,
  type Known,
  sameEntries,
  takeRoots,
} from './decide.ts';
import { readExchange, writeExchange } from './exchange.ts';
import { headOf, setLatestOfAll } from './peer.ts';

export type TakeOver = {
  /** The Facade's `head` in `hello`: `F`. */
  facade: Cut;
  /** Home was rolled back, and has not decided about access since. */
  rollback: { processed: Cut } | null;
  /**
   * Home was rolled back (8.4), and `altay restore` or the admin says so too. Otherwise Home knows every device,
   * removal, key and mark, because only Home makes them, and it takes none from the Facade.
   */
  restored: boolean;
};

/** What the Facade says and Home does not know, though only Home could have made it. */
export type FalseRemovals = {
  /** Also devices that Home has never added. */
  devices: Id[];
  collections: Id[];
  cleared: ClearedMark[];
};

type Verdict = Omit<Arrival, 'revision'>;

type NewRecord = HomeDevice & {
  /** False when the Facade's own record is the newer one of two that say the same. */
  logged: boolean;
};

type Plan = {
  goneDevices: Id[];
  goneCollections: Id[];
  lostDevices: Id[];
  known: Map<Id, Known>;
  verdicts: Map<Position, Verdict>;
  refused: PreparedRefused[];
  cleared: PreparedCleared[];
  falseIds: Omit<FalseRemovals, 'cleared'>;
  records: NewRecord[];
  differences: (Difference & { device: Id })[];
  /** What each device may use from now on, if that was decided anew. */
  decisions: Map<Id, ReadonlyMap<Id, Access>> | null;
};

export type Prepared =
  | { unrecoverable: Id[] }
  | {
    unrecoverable: null;
    apply: () => { merged: Position; falseRemovals: FalseRemovals };
    removes: boolean;
  };

/** Within a write. `apply` belongs into its `commit`, and returns `H` and what Home has never removed. */
export async function prepareTakeOver(
  store: Store,
  db: Database,
  exchange: TakeOver,
): Promise<Prepared> {
  const { rollback, restored } = exchange;
  const all = readOutline(db);
  const outline = restored ? all : withoutDecisions(all);
  const goneDevices = new Set([
    ...outline.removedDevices,
    ...removedIds(db, 'device'),
  ]);
  const goneCollections = new Set([
    ...outline.removedCollections,
    ...removedIds(db, 'collection'),
  ]);
  const known = knownCollections(db);
  const theirs = new Map<Id, { record: DeviceRecord; keyring: Keyring }>();
  const lostDevices: Id[] = [];
  for (const record of outline.devices) {
    if (goneDevices.has(record.device)) continue;
    const own = deviceById(db, record.device);
    if (own === undefined) {
      lostDevices.push(record.device);
      continue;
    }
    const keyring = await openTheirs(own, record);
    takeRoots(known, keyring.collections);
    theirs.set(record.device, { record, keyring });
  }
  for (const [id, one] of known) {
    if (rootsOf(db, id) !== null) continue;
    const path = freePath(
      one.path,
      (path) =>
        isPathUsed(db, path) ||
        [...known].some(([other, { path: used }]) =>
          other !== id && used === path
        ),
      () => toBase32(randomBytes(5)),
    );
    known.set(id, { ...one, path });
  }
  const unrecoverable = [...outline.keys]
    .filter(([id, keys]) =>
      // Without a restore no key can be missing, and nobody is asked to give a calendar up.
      restored && !goneCollections.has(id) &&
      [...keys].some((key) =>
        !known.get(id)?.seals.some((seal) => seal.key === key)
      )
    ).map(([id]) => id);
  if (unrecoverable.length > 0) return { unrecoverable };

  const { verdicts, refused } = await verify(store, db, known, outline.refused);
  const cleared = await prepareCleared(all.cleared);
  const records: NewRecord[] = [];
  const differences: Plan['differences'] = [];
  const decisions: Plan['decisions'] = rollback === null ? null : new Map();
  const knew = new Set(readExchange(db).noticed?.collections);
  const has = new Set([
    ...outline.keys.keys(),
    ...[...theirs.values()].flatMap(({ keyring }) =>
      keyring.collections.map(({ id }) => id)
    ),
  ]);
  for (const own of ownDevices(db)) {
    if (goneDevices.has(own.device)) continue;
    const mine = await openKeyring(own.unlock!, own);
    const other = theirs.get(own.device);
    let access = accessIn(mine.collections, goneCollections);
    if (rollback !== null && other !== undefined) {
      const facade = accessIn(other.keyring.collections, goneCollections);
      const decided = decideAccess(access, facade, { knew, has });
      access = new Map(
        decided.flatMap(({ collection, result }) =>
          result === null ? [] : [[collection, result]]
        ),
      );
      for (const one of decided) {
        if (one.home === one.facade) continue;
        differences.push({ device: own.device, ...one });
      }
    }
    decisions?.set(own.device, access);
    const collections = entriesFor(access, known);
    const unlock = own.unlock!;
    const asOwn = sameEntries(mine.collections, collections);
    const asTheirs = other === undefined ||
      sameEntries(other.keyring.collections, collections);
    const version = Math.max(own.version, other?.record.version ?? 0);
    if (asOwn && (asTheirs || rollback === null)) {
      if (asTheirs && version > own.version) {
        records.push({ record: other!.record, unlock, logged: false });
      }
      continue;
    }
    const { device, verifier } = own;
    const record = await sealKeyring(
      unlock,
      { device, version: version + 1, verifier },
      { ...mine, collections },
    );
    records.push({ record, unlock, logged: true });
  }
  const plan: Plan = {
    goneDevices: outline.removedDevices,
    goneCollections: outline.removedCollections,
    lostDevices,
    known,
    verdicts,
    refused,
    cleared,
    falseIds: restored ? { devices: [], collections: [] } : unknownIds(db, all),
    records,
    differences,
    decisions,
  };
  return {
    unrecoverable: null,
    apply: () => applyPlan(store, db, plan, exchange),
    removes: goneDevices.size > 0 || lostDevices.length > 0,
  };
}

type Outline = {
  devices: DeviceRecord[];
  removedDevices: Id[];
  removedCollections: Id[];
  /** The seal keys that revisions of each collection need. */
  keys: Map<Id, Set<Id>>;
  /** One that does not open is no reason to stop: it goes to the unreadable edits. */
  refused: RefusedEntry[];
  cleared: ClearedMark[];
};

/** Everything on the pages except the content. */
function readOutline(db: Database): Outline {
  const outline: Outline = {
    devices: [],
    removedDevices: [],
    removedCollections: [],
    keys: new Map(),
    refused: [],
    cleared: [],
  };
  for (const page of asidePages<AllPage>(db)) {
    outline.devices.push(...page.devices);
    outline.refused.push(...page.refused);
    outline.removedDevices.push(...page.removed.devices);
    outline.removedCollections.push(...page.removed.collections);
    outline.cleared.push(...page.removed.cleared);
    for (const { collection, key } of page.revisions) {
      const keys = outline.keys.get(collection) ?? new Set();
      outline.keys.set(collection, keys.add(key));
    }
  }
  return outline;
}

/** Only Home decides about devices and removals (P8). What the Facade says of them counts after a restore only. */
function withoutDecisions(all: Outline): Outline {
  return { ...all, devices: [], removedDevices: [], removedCollections: [] };
}

function unknownIds(db: Database, all: Outline): Plan['falseIds'] {
  const isLive = (id: Id) => !isRemoved(db, id);
  const devices = all.devices.map(({ device }) => device)
    .filter((id) => deviceById(db, id) === undefined);
  return {
    devices: [...new Set([...all.removedDevices, ...devices])].filter(isLive),
    collections: all.removedCollections.filter(isLive),
  };
}

function knownCollections(db: Database): Map<Id, Known> {
  type PathRow = Pick<Known, 'path' | 'type'> & { collection: Id };
  const paths = 'SELECT path, collection, type FROM paths ORDER BY path';
  return new Map(
    rows<PathRow>(db, paths).map(({ path, collection, type }) => [
      collection,
      { ...rootsOf(db, collection)!, path, type },
    ]),
  );
}

/** One that does not open can only take access away. */
async function openTheirs(
  own: DeviceRow,
  record: DeviceRecord,
): Promise<Keyring> {
  try {
    return await openKeyring(own.unlock!, record);
  } catch {
    return { account: '', username: '', collections: [] };
  }
}

function ownDevices(db: Database): DeviceRow[] {
  return rows<{ device: Id }>(db, 'SELECT device FROM devices ORDER BY device')
    .map(({ device }) => deviceById(db, device)!);
}

/** Section 9, for every page, with the roots that were just found. */
async function verify(
  store: Store,
  db: Database,
  known: ReadonlyMap<Id, Known>,
  edits: readonly RefusedEntry[],
): Promise<Pick<Plan, 'verdicts' | 'refused'>> {
  const collections = new Set(edits.map((one) => one.revision.collection));
  /** What a refused edit can say the same as. */
  const alongside: Revision[] = [];
  const verdicts = new Map<Position, Verdict>();
  const keysOf = keysFrom((collection) => known.get(collection) ?? null);
  for (const { revisions } of asidePages<AllPage>(db)) {
    const arrivals = await prepareImport(store, db, revisions, keysOf);
    for (const { revision, ...verdict } of arrivals) {
      verdicts.set(revision.rev, verdict);
      if (!collections.has(revision.collection)) continue;
      const isSame = edits.some((one) =>
        one.revision.object === revision.object ||
        one.revision.uidTag !== null && one.revision.uidTag === revision.uidTag
      );
      if (isSame) alongside.push(revision);
    }
  }
  const refused = await prepareRefused(store, db, edits, alongside, keysOf);
  return { verdicts, refused };
}

function applyPlan(
  store: Store,
  db: Database,
  plan: Plan,
  { facade, rollback, restored }: TakeOver,
): { merged: Position; falseRemovals: FalseRemovals } {
  const now = store.clock();
  for (const device of plan.goneDevices) forgetDevice(db, device);
  for (const device of plan.lostDevices) {
    forgetDevice(db, device);
    run(db, 'INSERT OR IGNORE INTO lost_devices VALUES (?, ?)', device, now);
  }
  for (const [id, one] of plan.known) storeRoots(db, id, one);
  for (const id of plan.goneCollections) dropCollection(db, id);
  // Before the revisions: nothing that they name may be shown, or stored again.
  const falseMarks = takeCleared(store, db, plan.cleared, { restored, now });
  for (const { revisions } of asidePages<AllPage>(db)) {
    const arrivals = revisions.map((revision) => ({
      revision,
      ...plan.verdicts.get(revision.rev)!,
    }));
    applyImport(store, db, arrivals, now);
  }
  dropAside(db);
  applyRefused(db, plan.refused, now);
  for (const one of plan.differences) {
    run(
      db,
      'INSERT OR REPLACE INTO access_differences VALUES (?, ?, ?, ?, ?, ?)',
      one.device,
      one.collection,
      one.home,
      one.facade,
      one.result,
      now,
    );
  }
  const draft = new Draft(store.run, db);
  for (const { record, unlock, logged } of plan.records) {
    storeDevice(db, record, unlock);
    if (logged) draft.add({ type: 'device', record });
  }
  // Otherwise the next change by the admin would give back what was taken away in doubt.
  if (plan.decisions !== null) followDecisions(db, plan.decisions);
  draft.add({ type: 'merged' });
  appendEntries(db, store.run, draft.entries);
  const merged = headOf(db)!;
  setLatestOfAll(db, 'home', merged);
  run(db, 'DELETE FROM merge_sent');
  run(
    db,
    "INSERT INTO merge_sent SELECT rev FROM revisions WHERE place = 'held'",
  );
  writeExchange(db, {
    waiting: { merged, facade },
    noticed: null,
    expected: false,
    ...(rollback === null ? {} : { decided: rollback }),
  });
  return { merged, falseRemovals: { ...plan.falseIds, cleared: falseMarks } };
}

/** Every root stays forever. The newest key of each collection is ready, because every device gets it now. */
function storeRoots(
  db: Database,
  id: Id,
  { path, type, index, seals }: Known,
): void {
  const known = 'SELECT 1 FROM paths WHERE collection = ?';
  if (row(db, known, id) === undefined) {
    run(db, 'INSERT INTO paths VALUES (?, ?, ?, ?)', path, id, type, index);
  }
  seals.forEach(({ key, root }, ord) => {
    run(
      db,
      'INSERT OR IGNORE INTO seal_roots VALUES (?, ?, ?, ?)',
      id,
      ord,
      key,
      root,
    );
  });
  const newest = seals.at(-1);
  if (newest !== undefined) addReadyKey(db, id, newest.key);
}
