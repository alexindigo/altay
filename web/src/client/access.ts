import type { Access } from '../../../src/contract/revision.ts';
import type {
  AccessDifference,
  AccessRow,
  CollectionView,
} from '../../../src/admin/types.ts';
import { firstName, listOf } from './format.ts';

export function accessWords(access: Access | null): string {
  if (access === null) return 'no access';
  return access === 'write' ? 'can change' : 'can view';
}

export function capital(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const level = (access: Access | null) =>
  access === null ? 0 : access === 'read' ? 1 : 2;

/** What the admin can give again: the higher of the two that the servers had, if that is more than now. */
export function grantable(difference: AccessDifference): Access | null {
  const { backup, away, now } = difference;
  const highest = level(backup) > level(away) ? backup : away;
  return level(highest) > level(now) ? highest : null;
}

/** Everyone who loses a collection when it is removed. */
export function losers(collection: CollectionView): string {
  return listOf(
    [
      collection.owner,
      ...collection.shares.map(({ person }) => person),
    ].map(({ name }) => firstName(name)),
  );
}

/** One access for all, or each group: `Work, Home: can change / Family: can view` */
export function deviceAccess(
  collections: AccessRow[],
): { note: string; value: string } {
  const change = collections.filter(({ access }) => access === 'write');
  const view = collections.filter(({ access }) => access === 'read');
  const names = (rows: AccessRow[]) => listOf(rows.map(({ name }) => name));
  if (!collections.length) {
    return { note: 'No calendars or address books', value: '' };
  }
  if (change.length && view.length) {
    return {
      note: `${names(change)}: can change / ${names(view)}: can view`,
      value: '',
    };
  }
  return {
    note: names(collections),
    value: capital(accessWords(collections[0].access)),
  };
}
