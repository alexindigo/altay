// The requests of real apps, in the order in which the apps send them.
import {
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
} from '@std/assert';
import { type Client, clientOf, parseRequests } from './client-requests.ts';
import {
  type Answer,
  conditionOf,
  type Part,
  partsOf,
  put,
  valueOf,
  withServer,
  type World,
} from './harness.ts';
import { card, event, family } from './samples.ts';

const HOME = '/dav/calendars/anna/';
const FAMILY = `${HOME}family-k3v9q2mt/`;
const PEOPLE = '/dav/contacts/anna/people-p7d2m4xw/';
const UPPER = '7B0E6A54-2F1D-4C0B-9A57-0C9F0C1B2D11';
const LOWER = UPPER.toLowerCase();
const PRINCIPAL = '/dav/principals/anna/';
const GONE = 'HTTP/1.1 404 Not Found';

async function withClient(
  file: string,
  run: (client: Client, world: World) => Promise<void>,
  role: 'home' | 'facade' = 'home',
): Promise<void> {
  const vault = family({ role });
  vault.addCollection('anna', 'calendar', 'family-k3v9q2mt', {
    displayName: 'Family',
    components: ['VEVENT'],
  });
  vault.addCollection('anna', 'calendar', 'school-m2c7x5qa');
  vault.addCollection('anna', 'calendar', 'todo-b8n4r6yz', {
    components: ['VTODO'],
  });
  vault.addCollection('anna', 'contacts', 'people-p7d2m4xw');
  await withServer(
    async (world) => await run(await clientOf(world, file), world),
    { role },
    vault,
  );
}

function only(answer: Answer): Part {
  const parts = partsOf(answer);
  assertEquals(parts.length, 1);
  return parts[0];
}

function at(answer: Answer, path: string): Part {
  const part = partsOf(answer).find(({ href }) => href === path);
  if (part === undefined) throw new Error(`nothing for ${path}`);
  return part;
}

function tokenOf(answer: Answer): string {
  return /<d:sync-token>([^<]+)</.exec(answer.text)![1];
}

/** Every property that was asked for is there, with 200 or with 404. */
function requireNamed(part: Part, count: number): void {
  assertEquals(part.found.size + part.other.size, count);
  for (const status of part.other.values()) assertEquals(status, GONE);
}

Deno.test('request files may have either line end', () => {
  const text =
    '### a-1 title\n# source: x\nPUT /dav/ HTTP/1.1\nHost: h\n\nx\ny\n';
  const [request] = parseRequests(text);
  assertEquals([request.headers.host, request.body], ['h', 'x\ny']);
  assertEquals(parseRequests(text.replaceAll('\n', '\r\n')), [request]);
});

Deno.test('Apple: finding the account', async () => {
  await withClient('ios-macos.http', async (send) => {
    const first = await send('apple-01', {}, false);
    assertEquals(first.status, 401);
    assertEquals(
      first.headers.get('www-authenticate'),
      'Basic realm="Altay", charset="UTF-8"',
    );
    for (const id of ['apple-02', 'apple-03']) {
      const part = only(await send(id));
      requireNamed(part, 3);
      assertEquals(valueOf(part, 'current-user-principal'), PRINCIPAL);
      assertEquals(valueOf(part, 'principal-URL'), PRINCIPAL);
    }
    const options = await send('apple-04');
    assertEquals(options.status, 200);
    assertStringIncludes(options.headers.get('dav')!, 'calendar-access');
    assertStringIncludes(options.headers.get('dav')!, 'addressbook');
    assertEquals(options.headers.has('allow'), true);
    const calendar = only(await send('apple-05'));
    requireNamed(calendar, 13);
    assertEquals(valueOf(calendar, 'calendar-home-set'), HOME);
    assertEquals(calendar.other.has('schedule-inbox-URL'), true);
    const contacts = only(await send('apple-06'));
    requireNamed(contacts, 8);
    assertEquals(
      valueOf(contacts, 'addressbook-home-set'),
      '/dav/contacts/anna/',
    );
    assertEquals((await send('apple-07')).status, 200);
    const delegates = only(await send('apple-21'));
    assertEquals([...delegates.other.keys()], [
      'calendar-proxy-read-for',
      'calendar-proxy-write-for',
    ]);
  });
});

