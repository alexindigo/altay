// An edit that is refused with 412 is lost in many apps, so it is kept for the web pages (amendment 14).
import { assertEquals } from '@std/assert';
import { type Call, ICS, put, withServer, type World } from './harness.ts';
import { event, family } from './samples.ts';

const ITEM = '/dav/calendars/anna/work/a.ics';
const old = event('a');
const edit = event('a', undefined, ' edited');

/** Saves two versions. Returns the ETag of the first one, which is outdated then. */
async function outdate(world: World): Promise<string> {
  const etag = await put(world, ITEM, event('a', undefined, ' at first'));
  await put(world, ITEM, old);
  return etag;
}

/** The status of a PUT of `edit`, and what was kept. */
async function refuse(
  world: World,
  headers: Record<string, string>,
  body: Call['body'] = edit,
  path = ITEM,
): Promise<[number, string[]]> {
  const { status } = await world.send('PUT', path, {
    body,
    headers: { ...ICS, ...headers },
  });
  return [status, world.vault.refused.map(({ item }) => item.body)];
}

Deno.test('an edit of an old version is refused and kept', async () => {
  for (
    const headersFor of [
      (etag: string) => ({ 'if-match': etag }),
      () => ({ 'if-none-match': '*' }),
      (etag: string) => ({ if: `([${etag}])` }),
    ] as ((etag: string) => Record<string, string>)[]
  ) {
    await withServer(async (world) => {
      const headers = headersFor(await outdate(world));
      const { etag } = Object.fromEntries(
        (await world.send('GET', ITEM)).headers,
      );
      assertEquals(await refuse(world, headers), [412, [edit]]);
      const { path, name } = world.vault.refused[0];
      assertEquals([path, name], ['work', 'a.ics']);
      const now = await world.send('GET', ITEM);
      assertEquals([now.text, now.headers.get('etag')], [old, etag]);
    });
  }
});

Deno.test('what a phone writes after a move that it had not read is kept', async () => {
  const vault = family();
  vault.addDevice('anna', 'other');
  vault.addCollection('anna', 'calendar', 'garden');
  await withServer(
    async (world) => {
      const there = '/dav/calendars/anna/garden/a.ics';
      await put(world, ITEM, old);
      const changed = event('a', undefined, ' by another');
      await world.send('PUT', ITEM, {
        password: 'other',
        body: changed,
        headers: ICS,
      });
      const headers = { destination: world.origin + there };
      await world.send('MOVE', ITEM, { headers });
      assertEquals(await refuse(world, {}, edit, there), [412, [edit]]);
    },
    {},
    vault,
  );
});

Deno.test('only an edit that could have been saved is kept', async () => {
  await withServer(async (world) => {
    const headers = { 'if-match': await outdate(world) };
    assertEquals(await refuse(world, headers, 'no event'), [403, []]);
    const club = '/dav/calendars/anna/club/a.ics';
    assertEquals(await refuse(world, headers, edit, club), [403, []]);
    const { status } = await world.send('DELETE', ITEM, { headers });
    assertEquals([status, world.vault.refused], [412, []]);
    assertEquals(await refuse(world, {}), [204, []]);
  });
});

Deno.test('an edit that cannot be kept is refused as always', async () => {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...parts: unknown[]) => lines.push(parts.join(' '));
  try {
    await withServer(async (world) => {
      const headers = { 'if-match': await outdate(world) };
      world.vault.setFull(true);
      assertEquals(await refuse(world, headers), [412, []]);
    });
  } finally {
    console.warn = original;
  }
  assertEquals(lines, ['dav: a refused edit was not kept (StorageFullError)']);
});
