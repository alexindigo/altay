// Who has access after a full exchange. See the Home-Facade API, section 10.1. Pure functions.
import type { Id } from '#altay/contract/ids.ts';
import type {
  Access,
  CollectionRoots,
  CollectionType,
  KeyringEntry,
} from '#altay/contract/revision.ts';

/** What Home knows about a collection, with every root of both nodes. */
export type Known = CollectionRoots & { path: string; type: CollectionType };

/** Adds the roots of a keyring that are missing here, at the end of the list (10.1, "Keys"). */
export function takeRoots(
  known: Map<Id, Known>,
  entries: readonly KeyringEntry[],
): void {
  for (const { id, path, type, index, seals } of entries) {
    const own = known.get(id) ?? { path, type, index, seals: [] };
    const missing = seals.filter(({ key }) =>
      own.seals.every((seal) => seal.key !== key)
    );
    known.set(id, { ...own, seals: [...own.seals, ...missing] });
  }
}

export type Rollback = {
  /** Collections Home knew when it noticed this rollback. */
  knew: ReadonlySet<Id>;
  /** Collections of which the Facade has anything. */
  has: ReadonlySet<Id>;
};

export type Difference = {
  collection: Id;
  home: Access | null;
  facade: Access | null;
  result: Access | null;
};

/** The table "Access" of 10.1 for one device that both nodes know, without removed collections. */
export function decideAccess(
  home: ReadonlyMap<Id, Access>,
  facade: ReadonlyMap<Id, Access>,
  { knew, has }: Rollback,
): Difference[] {
  return [...new Set([...home.keys(), ...facade.keys()])].map((collection) => {
    const mine = home.get(collection) ?? null;
    const theirs = facade.get(collection) ?? null;
    let result: Access | null = null;
    if (mine !== null && theirs !== null) {
      result = mine === 'write' && theirs === 'write' ? 'write' : 'read';
    } else if (mine !== null && !has.has(collection)) result = mine;
    else if (theirs !== null && !knew.has(collection)) result = theirs;
    return { collection, home: mine, facade: theirs, result };
  });
}

export function accessIn(
  entries: readonly KeyringEntry[],
  gone: ReadonlySet<Id>,
): Map<Id, Access> {
  return new Map(
    entries.filter(({ id }) => !gone.has(id))
      .map(({ id, access }) => [id, access]),
  );
}

/** The entries of a keyring with all roots that Home has now. */
export function entriesFor(
  access: ReadonlyMap<Id, Access>,
  known: ReadonlyMap<Id, Known>,
): KeyringEntry[] {
  return [...access].map(([id, access]) => ({ ...known.get(id)!, id, access }));
}

/** Same collections, paths, access and roots, in any order of the collections. */
export function sameEntries(
  a: readonly KeyringEntry[],
  b: readonly KeyringEntry[],
): boolean {
  const text = (entries: readonly KeyringEntry[]) =>
    entries.map(({ id, path, access, seals }) =>
      [id, path, access, ...seals.map(({ key }) => key)].join(' ')
    ).sort().join('\n');
  return text(a) === text(b);
}

/** A free path for a recovered collection, whose own one may be taken (10.1). `suffix` has 8 characters. */
export function freePath(
  path: string,
  isTaken: (path: string) => boolean,
  suffix: () => string,
): string {
  let free = path;
  while (isTaken(free)) free = `${path.slice(0, 55)}-${suffix()}`;
  return free;
}
