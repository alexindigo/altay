// Amendment 29: KDE moves an event, and then changes or deletes it with the ETag from before the move.
import { assertEquals } from '@std/assert';
import { ICS, put, withServer, type World } from './harness.ts';
import { event, family, PASSWORD } from './samples.ts';

const OTHER = 'open other sesame';
const at = (path: string) => `/dav/calendars/anna/${path}/a.ics`;
const [HERE, THERE, BEYOND] = ['work', 'garden', 'attic'].map(at);

type Steps = {
  world: World;
  /** From before the move. */
  etag: string;
  move(from: string, to: string, password?: string): Promise<void>;
  /** Changes the event. Gives the status. */
  write(
    place: string,
    etag: string | null,
    title: string,
    password?: string,
  ): Promise<number>;
  remove(place: string, etag: string, password?: string): Promise<number>;
};

/** The first device has made the event. */
async function withEvent(work: (steps: Steps) => Promise<void>): Promise<void> {
  const vault = family();
  vault.addDevice('anna', OTHER);
  vault.addCollection('anna', 'calendar', 'garden');
  vault.addCollection('anna', 'calendar', 'attic');
  await withServer(
    async (world) => {
      const { send } = world;
      await work({
        world,
        etag: await put(world, HERE, event('a')),
        move: async (from, to, password = PASSWORD) => {
          const headers = { destination: world.origin + to };
          const { status } = await send('MOVE', from, { password, headers });
          assertEquals(status, 201);
        },
        write: async (place, etag, title, password = PASSWORD) => {
          const { status } = await send('PUT', place, {
            password,
            body: event('a', undefined, ` ${title}`),
            headers: { ...ICS, ...(etag === null ? {} : { 'if-match': etag }) },
          });
          return status;
        },
        remove: async (place, etag, password = PASSWORD) => {
          const headers = { 'if-match': etag };
          return (await send('DELETE', place, { password, headers })).status;
        },
      });
    },
    {},
    vault,
  );
}

Deno.test('the ETag from before a move is good for one change', async () => {
  await withEvent(async ({ etag, move, write, remove }) => {
    await move(HERE, THERE);
    assertEquals(await write(THERE, etag, 'Changed'), 204);
    // The device has got a new one with the answer.
    assertEquals(await write(THERE, etag, 'Again'), 412);
    assertEquals(await remove(THERE, etag), 412);
  });
});

Deno.test('it is not good for another device', async () => {
  await withEvent(async ({ etag, move, write, remove }) => {
    await move(HERE, THERE);
    assertEquals(await write(THERE, etag, 'Changed', OTHER), 412);
    assertEquals(await remove(THERE, etag, OTHER), 412);
  });
});

Deno.test('it is not good once somebody has changed or moved the event', async () => {
  const between: ((steps: Steps) => Promise<unknown>)[] = [
    ({ write }) => write(THERE, null, 'Changed', OTHER),
    async ({ move }) => {
      await move(THERE, BEYOND, OTHER);
      await move(BEYOND, THERE, OTHER);
    },
    ({ move }) => move(THERE, BEYOND, OTHER),
  ];
  for (const change of between) {
    await withEvent(async (steps) => {
      await steps.move(HERE, THERE);
      await change(steps);
      assertEquals(await steps.write(THERE, steps.etag, 'Mine'), 412);
      assertEquals(await steps.remove(THERE, steps.etag), 412);
    });
  }
});

Deno.test('it is not good when the move took a change along that the device has not read', async () => {
  await withEvent(async ({ world, etag, move, write, remove }) => {
    await write(HERE, null, 'Changed', OTHER);
    const asked = await world.send('HEAD', HERE);
    await move(HERE, THERE);
    // Its own old version, and the one that it knows only by name.
    for (const known of [etag, asked.headers.get('etag')!]) {
      assertEquals(await write(THERE, known, 'Mine'), 412);
      assertEquals(await remove(THERE, known), 412);
    }
  });
});

Deno.test('it stays good over several moves of the same device', async () => {
  await withEvent(async ({ etag, move, write }) => {
    await move(HERE, THERE);
    await move(THERE, BEYOND);
    assertEquals(await write(BEYOND, etag, 'Changed'), 204);
  });
  await withEvent(async ({ etag, move, write }) => {
    await move(HERE, THERE);
    await write(THERE, null, 'Changed', OTHER);
    await move(THERE, BEYOND);
    assertEquals(await write(BEYOND, etag, 'Mine'), 412);
  });
});
