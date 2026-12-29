import { assertEquals, assertRejects } from '@std/assert';
import { LinkPresence } from '#altay/net/link-presence.ts';
import type { LinkHandlers } from '#altay/net/link-server.ts';
import { defaults } from './link-fixture.ts';

type AnyCall = (...parts: unknown[]) => Promise<unknown>;

Deno.test('the link is up from the first call after hello until nobody calls any more', async () => {
  const told: boolean[] = [];
  const down = Promise.withResolvers<void>();
  const presence = new LinkPresence((isUp) => {
    told.push(isUp);
    if (!isUp) down.resolve();
  }, 20);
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
