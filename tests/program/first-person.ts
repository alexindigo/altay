// For tests only, and no part of the program: puts one person with a calendar, an address book and one device
// into the data folder of a Home that is not running, and prints what an app needs.
//
//   deno run -A tests/program/first-person.ts <data folder> [username]
import type { CollectionType } from '#altay/contract/revision.ts';
import { toBase64 } from '#altay/crypto/bytes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { sealKeyring } from '#altay/crypto/keyring.ts';
import { deviceKeys, newRoot } from '#altay/crypto/keys.ts';
import { formatPassword, newPassword } from '#altay/crypto/password.ts';
import { openStore } from '#altay/program/store.ts';
import { type NewCollection, writeAccess } from '#altay/store/access.ts';
import type { Store } from '#altay/store/store.ts';

export type FirstPerson = {
  username: string;
  password: string;
  calendar: string;
  contacts: string;
};

function newCollection(
  type: CollectionType,
  name: string,
  components: string[],
): NewCollection {
  return {
    id: newId(),
    path: `${name.toLowerCase()}-${newId().slice(0, 8)}`,
    type,
    index: toBase64(newRoot()),
    seals: [{ key: newId(), root: toBase64(newRoot()) }],
    props: {
      displayName: name,
      color: type === 'calendar' ? '#2f7d6b' : null,
      order: null,
      description: null,
      timezone: null,
      components,
    },
  };
}

export async function addFirstPerson(
  store: Store,
  username: string,
): Promise<FirstPerson> {
  const account = newId();
  const calendar = newCollection('calendar', 'Family', ['VEVENT']);
  const contacts = newCollection('contacts', 'Contacts', []);
  const secret = newPassword();
  const { verifier, unlock } = await deviceKeys(secret);
  const fields = { device: newId(), version: 1, verifier };
  const record = await sealKeyring(unlock, fields, {
    account,
    username,
    collections: [calendar, contacts].map(({ props: _, ...roots }) => ({
      ...roots,
      access: 'write',
    })),
  });
  await writeAccess(store, {
    accounts: [{ id: account, username }],
    collections: [calendar, contacts],
    devices: [{ record, unlock }],
  });
  return {
    username,
    password: formatPassword(secret),
    calendar: `/dav/calendars/${username}/${calendar.path}/`,
    contacts: `/dav/contacts/${username}/${contacts.path}/`,
  };
}

if (import.meta.main) {
  const [data, username = 'anna'] = Deno.args;
  if (data === undefined || !/^[a-z0-9]+$/.test(username)) {
    console.error('Usage: first-person.ts <data folder> [username]');
    Deno.exit(2);
  }
  await using parts = new AsyncDisposableStack();
  const store = openStore({ data, role: 'home' }, parts);
  console.log(JSON.stringify(await addFirstPerson(store, username), null, 2));
}
