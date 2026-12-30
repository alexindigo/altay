import { assertEquals, assertRejects } from '@std/assert';
import { LinkPresence, type PresenceChange } from '#altay/net/link-presence.ts';
import type { LinkHandlers } from '#altay/net/link-server.ts';
import { defaults } from './link-fixture.ts';

type AnyCall = (...parts: unknown[]) => Promise<unknown>;

Deno.test('the link is up from the first call after hello until nobody calls any more', async () => {
  const told: boolean[] = [];
  const down = Promise.withResolvers<void>();
  const presence = new LinkPresence(({ isUp }) => {
    told.push(isUp);
    if (!isUp) down.resolve();
  }, { quietMs: 20 });
  const poll = Promise.withResolvers<void>();
  const handlers = presence.watch({
    ...defaults,
    changes: (async () => {
      await poll.promise;
      throw new Error('it broke');
    }) as LinkHandlers['changes'],
  });
  const { hello, changes, getTls } = handlers as unknown as Record<
    'hello' | 'changes' | 'getTls',
    AnyCall
  >;
  await hello({});
  assertEquals(told, []);
  const open = changes();
  assertEquals(told, [true]);
  // Another call ends, and the first one is still open.
  assertEquals((await getTls({}) as { state: string }).state, 'none');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assertEquals(told, [true]);
  poll.resolve();
  await assertRejects(() => open, Error, 'it broke');
  assertEquals(told, [true]);
  await down.promise;
  await getTls({});
  assertEquals(told, [true, false, true]);
  presence.close();
  await getTls({});
  assertEquals(told, [true, false, true]);
});

Deno.test('the Facade says how long nothing came, and whether Home only said hello', async () => {
  const told: PresenceChange[] = [];
  let heard = Promise.withResolvers<void>();
  let now = 0;
  const presence = new LinkPresence((change) => {
    told.push(change);
    heard.resolve();
  }, { quietMs: 20, now: () => now });
  const { hello, changes } = presence.watch(defaults) as unknown as Record<
    'hello' | 'changes',
    AnyCall
  >;
  /** Until the news after the last call. */
  const quiet = async () => {
    heard = Promise.withResolvers<void>();
    now += 90_000;
    await heard.promise;
  };
  await hello({});
  await changes({});
  await quiet();
  now += 142_000;
  await hello({});
  await changes({});
  await hello({});
  await hello({});
  await quiet();
  assertEquals(told, [
    { isUp: true, away: null },
    { isUp: false, silent: 90_000, hellos: 0 },
    { isUp: true, away: 232_000 },
    { isUp: false, silent: 90_000, hellos: 2 },
  ]);
  presence.close();
});