Deno.test('Apple: calendars and their settings', async () => {
  await withClient('ios-macos.http', async (send) => {
    const homes = await send('apple-08');
    for (const part of partsOf(homes)) requireNamed(part, 38);
    assertEquals(at(homes, HOME).other.get('sync-token'), GONE);
    assertEquals(at(homes, FAMILY).found.has('sync-token'), true);
    assertEquals(
      only(await send('apple-09')).found.has('calendar-color'),
      true,
    );
    assertEquals(
      only(await send('apple-10')).found.has('calendar-order'),
      true,
    );
    assertEquals([...only(await send('apple-11')).other], [
      ['default-alarm-vevent-datetime', 'HTTP/1.1 403 Forbidden'],
    ]);
    const poll = only(await send('apple-12'));
    assertEquals(valueOf(poll, 'getctag'), valueOf(poll, 'sync-token'));
    const again = await send('apple-08');
    assertEquals(valueOf(at(again, FAMILY), 'calendar-color'), '#FD8208FF');
    assertEquals(valueOf(at(again, FAMILY), 'calendar-order'), '0');
  });
});

Deno.test('Apple: events, tasks and contacts', async () => {
  await withClient('ios-macos.http', async (send, world) => {
    const token = valueOf(only(await send('apple-12')), 'sync-token')!;
    const created = await send('apple-17');
    assertEquals(created.status, 201);
    const etag = created.headers.get('etag')!;
    const path = `${FAMILY}${UPPER}.ics`;
    assertEquals((await send('apple-17')).status, 412);
    const listed = only(await send('apple-13'));
    assertEquals([listed.href, valueOf(listed, 'getetag')], [path, etag]);
    const undated = event('t').replaceAll('VEVENT', 'VTODO')
      .replace(/DTSTART.*\r\n/, '');
    await put(world, `${HOME}todo-b8n4r6yz/t.ics`, undated);
    assertEquals(
      valueOf(only(await send('apple-14')), 'getcontenttype'),
      'text/calendar; charset=utf-8',
    );
    const changes = await send('apple-15', { token });
    assertEquals(only(changes).href, path);
    assertEquals(tokenOf(changes) === token, false);
    const [found, missing] = partsOf(await send('apple-16'));
    assertStringIncludes(
      valueOf(found, 'calendar-data')!,
      'DTSTART;TZID=Europe/Berlin:20270110T100000\n',
    );
    assertEquals([missing.status, missing.other.size], [GONE, 0]);
    assertEquals((await send('apple-18')).status, 201);
    assertEquals((await world.send('GET', path)).status, 404);
    const moved = `${HOME}school-m2c7x5qa/${UPPER}.ics`;
    assertEquals((await world.send('GET', moved)).status, 200);
    const contact = `${PEOPLE}3C1F8E7A-55D0-4B7C-8E0A-6A2B9D4C7F10.vcf`;
    const old = await put(
      world,
      contact,
      'BEGIN:VCARD\nVERSION:3.0\nUID:3C1F8E7A-55D0-4B7C-8E0A-6A2B9D4C7F10\n' +
        'FN:P\nEND:VCARD\n',
    );
    const changed = await send('apple-19', { etag: old });
    assertEquals(changed.status, 204);
    assertEquals(changed.headers.has('etag'), true);
    assertEquals((await send('apple-19', { etag: old })).status, 412);
  });
});

Deno.test('Apple: a new calendar, on Home only', async () => {
  await withClient('ios-macos.http', async (send, world) => {
    assertEquals((await send('apple-20')).status, 201);
    const { text } = await world.send('PROPFIND', HOME, {
      headers: { depth: '1' },
    });
    assertStringIncludes(text, '<d:displayname>Garden</d:displayname>');
  });
  await withClient('ios-macos.http', async (send) => {
    assertEquals((await send('apple-20')).status, 403);
  }, 'facade');
});

