// Pages of a full exchange that have no effect yet, and what a Facade answers to `all`. See the Home-Facade
// API, section 8.5.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { DeviceRecord, Revision } from '#altay/contract/revision.ts';
import { parsePosition } from '#altay/crypto/ids.ts';
import type { AllPage } from '#altay/net/link-calls.ts';
import { allCleared } from '../cleared.ts';
import { type Database, row, rows, run } from '../database.ts';
import { readNode } from '../log.ts';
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
 * What the Facade had when it gave the first page. Apps can save faster than a slow line carries the pages, and whatever
 * is newer comes with the log anyway.
 */
export type End = {
  /** The last revision, and how many there were. */
  id: number;
  count: number;
  /** The end of the log. */
  seq: number;
};

/** The cursor of the next page, which has to know the end too: the Facade remembers nothing between two pages. */
export function withEnd(place: string, end: End | null): string {
  return end === null ? place : `${place}~${end.id}.${end.count}.${end.seq}`;
}

export function splitCursor(
  text: string | null,
): { place: string | null; end: End | null } {
  if (text === null || !text.includes('~')) return { place: text, end: null };
  const [, place, ...numbers] =
    /^([^~]+)~([0-9]{1,15})\.([0-9]{1,15})\.([0-9]{1,15})$/.exec(text) ?? [];
  if (place === undefined) throw new TypeError('not a cursor');
  const [id, count, seq] = numbers.map(Number);
  return { place, end: { id, count, seq } };
}

const countUpTo = (db: Database, id: number) =>
  row<{ n: number }>(
    db,
    'SELECT count(*) AS n FROM revisions WHERE id <= ?',
    id,
  )!.n;

function endOf(db: Database): End {
  const { id } = row<{ id: number }>(
    db,
    'SELECT coalesce(max(id), 0) AS id FROM revisions',
  )!;
  return { id, count: countUpTo(db, id), seq: readNode(db).seq };
}

/**
 * When the clean-up has taken something away since the first page, what replaced it can be newer than the end. Then
 * there is none, so that Home never misses both.
 */
function stillTrue(db: Database, end: End | null): End | null {
  return end !== null && countUpTo(db, end.id) === end.count ? end : null;
}

/**
 * First the removals and devices, then every revision the Facade has, also those that only its log keeps, then the
 * refused edits that Home has not confirmed. The marks of deleted conflicts are last: when the clean-up takes a revision
 * away between two pages, what it replaced is in a mark by then. What was saved since the first page is left out.
 */
export function allPage(
  db: Database,
  cursor: string | null,
  limits: PageLimits,
): AllPage {
  const { place, end: known } = splitCursor(cursor);
  const from = parseCursor(place);
  const end = cursor === null ? endOf(db) : stillTrue(db, known);
  const next = (place: string) => ({ ...page, next: withEnd(place, end) });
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
        return next(last === '' ? 'd.0' : `d.${last}`);
      }
      page.devices.push(record);
      last = record.device;
    }
  }
  if (from.kind === 'd' || from.kind === 'r') {
    let last = from.kind === 'r' ? from.id : 0;
    const all = storedRevisions(db, ['held', 'removed'], last);
    for (const { id, revision } of all) {
      if (end !== null && id > end.id) break;
      if (!budget.take(revision)) return next(`r.${last}`);
      page.revisions.push(revision);
      last = id;
    }
  }
  if (from.kind !== 'c') {
    let last = from.kind === 'e' ? from.seq : 0;
    for (const { seq, entry } of unconfirmedRefused(db, last)) {
      if (end !== null && seq > end.seq) break;
      if (!budget.take(entry)) return next(`e.${last}`);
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
