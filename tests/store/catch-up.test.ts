import { assert, assertEquals } from '@std/assert';
import { asking } from './setup.ts';
import { CatchUps } from '#altay/store/catch-up.ts';
import { happens } from '../net/wait.ts';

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
  assert(!waits.refuse('d', 'work', waits.asked, () => true));
  waits.set(asking(() => {
    throw new Error('asked nobody');
  }));
  assert(await waits.now());
  assert(!waits.wasRefused('d', 'work'));
});

Deno.test('a peer without a link, one that fails and one that is slow', async () => {
  const { waits } = catchUps(true, 5);
  assert(!await waits.now());
  waits.set(asking(() => Promise.reject(new Error('broken'))));
  assert(!await waits.now());
  waits.set(asking(() => Promise.resolve(false)));
  assert(!await waits.now());
  const slow = Promise.withResolvers<boolean>();
  waits.set(asking(() => slow.promise));
  assert(!await waits.now());
  slow.resolve(true);
  assertEquals(waits.since, -Infinity);
});

Deno.test('it counts from the moment the peer was asked', async () => {
  const { state, waits } = catchUps();
  waits.set(asking(() => {
    state.time = 900;
    return Promise.resolve(true);
  }));
  assert(await waits.now());
  assertEquals(waits.since, 100);
  waits.set(null);
  assertEquals(waits.since, -Infinity);
});

Deno.test('a refusal lasts until the node has caught up with a later question', async () => {
  const { waits } = catchUps();
  const early = Promise.withResolvers<boolean>();
  waits.set(asking(() => early.promise));
  const first = waits.now();
  assert(waits.refuse('d', 'work', waits.asked, () => true));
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
  waits.set(asking(() => old.promise));
  const first = waits.now();
  waits.set(asking(() => Promise.resolve(false)));
  assert(waits.refuse('d', 'work', waits.asked, () => true));
  old.resolve(true);
  assert(!await first);
  assertEquals(waits.since, -Infinity);
  assert(waits.wasRefused('d', 'work'));
});

Deno.test('a late failure does not count once a later question was answered', async () => {
  const { waits } = catchUps();
  const slow = Promise.withResolvers<boolean>();
  let calls = 0;
  waits.set(asking(() => calls++ === 0 ? slow.promise : Promise.resolve(true)));
  const late = waits.now();
  assert(await waits.now());
  slow.resolve(false);
  assert(await late);
});

Deno.test('a peer that goes while a request waits leaves nothing to wait for', async () => {
  const { state, waits } = catchUps();
  const slow = Promise.withResolvers<boolean>();
  waits.set(asking(() => slow.promise));
  const first = waits.now();
  state.paired = false;
  waits.set(null);
  slow.resolve(false);
  assert(await first);
});

Deno.test('the same function set again is another link', async () => {
  const { waits } = catchUps();
  const slow = Promise.withResolvers<boolean>();
  const run = asking(() => slow.promise);
  waits.set(run);
  const first = waits.now();
  waits.set(null);
  waits.set(run);
  slow.resolve(true);
  assert(!await first);
  assertEquals(waits.since, -Infinity);
});

Deno.test('only what is still behind is refused, and an older request does not shorten it', async () => {
  const { waits } = catchUps();
  const slow = Promise.withResolvers<boolean>();
  waits.set(asking(() => slow.promise));
  const { asked } = waits;
  assert(!waits.refuse('d', 'work', asked, () => false));
  assert(!waits.wasRefused('d', 'work'));
  const first = waits.now();
  assert(waits.refuse('d', 'work', waits.asked, () => true));
  assert(waits.refuse('d', 'work', asked, () => true));
  slow.resolve(true);
  assert(await first);
  // The question came after the older request, but before the other one.
  assert(waits.wasRefused('d', 'work'));
  assert(waits.isSettled(asked));
  assert(!waits.refuse('d', 'other', asked, () => true));
});