Deno.test('DAVx5', async () => {
  await withClient('davx5.http', async (send, world) => {
    assertEquals(
      valueOf(only(await send('davx5-01')), 'current-user-principal'),
      PRINCIPAL,
    );
    const options = await send('davx5-02');
    assertStringIncludes(options.headers.get('dav')!, 'calendar-access');
    assertStringIncludes(
      (await send('davx5-03')).text,
      '<d:privilege><d:bind/></d:privilege>',
    );
    assertEquals((await send('davx5-04')).status, 404);
    world.vault.setBehind(60);
    const wait = await send('davx5-04');
    assertEquals([wait.status, wait.headers.get('retry-after')], [503, '60']);
    world.vault.setBehind(null);
    const start = only(await send('davx5-05'));
    assertEquals(start.other.size, 0);
    const path = `${FAMILY}${UPPER}.ics`;
    const etag = await put(world, path, event(UPPER, '20270110T100000Z'));
    await put(world, `${FAMILY}old.ics`, event('old', '20260101T100000Z'));
    const listed = only(await send('davx5-06'));
    assertEquals([listed.href, valueOf(listed, 'getetag')], [path, etag]);
    const contacts = await send('davx5-07', { token: '' });
    assertEquals(contacts.status, 207);
    assertEquals(
      partsOf(await send('davx5-07', { token: tokenOf(contacts) })),
      [],
    );
    world.vault.newView();
    const refused = await send('davx5-07', { token: tokenOf(contacts) });
    assertEquals([refused.status, conditionOf(refused)], [
      403,
      'valid-sync-token',
    ]);
    const fetched = only(await send('davx5-08'));
    assertEquals(valueOf(fetched, 'getetag'), etag);
    assertStringIncludes(valueOf(fetched, 'calendar-data')!, UPPER);
    const changed = await send('davx5-09', { etag });
    assertEquals(changed.status, 204);
    assertEquals((await send('davx5-10', { etag })).status, 412);
    const next = changed.headers.get('etag')!;
    assertEquals((await send('davx5-10', { etag: next })).status, 204);
  });
  await withClient('davx5.http', async (send) => {
    const home = at(await send('davx5-03'), HOME);
    const set = home.found.get('current-user-privilege-set')!;
    assertEquals(set.children.length, 1);
  }, 'facade');
});

Deno.test('Thunderbird', async () => {
  await withClient('thunderbird.http', async (send, world) => {
    assertEquals((await send('tb-01', {}, false)).status, 401);
    const place = only(await send('tb-01'));
    assertEquals(place.found.has('resourcetype'), true);
    assertEquals(valueOf(place, 'current-user-principal'), PRINCIPAL);
    for (const part of partsOf(await send('tb-02'))) {
      assertEquals(part.found.has('resourcetype'), true);
    }
    assertEquals(only(await send('tb-03')).other.size, 0);
    const options = await send('tb-04');
    assertEquals(options.status, 200);
    assertEquals(options.headers.get('dav')!.includes('schedule'), false);
    const path = `${FAMILY}${LOWER}.ics`;
    const etag = await put(world, path, event(LOWER));
    const first = await send('tb-06');
    assertEquals(only(first).href, path);
    const token = tokenOf(first);
    assertEquals(partsOf(await send('tb-05', { token })), []);
    assertEquals(valueOf(only(await send('tb-07')), 'getetag'), etag);
    assertEquals((await send('tb-08')).status, 200);
    await world.send('DELETE', path);
    assertEquals((await send('tb-08')).status, 404);
    assertEquals(only(await send('tb-07')).status, GONE);
    assertEquals(only(await send('tb-05', { token })).status, GONE);
    const versions = (await send('tb-09')).text.match(/version="[^"]+"/g);
    assertEquals(versions, ['version="1.0"', 'version="3.0"']);
    const empty = tokenOf(await send('tb-11', { token: '' }));
    assertEquals((await send('tb-10')).status, 201);
    assertEquals((await send('tb-10')).status, 204);
    const change = only(await send('tb-11', { token: empty }));
    assertEquals([...change.other.keys()], ['address-data']);
    assertEquals((await send('tb-12')).status, 204);
  });
});

