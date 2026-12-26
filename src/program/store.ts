// Opening the database of a node.
import { Store } from '#altay/store/store.ts';
import { DataFolder } from './data-folder.ts';
import type { Settings } from './settings.ts';

/** `parts` closes the store, and then gives the folder free. */
export function openStore(
  { data, role }: Pick<Settings, 'data' | 'role'>,
  parts: AsyncDisposableStack,
): Store {
  const folder = parts.use(DataFolder.open(data));
  return parts.adopt(
    new Store({ path: folder.database, role }),
    (store) => store.close(),
  );
}
