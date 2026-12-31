// The net below amendment 38 of the Home-Facade API: phones keep a calendar that has lost its properties, the log says
// so once, and the admin gives it a name again.
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { rows } from '#altay/store/database.ts';
import type { Id } from '#altay/contract/ids.ts';
import { loseProps } from '../store/setup.ts';
import { addDevice, browserAt, PASSWORD, setUp } from './household.ts';
import { HomeFolder } from './setup.ts';
import type { Login } from './people.ts';

const EVENT = ' warning collection-without-properties';

Deno.test('a calendar that has lost its name: apps wait, the log says it once, and the admin repairs it', async () => {
  await using folder = new HomeFolder();
  let phone: Login | null = null;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    phone = await addDevice(browser);
  });
  const name = await folder.prepare((store) => {
    const [{ collection, path }] = store.look((db) =>
      rows<{ collection: Id; path: string }>(
        db,
        "SELECT collection, path FROM paths WHERE type = 'calendar'",
      )
    );
    loseProps(store, collection);
    return Promise.resolve(path);
  });
  const lines = await folder.run(async (home) => {
    const status = async (path: string) => {
      const headers = { depth: '1' };
      const answer = await home.send('PROPFIND', path, {
        headers,
        person: phone,
      });
      return [answer.status, await answer.text()] as const;
    };
    const list = '/dav/calendars/anna/';
    for (let i = 0; i < 2; i++) {
      assertEquals((await status(list))[0], 503);
      assertEquals((await status(`${list}${name}/`))[0], 503);
    }
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    const attention = async () =>
      (await browser.call('GET /overview')).attention;
    const [one] = await attention();
    assert(one.kind === 'nameless');
    await browser.call('PATCH /collections/:id', {
      path: [one.collection.id],
      body: { name: 'Family again', color: '#2f7d6b' },
    });
    assertEquals(await attention(), []);
    const [code, body] = await status(list);
    assertEquals(code, 207);
    assertStringIncludes(body, 'Family again');
  });
  const said = lines.filter((line) => line.includes(EVENT));
  assertEquals(said.length, 1);
  assert(said[0].endsWith(EVENT), 'the log says more than that');
});
