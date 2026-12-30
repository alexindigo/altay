import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  equal,
} from '@std/assert';
import { databaseIn } from '#altay/program/data-folder.ts';
import { run } from '#altay/store/database.ts';
import { StartError } from '#altay/program/start-error.ts';
import { Browser, type Web } from '../admin/web.ts';
import { addDevice, browserAt, calendarOf, setUp, until } from './household.ts';
import { event, HomeFolder, ICS, NAME } from './setup.ts';

Deno.test('an app saves an event over HTTPS and finds it after a restart', async () => {
  await using folder = new HomeFolder();
  const { calendar } = await folder.addPerson();
  const path = `${calendar}lunch.ics`;
  const body = event('lunch', 'Lunch');
  let etag: string | null = null;
  await folder.run(async ({ send }) => {
    const saved = await send('PUT', path, { body, headers: ICS });
    assertEquals([saved.status, await saved.text()], [201, '']);
    etag = saved.headers.get('etag');
  });
  await folder.run(async ({ send }) => {
    const found = await send('GET', path);
    assertEquals([found.status, await found.text()], [200, body]);
    assertEquals(found.headers.get('etag'), etag);
    const list = await send('PROPFIND', calendar, { headers: { depth: '1' } });
    assertStringIncludes(await list.text(), path);
  });
});

Deno.test('from an empty folder to a device that syncs', async () => {
  await using folder = new HomeFolder();
  const code = (lines: string[]) =>
    lines.map((line) => / setup code=(\S+)$/.exec(line)?.[1]).find(Boolean);
  await folder.run(async (home) => {
    // Everything that a person does in the pages, over plain HTTP in the home network.
    const browser = new Browser(
      { origin: `http://127.0.0.1:${home.ports.http}` } as Web,
    );
    assertEquals(await browser.call('GET /session'), { state: 'setup' });
    const { person } = await browser.call('POST /setup', {
      body: {
        code: code(home.log)!,
        person: { name: 'Anna', username: 'anna', password: 'a long password' },
        calendar: { name: 'Family', color: '#2f7d6b' },
      },
    });
    const { publicName, certificate } = await browser.call('GET /server');
    assertEquals([publicName, certificate.state], [NAME, 'ready']);
    const { password, server } = await browser.call('POST /devices', {
      body: { person: person.id, kind: 'davx5' },
    });
    assertStringIncludes(server, `https://${NAME}`);

    const phone = { username: 'anna', password };
    const found = await home.send('PROPFIND', '/dav/calendars/anna/', {
      person: phone,
      headers: { depth: '1' },
    });
    const text = await found.text();
    assertStringIncludes(text, '<d:displayname>Family</d:displayname>');
    const path = /<d:href>(\/dav\/calendars\/anna\/[^<]+\/)</.exec(text)![1];
    const saved = await home.send('PUT', `${path}a.ics`, {
      person: phone,
      headers: ICS,
      body: event('a', 'Lunch'),
    });
    assertEquals(saved.status, 201);
  });
  const lines = await folder.run(() => Promise.resolve());
  assertEquals(code(lines), undefined);
});

Deno.test('who only reads changes nothing on the disk, and is seen all the same', async () => {
  await using folder = new HomeFolder();
  const database = databaseIn(folder.data);
  const files = () =>
    ['', '-wal'].map((end) => Deno.readFileSync(`${database}${end}`));
  const seenIn = async (browser: Browser) => {
    const { devices } = await browser.call('GET /devices');
    return devices.map(({ lastSeen }) => lastSeen);
  };
  let cookie: string | null = null;
  let seen: (number | null)[] = [];
  await folder.run(async (home) => {
    const browser = await setUp(home);
    cookie = browser.cookie;
    const person = await addDevice(browser);
    assertEquals(await seenIn(browser), [null]);
    // Only the first connection of a device is written, at once.
    const calendar = await calendarOf({ send: home.send }, person);
    const before = files();
    const list = await home.send('PROPFIND', calendar, {
      person,
      headers: { depth: '1' },
    });
    await list.body?.cancel();
    assertEquals(list.status, 207);
    seen = await seenIn(browser);
    assert(seen[0] !== null);
    // Not `assertEquals`: it would try to show the difference.
    files().forEach((bytes, index) => assert(equal(bytes, before[index])));
  });
  // The time is not lost when Home is stopped.
  await folder.run(async (home) => {
    const browser = browserAt(home);
    browser.cookie = cookie;
    assertEquals(await seenIn(browser), seen);
  });
});

