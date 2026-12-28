// The requests of real apps against a whole Home: HTTPS, the real store and the real reading of content.
// `tests/dav/clients.test.ts` looks at every property; here each app sets itself up and stays in step.
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
} from '@std/assert';
import { parseXml } from '#altay/dav/xml.ts';
import { type Client, clientOf } from '../dav/client-requests.ts';
import {
  type Answer,
  conditionOf,
  type Part,
  partsOf,
  valueOf,
  type World,
} from '../dav/harness.ts';
import { addPerson, type Login, newCollection } from './people.ts';
import { event, type Home, HomeFolder, ICS } from './setup.ts';

const HOME = '/dav/calendars/anna/';
const FAMILY = `${HOME}family-k3v9q2mt/`;
const PEOPLE = '/dav/contacts/anna/people-p7d2m4xw/';
const PRINCIPAL = '/dav/principals/anna/';
const UPPER = '7B0E6A54-2F1D-4C0B-9A57-0C9F0C1B2D11';
const LOWER = UPPER.toLowerCase();
const GONE = 'HTTP/1.1 404 Not Found';

/** Home as the client requests want it. They only use `port` and `send`. */
function worldOf(home: Home, person: Login): World {
  const send: World['send'] = async (method, path, call = {}) => {
    const response = await home.send(method, path, {
      headers: call.headers,
      body: call.body as string | undefined,
      person: call.user === null ? null : person,
    });
    const text = await response.text();
    const type = response.headers.get('content-type') ?? '';
    return {
      status: response.status,
      headers: response.headers,
      text,
      xml: text && type.startsWith('application/xml') ? parseXml(text) : null,
    };
  };
  return { port: home.ports.https, send } as World;
}

async function withClient(
  file: string,
  work: (client: Client, world: World) => Promise<void>,
): Promise<void> {
  await using folder = new HomeFolder();
  const [person] = await folder.prepare((store) =>
    addPerson(store, 'anna', [
      newCollection('calendar', 'Family', ['VEVENT'], 'family-k3v9q2mt'),
      newCollection('calendar', 'School', ['VEVENT'], 'school-m2c7x5qa'),
      newCollection('calendar', 'To do', ['VTODO'], 'todo-b8n4r6yz'),
      newCollection('contacts', 'People', [], 'people-p7d2m4xw'),
    ])
  );
  const lines = await folder.run(async (home) => {
    const world = worldOf(home, person);
    await work(await clientOf(world, file), world);
  });
  assertEquals(lines.filter((line) => line.includes(' error ')), []);
}

function only(answer: Answer): Part {
  const parts = partsOf(answer);
  assertEquals(parts.length, 1);
  return parts[0];
}

function tokenOf(answer: Answer): string {
  return /<d:sync-token>([^<]+)</.exec(answer.text)![1];
}

function at(answer: Answer, path: string): Part {
  return partsOf(answer).find(({ href }) => href === path)!;
}

async function save(world: World, uid: string, path: string) {
  const answer = await world.send('PUT', path, {
    body: event(uid, 'Lunch'),
    headers: ICS,
  });
  assertEquals(answer.status, 201);
  return answer.headers.get('etag')!;
}

Deno.test('iPhone and Mac: set up, then add, move and change', async () => {
  await withClient('ios-macos.http', async (send) => {
    assertEquals((await send('apple-01', {}, false)).status, 401);
    for (const id of ['apple-02', 'apple-03']) {
      const found = only(await send(id));
      assertEquals(valueOf(found, 'current-user-principal'), PRINCIPAL);
    }
    assertEquals((await send('apple-04')).status, 200);
    assertEquals(
      valueOf(only(await send('apple-05')), 'calendar-home-set'),
      HOME,
    );
    assertEquals(
      valueOf(only(await send('apple-06')), 'addressbook-home-set'),
      '/dav/contacts/anna/',
    );
    assertEquals((await send('apple-07')).status, 200);
    assertEquals(partsOf(await send('apple-08')).length, 4);
    for (const id of ['apple-09', 'apple-10']) {
      assertEquals(only(await send(id)).other.size, 0);
    }
    const family = at(await send('apple-08'), FAMILY);
    assertEquals(valueOf(family, 'calendar-color'), '#FD8208FF');

    const token = valueOf(only(await send('apple-12')), 'sync-token')!;
    const created = await send('apple-17');
    assertEquals(created.status, 201);
    const listed = only(await send('apple-13'));
    assertEquals(valueOf(listed, 'getetag'), created.headers.get('etag'));
    assertEquals(partsOf(await send('apple-14')), []);
    assertEquals(
      only(await send('apple-15', { token })).href,
      `${FAMILY}${UPPER}.ics`,
    );
    const [found, missing] = partsOf(await send('apple-16'));
    assertStringIncludes(valueOf(found, 'calendar-data')!, 'BEGIN:VEVENT');
    assertEquals(missing.status, GONE);
    assertEquals((await send('apple-18')).status, 201);
    assertEquals(partsOf(await send('apple-13')), []);

    assertEquals((await send('apple-19', { etag: '"unknown"' })).status, 412);
    assertEquals((await send('apple-20')).status, 201);
    assertEquals(partsOf(await send('apple-08')).length, 5);
    assertEquals((await send('apple-21')).status, 207);
  });
});

