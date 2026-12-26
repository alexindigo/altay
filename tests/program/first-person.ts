// For tests only, and no part of the program: puts one person with a calendar, an address book and two
// devices into the data folder of a Home that is not running, and prints what an app needs. Each device has a
// password of its own: Altay tells them apart by it.
//
//   deno run -A tests/program/first-person.ts <data folder> [username]
import { openStore } from '#altay/program/store.ts';
import type { Store } from '#altay/store/store.ts';
import { addPerson, type Login, newCollection } from './people.ts';

export type FirstPerson = Login & {
  secondPassword: string;
  calendar: string;
  contacts: string;
};

export async function addFirstPerson(
  store: Store,
  username: string,
): Promise<FirstPerson> {
  const calendar = newCollection('calendar', 'Family', ['VEVENT']);
  const contacts = newCollection('contacts', 'Contacts');
  const [first, second] = await addPerson(
    store,
    username,
    [calendar, contacts],
    2,
  );
  return {
    ...first,
    secondPassword: second.password,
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