Deno.test('KDE', async () => {
  await withClient('kde.http', async (send, world) => {
    assertEquals(
      valueOf(only(await send('kde-01')), 'current-user-principal'),
      PRINCIPAL,
    );
    const calendar = at(await send('kde-02'), FAMILY);
    assertEquals([...calendar.other.keys()], [
      'calendar-color',
      'sync-token',
      'transports',
      'topic',
      'supported-triggers',
    ]);
    const book = at(await send('kde-05'), PEOPLE);
    assertEquals([...book.other.keys()], ['sync-token']);
    await put(world, `${FAMILY}a.ics`, event('a', '20261227T100000Z'));
    const part = only(await send('kde-04'));
    assertEquals(part.href, `${FAMILY}a.ics`);
    assertEquals([...part.found.keys()], ['getetag', 'resourcetype']);
  });
});

Deno.test('KDE sees after a restart that something may have changed', async () => {
  await withClient('kde.http', async (send, world) => {
    for (const [id, path] of [['kde-02', FAMILY], ['kde-05', PEOPLE]]) {
      const tag = async () => valueOf(at(await send(id), path), 'getctag');
      const before = await tag();
      assertEquals(await tag(), before);
      world.vault.newView();
      assertNotEquals(await tag(), before);
    }
  });
});

Deno.test('KDE with a token from before a restart gets everything and a new token', async () => {
  await withClient('kde.http', async (send, world) => {
    for (
      const [id, item, body] of [
        ['kde-03', `${FAMILY}a.ics`, event('a')],
        ['kde-06', `${PEOPLE}p.vcf`, card('p', 'Paula Example')],
      ]
    ) {
      const token = tokenOf(await send(id, { token: '' }));
      const etag = await put(world, item, body);
      assertEquals(only(await send(id, { token })).href, item);
      world.vault.newView();
      const answer = await send(id, { token });
      assertEquals(answer.status, 207);
      const part = only(answer);
      assertEquals([part.href, valueOf(part, 'getetag')], [item, etag]);
      assertNotEquals(tokenOf(answer), token);
      const next = await send(id, { token: tokenOf(answer) });
      assertEquals([next.status, partsOf(next)], [207, []]);
      // Not when a newer state is known elsewhere: the list would be older than what KDE has.
      world.vault.setBehind(60);
      const newer = tokenOf(answer).replace(/\d+$/, '99');
      assertEquals((await send(id, { token: newer })).status, 503);
      world.vault.setBehind(null);
    }
  });
});

Deno.test('KDE changes or deletes an event that it has just moved', async () => {
  for (const id of ['kde-08', 'kde-09']) {
    await withClient('kde.http', async (send, world) => {
      const name = '1798324908.R202.ics';
      const etag = await put(world, `${FAMILY}${name}`, event('k-new'));
      assertEquals((await send('kde-07')).status, 201);
      assertEquals((await send(id, { etag })).status, 204);
      const now = await world.send('GET', `${HOME}school-m2c7x5qa/${name}`);
      assertEquals(now.status, id === 'kde-08' ? 200 : 404);
      if (id === 'kde-08') assertStringIncludes(now.text, 'After the move');
      assertEquals(world.vault.refused, []);
    });
  }
});

Deno.test('GNOME', async () => {
  await withClient('gnome.http', async (send, world) => {
    assertEquals((await send('gnome-01', {}, false)).status, 401);
    const options = await send('gnome-01');
    assertEquals(options.status, 200);
    assertStringIncludes(options.headers.get('dav')!, 'calendar-access');
    assertEquals(
      valueOf(only(await send('gnome-02')), 'current-user-principal'),
      PRINCIPAL,
    );
    const token = valueOf(only(await send('gnome-03')), 'getctag')!;
    const path = `${FAMILY}${LOWER}.ics`;
    const etag = await put(world, path, event(LOWER));
    assertEquals(only(await send('gnome-04', { token })).href, path);
    // The other node knows a newer state: the list without a token waits too.
    world.vault.setBehind(60);
    const newer = token.replace(/\d+$/, '99');
    assertEquals((await send('gnome-04', { token: newer })).status, 503);
    assertEquals((await send('gnome-05')).status, 503);
    assertEquals((await send('gnome-06')).status, 503);
    world.vault.setBehind(null);
    for (const id of ['gnome-05', 'gnome-06']) {
      assertEquals(only(await send(id)).href, path);
    }
    const read = await send('gnome-07');
    assertEquals([read.status, read.headers.get('etag')], [200, etag]);
    assertEquals((await send('gnome-08', { etag })).status, 204);
    assertEquals((await send('gnome-07')).status, 404);
  });
});