Deno.test('without the password there is no answer', async () => {
  await using folder = new HomeFolder();
  const person = await folder.addPerson();
  await folder.run(async ({ send }) => {
    for (const wrong of [null, { ...person, password: 'wrong' }]) {
      const answer = await send('PROPFIND', '/dav/', { person: wrong });
      await answer.body?.cancel();
      assertEquals(answer.status, 401);
      assert(answer.headers.has('www-authenticate'));
    }
  });
});

Deno.test('calendars are refused without encryption, and the pages are not', async () => {
  await using folder = new HomeFolder();
  const { calendar } = await folder.addPerson();
  await folder.run(async ({ ports }) => {
    const at = `http://127.0.0.1:${ports.http}`;
    for (const path of ['/', '/.well-known/caldav', '/dav/', calendar]) {
      const refused = await fetch(at + path, { method: 'PROPFIND' });
      assertEquals(refused.status, 403);
      assertStringIncludes(await refused.text(), 'https://');
    }
    const pages = await fetch(`${at}/health`);
    assertEquals([pages.status, await pages.text()], [200, 'ok\n']);
  });
});

Deno.test('the log has no names, paths, passwords or content', async () => {
  await using folder = new HomeFolder();
  const { calendar, password } = await folder.addPerson();
  const lines = await folder.run(async ({ send }) => {
    const body = event('secret-uid', 'Secret title');
    await send('PUT', `${calendar}hidden.ics`, { body, headers: ICS });
    await send('PUT', `${calendar}broken.ics`, { body: 'x', headers: ICS });
  });
  const text = lines.join('\n');
  assertStringIncludes(text, 'request method=PUT status=201');
  for (
    const word of ['anna', password, 'dav/', 'hidden', 'ecret', folder.dir]
  ) {
    assert(!text.includes(word));
  }
});

Deno.test('a start that fails leaves nothing open', async () => {
  await using folder = new HomeFolder();
  using taken = Deno.listen({ hostname: '127.0.0.1', port: 0 });
  const { port } = taken.addr;
  folder.environment.ALTAY_HTTP_PORT = String(port);
  const error = await assertRejects(
    () => folder.run(() => Promise.resolve()),
    StartError,
    `Port ${port}`,
  );
  assertEquals(error.event, 'port-in-use');
  folder.environment.ALTAY_HTTP_PORT = '0';
  await folder.run(() => Promise.resolve());
});

Deno.test('a shorter time for conflicts deletes older ones without a restart', async () => {
  await using folder = new HomeFolder();
  let secret: string | null = null;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    const person = await addDevice(browser);
    const node = { send: home.send };
    const path = `${await calendarOf(node, person)}a.ics`;
    const put = async (title: string, headers = {}) => {
      const { status } = await home.send('PUT', path, {
        person,
        body: event('a', title),
        headers: { ...ICS, ...headers },
      });
      return status;
    };
    assertEquals(await put('Lunch'), 201);
    assertEquals(await put('Refused', { 'if-match': '"old"' }), 412);
    assertEquals((await browser.call('GET /conflicts')).refused.length, 1);
    secret = browser.cookie;
  });
  await folder.prepare((store) =>
    store.write((db) => {
      const twoDays = 2 * 24 * 60 * 60 * 1000;
      store.commit(() =>
        run(db, 'UPDATE refused SET learned = learned - ?', twoDays)
      );
      return Promise.resolve();
    })
  );
  await folder.run(async (home) => {
    const browser = browserAt(home);
    browser.cookie = secret;
    const count = async () =>
      (await browser.call('GET /conflicts')).refused.length;
    assertEquals(await count(), 1);
    await browser.call('PUT /settings', { body: { conflictDays: 1 } });
    await until(async () => await count() === 0, 'the clean-up');
  });
});
