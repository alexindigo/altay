// Pages of a full exchange that have no effect yet, and what a Facade answers to `all`. See the Home-Facade
// API, section 8.5.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { DeviceRecord, Revision } from '#altay/contract/revision.ts';
import { parsePosition } from '#altay/crypto/ids.ts';
import type { AllPage } from '#altay/net/link-calls.ts';
import { allCleared } from '../cleared.ts';
import { type Database, row, rows, run } from '../database.ts';
import { unconfirmedRefused } from '../refused.ts';
import { loadRevision } from '../revisions.ts';
import { Budget, type PageLimits } from './limits.ts';

export function putAside(db: Database, page: unknown): void {
  run(db, 'INSERT INTO aside (page) VALUES (?)', JSON.stringify(page));
}

export function dropAside(db: Database): void {
  run(db, 'DELETE FROM aside');
}

export function hasAside(db: Database): boolean {
  return row(db, 'SELECT 1 FROM aside') !== undefined;
}

/** One page in memory at a time. */
export function* asidePages<Page>(db: Database): Generator<Page> {
  const ids = rows<{ id: number }>(db, 'SELECT id FROM aside ORDER BY id');
  for (const { id } of ids) {
    const { page } = row<{ page: string }>(
      db,
      'SELECT page FROM aside WHERE id = ?',
      id,
    )!;
    yield JSON.parse(page);
  }
}

const CHUNK = 500;

/** Every revision in one of these places, in order of arrival. */
export function* storedRevisions(
  db: Database,
  places: readonly ('held' | 'removed')[],
  after = 0,
): Generator<{ id: number; revision: Revision }> {
  let last = after;
  while (true) {
    const found = rows<{ id: number; rev: Position }>(
      db,
      `SELECT id, rev FROM revisions
       WHERE id > ? AND place IN (?, ?) ORDER BY id LIMIT ${CHUNK}`,
      last,
      places[0],
      places.at(-1)!,
    );
    for (const { id, rev } of found) {
      last = id;
      yield { id, revision: loadRevision(db, rev)! };
    }
    if (found.length < CHUNK) return;
  }
}

export function* storedDevices(
  db: Database,
  after: Id = '',
): Generator<DeviceRecord> {
  const found = rows<DeviceRecord>(
    db,
    `SELECT device, version, verifier, keyring FROM devices
     WHERE device > ? ORDER BY device`,
    after,
  );
  for (const { device, version, verifier, keyring } of found) {
    yield { device, version, verifier, keyring };
  }
}

export function removedIds(db: Database, kind: 'device' | 'collection'): Id[] {
  return rows<{ id: Id }>(
    db,
    'SELECT id FROM removed WHERE kind = ? ORDER BY id',
    kind,
  ).map(({ id }) => id);
}

type Cursor =
  | { kind: 'd'; device: Id }
  | { kind: 'r'; id: number }
  /** Refused edits, by their place in the log. */
  | { kind: 'e'; seq: number }
  /** Marks of deleted conflicts, by their `rev`. */
  | { kind: 'c'; rev: Position };

export function parseCursor(text: string | null): Cursor {
  if (text === null) return { kind: 'd', device: '' };
  if (text.startsWith('c.')) {
    const rev = text.slice(2);
    if (rev !== '' && parsePosition(rev) === null) {
      throw new TypeError('not a cursor');
    }
    return { kind: 'c', rev };
  }
  const [, kind, rest] = /^([der])\.([a-z0-9]{1,26})$/.exec(text) ?? [];
  if (kind === 'd') return { kind, device: rest };
  const number = Number(rest);
  if (kind === undefined || !Number.isSafeInteger(number)) {
    throw new TypeError('not a cursor');
  }
  return kind === 'r' ? { kind, id: number } : { kind: 'e', seq: number };
}

/**
 * First the removals and devices, then every revision the Facade has, also those that only its log keeps, then the
 * refused edits that Home has not confirmed. The marks of deleted conflicts are last: when the clean-up takes a revision
 * away between two pages, what it replaced is in a mark by then.
 */
export function allPage(
  db: Database,
  cursor: string | null,
  limits: PageLimits,
): AllPage {
  const from = parseCursor(cursor);
  const page: AllPage = {
    devices: [],
    removed: { devices: [], collections: [], cleared: [] },
    revisions: [],
    refused: [],
    next: null,
  };
  const budget = new Budget(limits);
  if (cursor === null) {
    page.removed = {
      devices: removedIds(db, 'device'),
      collections: removedIds(db, 'collection'),
      cleared: [],
    };
    budget.take(page.removed, 0);
  }
  if (from.kind === 'd') {
    let last = from.device;
    for (const record of storedDevices(db, last)) {
      if (!budget.take(record, 0)) {
        // Without any device on this page the next one would begin at the same place.
        return { ...page, next: last === '' ? 'd.0' : `d.${last}` };
      }
      page.devices.push(record);
      last = record.device;
    }
  }
  if (from.kind === 'd' || from.kind === 'r') {
    let last = from.kind === 'r' ? from.id : 0;
    const all = storedRevisions(db, ['held', 'removed'], last);
    for (const { id, revision } of all) {
      if (!budget.take(revision)) return { ...page, next: `r.${last}` };
      page.revisions.push(revision);
      last = id;
    }
  }
  if (from.kind !== 'c') {
    let last = from.kind === 'e' ? from.seq : 0;
    for (const { seq, entry } of unconfirmedRefused(db, last)) {
      if (!budget.take(entry)) return { ...page, next: `e.${last}` };
      page.refused.push(entry);
      last = seq;
    }
  }
  let last = from.kind === 'c' ? from.rev : '';
  for (const mark of allCleared(db, last)) {
    if (!budget.take(mark)) return { ...page, next: `c.${last}` };
    page.removed.cleared.push(mark);
    last = mark.rev;
  }
  return page;
}
