// Amendment 12: iOS moves an event, asks only for its new ETag, and then writes its own old copy.
import { assertEquals, assertStringIncludes } from '@std/assert';
import {
  ICS,
  partsOf,
  propfindBody,
  put,
  valueOf,
  withServer,
  type World,
} from './harness.ts';
import { event, family, PASSWORD, xml } from './samples.ts';

const OTHER = 'open other sesame';
const HERE = '/dav/calendars/anna/work/a.ics';
const THERE = '/dav/calendars/anna/garden/a.ics';
const old = event('a', undefined, ' Old place');
const changed = event('a', undefined, ' New place');

type Steps = {
  world: World;
  /** The other device changes the event at its first place. */
  change(): Promise<void>;
  move(): Promise<void>;
  /** The ETag of the event at the new place, without its content. */
  askEtag(): Promise<string>;
  /** The phone writes its old copy to the new place. */
  write(etag: string, password?: string): Promise<number>;
  /** What the event is now at the new place, read by the other device. */
  shown(): Promise<string>;
};

/** The phone has saved the event, so it knows that version. */
async function withPhone(work: (steps: Steps) => Promise<void>): Promise<void> {
  const vault = family();
  vault.addDevice('anna', OTHER);
  vault.addCollection('anna', 'calendar', 'garden');
  await withServer(
    async (world) => {
      const { send } = world;
      await put(world, HERE, old);
      await work({
        world,
        change: async () => {
          const seen = await send('GET', HERE, { password: OTHER });
          const answer = await send('PUT', HERE, {
            password: OTHER,
            body: changed,
            headers: { ...ICS, 'if-match': seen.headers.get('etag')! },
          });
          assertEquals(answer.status, 204);
        },
        move: async () => {
          const destination = `${world.origin}${THERE}`;
          const { status } = await send('MOVE', HERE, {
            headers: { destination },
          });
          assertEquals(status, 201);
        },
        askEtag: async () => {
          const answer = await send('PROPFIND', THERE, {
            headers: { depth: '0' },
            body: propfindBody('D:getetag'),
          });
          return valueOf(partsOf(answer)[0], 'getetag')!;
        },
        write: async (etag, password = PASSWORD) => {
          const { status } = await send('PUT', THERE, {
            password,
            body: old,
            headers: { ...ICS, 'if-match': etag },
          });
          return status;
        },
        shown: async () => (await send('GET', THERE, { password: OTHER })).text,
      });
    },
    {},
    vault,
  );
}

Deno.test('the change of another device survives a move', async () => {
  await withPhone(async ({ change, move, askEtag, write, shown }) => {
    await change();
    await move();
    const etag = await askEtag();
    assertEquals(await write(etag), 412);
    assertEquals(await shown(), changed);
    // Only once: an app that insists has been told.
    assertEquals(await write(etag), 204);
  });
});

Deno.test('a move that nothing came between is followed by a write', async () => {
  await withPhone(async ({ move, askEtag, write }) => {
    await move();
    assertEquals(await write(await askEtag()), 204);
  });
});

Deno.test('a device that has read the change may move and write', async () => {
  const report = (root: string, href: string, inner = '') =>
    xml(root, `<D:prop><D:getetag/><C:calendar-data/></D:prop>${href}${inner}`);
  const filter = '<C:filter><C:comp-filter name="VCALENDAR"/></C:filter>';
  const reads: ((world: World) => Promise<{ text: string }>)[] = [
    ({ send }) => send('GET', HERE),
    ({ send }) =>
      send('REPORT', '/dav/calendars/anna/work/', {
        body: report('C:calendar-multiget', `<D:href>${HERE}</D:href>`),
      }),
    ({ send }) =>
      send('REPORT', '/dav/calendars/anna/work/', {
        body: report('C:calendar-query', '', filter),
      }),
  ];
  for (const read of reads) {
    await withPhone(async ({ world, change, move, askEtag, write }) => {
      await change();
      assertStringIncludes((await read(world)).text, 'New place');
      await move();
      assertEquals(await write(await askEtag()), 204);
    });
  }
});

Deno.test('asking without the content is not reading', async () => {
  await withPhone(async ({ world, change, move, askEtag, write }) => {
    await change();
    await world.send('HEAD', HERE);
    await world.send('PROPFIND', HERE, { headers: { depth: '0' } });
    await move();
    assertEquals(await write(await askEtag()), 412);
  });
});

Deno.test('reading the event at the new place ends it', async () => {
  await withPhone(async ({ world, change, move, write }) => {
    await change();
    await move();
    const read = await world.send('GET', THERE);
    assertEquals(read.text, changed);
    assertEquals(await write(read.headers.get('etag')!), 204);
  });
});

Deno.test('another device is not affected', async () => {
  await withPhone(async ({ change, move, askEtag, write }) => {
    await change();
    await move();
    assertEquals(await write(await askEtag(), OTHER), 204);
  });
});

/** The phone asks with a token of the other node, where it may have read newer versions of what is in this calendar. */
async function comeHome({ send }: World, path = 'work'): Promise<void> {
  const { status } = await send('REPORT', `/dav/calendars/anna/${path}/`, {
    body: xml(
      'D:sync-collection',
      '<D:sync-token>urn:altay:sync:1:other</D:sync-token>' +
        '<D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop>',
    ),
  });
  assertEquals(status, 403);
}

Deno.test('a device that comes from the other node may write over a version from there', async () => {
  await withPhone(async ({ world, move, askEtag, write }) => {
    // Not through this server, as when it comes over the link.
    const session = await world.vault.unlock('anna', OTHER);
    const work = await session!.collection('work');
    if (typeof work === 'string' || 'kind' in work) throw new Error('no work');
    const item = { contentType: ICS['content-type'], body: changed };
    const { kind } = await work.put('a.ics', item, {});
    assertEquals(kind, 'ok');
    await comeHome(world);
    await move();
    assertEquals(await write(await askEtag()), 204);
  });
});

Deno.test('a refused token does not let it undo what another device wrote here', async () => {
  await withPhone(async ({ world, change, move, askEtag, write, shown }) => {
    await change();
    await comeHome(world);
    await move();
    const etag = await askEtag();
    assertEquals(await write(etag), 412);
    assertEquals(await shown(), changed);
    // Perhaps it had read the change on the other node, so it may insist.
    assertEquals(await write(etag), 204);
  });
});

Deno.test('a token refused for another calendar does not make it forget what it read here', async () => {
  // After a restart each calendar has a token that is refused, one after the other.
  await withPhone(async ({ world, change, move, askEtag, write }) => {
    await change();
    await comeHome(world, 'work');
    await world.send('GET', HERE);
    await comeHome(world, 'garden');
    await move();
    assertEquals(await write(await askEtag()), 204);
  });
});

Deno.test('a change between the reading and the move is not taken for read', async () => {
  await withPhone(async ({ world, move, askEtag, write, shown }) => {
    const { vault } = world;
    const unlock = vault.unlock.bind(vault);
    let isFirst = true;
    vault.unlock = async (username, password) => {
      const session = await unlock(username, password);
      if (session === null || password !== PASSWORD) return session;
      const { move } = session;
      return Object.assign(session, {
        move: async (...args: Parameters<typeof move>) => {
          if (isFirst) {
            isFirst = false;
            const work = await session.collection('work');
            if (typeof work === 'string' || 'kind' in work) throw new Error();
            const contentType = ICS['content-type'];
            await work.put('a.ics', { contentType, body: changed }, {});
          }
          return await move(...args);
        },
      });
    };
    await move();
    assertEquals(await write(await askEtag()), 412);
    assertEquals(await shown(), changed);
  });
});
