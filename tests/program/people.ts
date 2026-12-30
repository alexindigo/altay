// People, devices and collections for tests, written straight into the store. Real ones are made in the web pages.
import type { CollectionType } from '#altay/contract/revision.ts';
import { toBase64 } from '#altay/crypto/bytes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { sealKeyring } from '#altay/crypto/keyring.ts';
import { newRoot } from '#altay/crypto/keys.ts';
import { saltOf } from '#altay/store/log.ts';
import { newPhrase } from '#altay/crypto/password.ts';
import {
  type HomeDevice,
  type NewCollection,
  writeAccess,
} from '#altay/store/access.ts';
import type { Store } from '#altay/store/store.ts';

export type Login = { username: string; password: string };

export function newCollection(
  type: CollectionType,
  displayName: string,
  components: string[] = [],
  path = `${displayName.toLowerCase()}-${newId().slice(0, 8)}`,
): NewCollection {
  return {
    id: newId(),
    path,
    type,
    index: toBase64(newRoot()),
    seals: [{ key: newId(), root: toBase64(newRoot()) }],
    props: {
      displayName,
      color: type === 'calendar' ? '#2f7d6b' : null,
      order: null,
      description: null,
      timezone: null,
      components,
    },
  };
}

/** A person with new collections. Every device may change all of them. Returns one login per device. */
export async function addPerson(
  store: Store,
  username: string,
  collections: NewCollection[],
  devices = 1,
): Promise<Login[]> {
  const account = newId();
  const logins: Login[] = [];
  const records: HomeDevice[] = [];
  for (let i = 0; i < devices; i++) {
    const phrase = newPhrase();
    const salt = store.look(saltOf)!;
    const attempt = { phrase, username, salt, address: null };
    const { verifier, unlock } = await store.logins.open(attempt);
    const fields = { device: newId(), version: 1, verifier };
    const record = await sealKeyring(unlock, fields, {
      account,
      username,
      collections: collections.map(({ props: _, ...roots }) => ({
        ...roots,
        access: 'write',
      })),
    });
    records.push({ record, unlock });
    logins.push({ username, password: phrase });
  }
  await writeAccess(store, {
    accounts: [{ id: account, username }],
    collections,
    devices: records,
  });
  return logins;
}
