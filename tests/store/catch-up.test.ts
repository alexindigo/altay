import { assert, assertEquals } from '@std/assert';
import { CatchUps } from '#altay/store/catch-up.ts';

function catchUps(paired = true, limit?: number) {
  const state = { paired, time: 100 };
  const waits = new CatchUps({
    isPaired: () => state.paired,
    clock: () => state.time++,
    limit,
  });
  return { state, waits };
}

Deno.test('without a peer nothing waits, also not after a refusal', async () => {
  const { waits } = catchUps(false);
  waits.refuse('d', 'work');
  waits.set(() => {
    throw new Error('asked nobody');
  });
  assert(await waits.now());
  assert(!waits.wasRefused('d', 'work'));
});

Deno.test('a peer without a link, one that fails and one that is slow', async () => {
  const { waits } = catchUps(true, 5);
  assert(!await waits.now());
  waits.set(() => Promise.reject(new Error('broken')));
  assert(!await waits.now());
  waits.set(() => Promise.resolve(false));
  assert(!await waits.now());
  const slow = Promise.withResolvers<boolean>();
  waits.set(() => slow.promise);
  assert(!await waits.now());
  slow.resolve(true);
  assertEquals(waits.since, -Infinity);
});

Deno.test('it counts from the moment the peer was asked', async () => {
  const { state, waits } = catchUps();
  waits.set(() => {
    state.time = 900;
    return Promise.resolve(true);
  });
  assert(await waits.now());
  assertEquals(waits.since, 100);
  waits.set(null);
  assertEquals(waits.since, -Infinity);
});

Deno.test('a refusal lasts until the node has caught up with a later question', async () => {
  const { waits } = catchUps();
  const early = Promise.withResolvers<boolean>();
  waits.set(() => early.promise);
  const first = waits.now();
  waits.refuse('d', 'work');
  early.resolve(true);
  assert(await first);
  // The peer was asked before the request that was refused.
  assert(waits.wasRefused('d', 'work'));
  assert(!waits.wasRefused('d', 'other'));
  assert(!waits.wasRefused('e', 'work'));
  assert(await waits.now());
  assert(!waits.wasRefused('d', 'work'));
});

Deno.test('an answer of an earlier link does not count for the next one', async () => {
  const { waits } = catchUps();
  const old = Promise.withResolvers<boolean>();
  waits.set(() => old.promise);
  const first = waits.now();
  waits.set(() => Promise.resolve(false));
  waits.refuse('d', 'work');
  old.resolve(true);
  assert(!await first);
  assertEquals(waits.since, -Infinity);
  assert(waits.wasRefused('d', 'work'));
});
