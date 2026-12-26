// Sync tokens. See the Home-Facade API, section 11.1.
import type { Cut, Id } from '#altay/contract/ids.ts';
import { isId, parsePosition } from '#altay/crypto/ids.ts';
import { type Database, row } from './database.ts';
import { contains, hasProcessed, latestOf, readNode } from './log.ts';
import type { Store } from './store.ts';

export type Token = {
  id: Id;
  view: Id;
  pos: number;
  home: Cut;
  facade: Cut;
};

const PREFIX = 'urn:altay:sync:1:';

export function formatToken({ id, view, pos, home, facade }: Token): string {
  return `${PREFIX}${id}:${view}:${pos}:${home ?? '-'}:${facade ?? '-'}`;
}

/** `null` for everything that `formatToken` cannot have made. */
export function parseToken(text: string): Token | null {
  if (!text.startsWith(PREFIX)) return null;
  const parts = text.slice(PREFIX.length).split(':');
  if (parts.length !== 5) return null;
  const [id, view, digits, home, facade] = parts;
  const pos = Number(digits);
  const valid = isId(id) && isId(view) && /^(0|[1-9][0-9]*)$/.test(digits) &&
    Number.isSafeInteger(pos) && isCut(home) && isCut(facade);
  if (!valid) return null;
  return { id, view, pos, home: toCut(home), facade: toCut(facade) };
}

function isCut(text: string): boolean {
  return text === '-' || parsePosition(text) !== null;
}

function toCut(text: string): Cut {
  return text === '-' ? null : text;
}

/** Read it in the same view as the data it describes. */
export function tokenOf(store: Store, db: Database, collection: Id): Token {
  return {
    id: collection,
    view: store.view,
    pos: latestPos(db, collection),
    ...latestOf(db, collection),
  };
}

/**
 * The latest change in this collection (amendment 10), so that a write elsewhere leaves the token alone.
 * The clean-up counts as one when it removes an object, or a new token would be older than the floor.
 */
function latestPos(db: Database, collection: Id): number {
  return row<{ pos: number }>(
    db,
    `SELECT max(coalesce((SELECT max(pos) FROM objects WHERE collection = ?1), 0),
       coalesce((SELECT floor FROM collections WHERE id = ?1), 0)) AS pos`,
    collection,
  )!.pos;
}

/** False when the token contains a position that this node has not processed (11.3). */
export function covers(store: Store, db: Database, token: Token): boolean {
  const { home, facade } = token;
  const [own, other] = store.role === 'home' ? [home, facade] : [facade, home];
  return contains(db, own) && hasProcessed(db, other);
}

/** Can this node tell what changed since the token? */
export function isAccepted(
  store: Store,
  db: Database,
  collection: Id,
  token: Token,
): boolean {
  if (token.id !== collection || token.view !== store.view) return false;
  const floor = row<{ floor: number }>(
    db,
    'SELECT floor FROM collections WHERE id = ?',
    collection,
  )?.floor ?? 0;
  return token.pos >= floor && token.pos <= readNode(db).pos;
}

/** For the condition of a write: nothing in the collection changed since the token. */
export function isCurrent(
  store: Store,
  db: Database,
  collection: Id,
  text: string,
): boolean {
  const token = parseToken(text);
  if (token === null || !isAccepted(store, db, collection, token)) return false;
  const { home, facade } = latestOf(db, collection);
  return token.home === home && token.facade === facade &&
    row(
        db,
        'SELECT 1 FROM objects WHERE collection = ? AND pos > ?',
        collection,
        token.pos,
      ) === undefined;
}
