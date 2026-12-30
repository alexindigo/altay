// Opening the database of a node.
import { readNode } from '#altay/store/log.ts';
import { Store } from '#altay/store/store.ts';
import { DataFolder } from './data-folder.ts';
import { refuseNewerFile } from './newer-data.ts';
import type { Settings } from './settings.ts';

/** `parts` closes the store, and then gives the folder free. */
export function openStore(
  { data, role }: Pick<Settings, 'data' | 'role'>,
  parts: AsyncDisposableStack,
): Store {
  const folder = parts.use(DataFolder.open(data));
  refuseNewerFile(folder.database, role);
  return parts.adopt(
    new Store({ path: folder.database, role }),
    (store) => store.close(),
  );
}

/** Fails when the database does not answer. */
export async function readable(store: Store): Promise<void> {
  await store.read((db) => Promise.resolve(readNode(db)));
}
