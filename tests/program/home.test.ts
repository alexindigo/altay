import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from '@std/assert';
import { StartError } from '#altay/program/start-error.ts';
import { event, HomeFolder, ICS } from './setup.ts';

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