Deno.test('nobody waits when the peer cannot be asked now, and its answer counts whenever it comes', async () => {
  // Longer than any test, so a read that waits never ends.
  const { state, waits } = catchUps(true, 2 ** 31 - 1);
  const later = Promise.withResolvers<boolean>();
  waits.set(() => ({ done: later.promise, isSoon: false }));
  const { asked } = waits;
  assert(!await happens('a read that does not wait', waits.now()));
  state.time = 200;
  assert(!await happens('nor the next one', waits.now()));
  assert(waits.refuse('d', 'work', asked, () => true, 'token'));
  assert(waits.refuse('d', 'other', asked, () => true));
  assert(!waits.isJudged('d', 'work', 'token'));
  later.resolve(true);
  await later.promise;
  await Promise.resolve();
  // The questions were joined, so the answer is as new as the last one.
  assertEquals(waits.since, 200);
  assert(!waits.wasRefused('d', 'other'));
  // The token is older than the question. What it names and is still missing is nowhere.
  assert(waits.isJudged('d', 'work', 'token'));
  assert(!waits.isJudged('d', 'work', 'another'));
  assert(!waits.isJudged('d', 'other', 'token'));
  // Another peer knows nothing of it.
  waits.set(null);
  assert(!waits.isJudged('d', 'work', 'token'));
});

Deno.test('a refusal because of a token also ends when all that it names is here', () => {
  const { waits } = catchUps();
  waits.set(() => ({ done: new Promise(() => {}), isSoon: false }));
  assert(waits.refuse('d', 'work', waits.asked, () => true, 'token'));
  assert(waits.refuse('d', 'later', waits.asked, () => true));
  const isRefused = (path: string, ...here: string[]) =>
    waits.wasRefused('d', path, (token) => here.includes(token));
  assert(isRefused('work'));
  assert(isRefused('work', 'another'));
  assert(!isRefused('work', 'token'));
  // Nothing says what a path would need.
  assert(isRefused('later', 'token'));
});

Deno.test('a device that was refused with several tokens is behind until all of them are covered', async () => {
  const { waits } = catchUps();
  const later = Promise.withResolvers<boolean>();
  waits.set(() => ({ done: later.promise, isSoon: false }));
  const { asked } = waits;
  void waits.now();
  for (const token of ['b', 'a']) {
    assert(waits.refuse('d', 'work', asked, () => true, token));
  }
  const isRefused = (...here: string[]) =>
    waits.wasRefused('d', 'work', (token) => here.includes(token));
  assert(isRefused('a'));
  assert(isRefused('b'));
  assert(!isRefused('a', 'b'));
  // A refusal without a token is not forgotten because of one with a token.
  assert(waits.refuse('d', 'later', asked, () => true));
  assert(waits.refuse('d', 'later', asked, () => true, 'a'));
  assert(waits.wasRefused('d', 'later', () => true));
  later.resolve(true);
  await later.promise;
  await Promise.resolve();
  for (const token of ['a', 'b']) assert(waits.isJudged('d', 'work', token));
  assert(waits.isJudged('d', 'later', 'a'));
});

Deno.test('a device that is refused with ever new tokens does not fill the memory, and stays behind', async () => {
  const { waits } = catchUps();
  const peer = Promise.withResolvers<boolean>();
  waits.set(() => ({ done: peer.promise, isSoon: false }));
  const { asked } = waits;
  void waits.now();
  const tokens = Array.from({ length: 1000 }, (_, i) => `${i}`);
  for (const token of tokens) {
    assert(waits.refuse('d', 'work', asked, () => true, token));
  }
  // Some of them are no longer known, so only the peer can say that nothing is missing.
  assert(waits.wasRefused('d', 'work', () => true));
  peer.resolve(true);
  await peer.promise;
  await Promise.resolve();
  const kept = tokens.filter((token) => waits.isJudged('d', 'work', token));
  assertEquals(kept, tokens.slice(-16));
});