Deno.test('DAVx5: set up, sync, change and delete', async () => {
  await withClient('davx5.http', async (send, world) => {
    const start = only(await send('davx5-01'));
    assertEquals(valueOf(start, 'current-user-principal'), PRINCIPAL);
    assertEquals((await send('davx5-02')).status, 200);
    assertStringIncludes((await send('davx5-03')).text, '<d:bind/>');
    assertEquals((await send('davx5-04')).status, 404);
    assertEquals(only(await send('davx5-05')).other.size, 0);
    const contacts = await send('davx5-07', { token: '' });
    assertEquals(partsOf(contacts), []);
    const refused = await send('davx5-07', { token: 'urn:other:1' });
    assertEquals([refused.status, conditionOf(refused)], [
      403,
      'valid-sync-token',
    ]);
    const etag = await save(world, UPPER, `${FAMILY}${UPPER}.ics`);
    const fetched = only(await send('davx5-08'));
    assertEquals(valueOf(fetched, 'getetag'), etag);
    const changed = await send('davx5-09', { etag });
    assertEquals(changed.status, 204);
    assertEquals((await send('davx5-10', { etag })).status, 412);
    const next = changed.headers.get('etag')!;
    assertEquals((await send('davx5-10', { etag: next })).status, 204);
    assertEquals(partsOf(await send('davx5-06')), []);
  });
});

Deno.test('Thunderbird: set up, follow changes, save a contact', async () => {
  await withClient('thunderbird.http', async (send, world) => {
    assertEquals((await send('tb-01', {}, false)).status, 401);
    assertEquals(
      valueOf(only(await send('tb-01')), 'current-user-principal'),
      PRINCIPAL,
    );
    assertEquals(partsOf(await send('tb-02')).length, 4);
    assertEquals(only(await send('tb-03')).other.size, 0);
    assertEquals((await send('tb-04')).status, 200);
    const path = `${FAMILY}${LOWER}.ics`;
    const etag = await save(world, LOWER, path);
    const first = await send('tb-06');
    assertEquals(only(first).href, path);
    const token = tokenOf(first);
    assertEquals(partsOf(await send('tb-05', { token })), []);
    assertEquals(valueOf(only(await send('tb-07')), 'getetag'), etag);
    assertEquals((await send('tb-08')).status, 200);
    assertEquals((await world.send('DELETE', path)).status, 204);
    assertEquals((await send('tb-08')).status, 404);
    assertEquals(only(await send('tb-05', { token })).status, GONE);
    assertEquals((await send('tb-09')).status, 207);
    const before = tokenOf(await send('tb-11', { token: '' }));
    assertEquals((await send('tb-10')).status, 201);
    const change = only(await send('tb-11', { token: before }));
    assert(change.href.startsWith(PEOPLE));
    assertEquals((await send('tb-12')).status, 204);
  });
});

Deno.test('KDE: set up and follow changes', async () => {
  await withClient('kde.http', async (send, world) => {
    assertEquals(
      valueOf(only(await send('kde-01')), 'current-user-principal'),
      PRINCIPAL,
    );
    const calendar = async () => at(await send('kde-02'), FAMILY);
    const before = await calendar();
    assertEquals(before.other.has('sync-token'), true);
    const path = `${FAMILY}a.ics`;
    const saved = await world.send('PUT', path, {
      headers: ICS,
      body: event('a', 'Lunch').replaceAll(':20260105T', ':20261227T'),
    });
    assertEquals(saved.status, 201);
    const token = valueOf(before, 'getctag')!;
    assertNotEquals(valueOf(await calendar(), 'getctag'), token);
    assertEquals(only(await send('kde-04')).href, path);
    assertEquals(only(await send('kde-03', { token })).href, path);
    const refused = await send('kde-03', { token: 'urn:altay:sync:1:old' });
    assertEquals(refused.status, 403);
    assertEquals(conditionOf(refused), 'valid-sync-token');
  });
});

Deno.test('GNOME: set up, follow changes and delete', async () => {
  await withClient('gnome.http', async (send, world) => {
    assertEquals((await send('gnome-01', {}, false)).status, 401);
    assertEquals((await send('gnome-01')).status, 200);
    assertEquals(
      valueOf(only(await send('gnome-02')), 'current-user-principal'),
      PRINCIPAL,
    );
    const token = valueOf(only(await send('gnome-03')), 'getctag')!;
    const path = `${FAMILY}${LOWER}.ics`;
    const etag = await save(world, LOWER, path);
    for (const id of ['gnome-04', 'gnome-05', 'gnome-06']) {
      assertEquals(only(await send(id, { token })).href, path);
    }
    const read = await send('gnome-07');
    assertEquals([read.status, read.headers.get('etag')], [200, etag]);
    assertEquals((await send('gnome-08', { etag })).status, 204);
    assertEquals((await send('gnome-07')).status, 404);
  });
});
