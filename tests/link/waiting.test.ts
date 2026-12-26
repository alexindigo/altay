// Bells, needs and the clean-up timer, on a clock that the test moves.
import { assert, assertEquals } from '@std/assert';
import { startCleanUp } from '#altay/link/clean-up.ts';
import { Needs } from '#altay/link/needs.ts';
import { Bell, realTiming, ringOrTime } from '#altay/link/timing.ts';
import { rows } from '#altay/store/database.ts';
import { DAY, event, single } from '../store/setup.ts';
import { idle } from './idle.ts';
import { SimTime } from './network.ts';

const never = new AbortController().signal;

Deno.test('a bell wakes everybody who waits, once', async () => {
  const bell = new Bell();
  let woken = 0;
  for (let i = 0; i < 2; i++) void bell.next(never).then(() => woken++);
  bell.ring();
  await idle();
  bell.ring();
  assertEquals(woken, 2);
});

Deno.test('waiting ends with the bell, the time or the signal', async () => {
  const time = new SimTime(0);
  const stop = new AbortController();
  const ended: string[] = [];
  const wait = (name: string, bell: Bell, ms: number) =>
    void ringOrTime(bell, ms, time.timing, stop.signal)
      .then(() => ended.push(name));
  const bell = new Bell();
  wait('bell', bell, 1000);
  wait('time', new Bell(), 50);
  wait('signal', new Bell(), 1000);
  bell.ring();
  await idle();
  time.advance(49);
  await idle();
  assertEquals(ended, ['bell']);
  time.advance(1);
  await idle();
  assertEquals(ended, ['bell', 'time']);
  stop.abort();
  await idle();
  assertEquals(ended, ['bell', 'time', 'signal']);
  await ringOrTime(new Bell(), 1000, time.timing, stop.signal);
});

Deno.test('real waiting can be ended early and leaves no timer', async () => {
  const stop = new AbortController();
  const long = realTiming.wait(1e9, stop.signal);
  await realTiming.wait(1, never);
  stop.abort();
  await long;
  await realTiming.wait(1e9, stop.signal);
});

Deno.test('a need is settled only by a question that came after it', async () => {
  const needs = new Needs();
  const first = needs.add();
  const asked = needs.last;
  const second = needs.add();
  needs.settle(asked);
  assertEquals(await first.done, true);
  assert(needs.isWaiting);
  needs.giveUp();
  assertEquals(await second.done, false);
  assert(!needs.isWaiting);
  assert(needs.add().number > second.number);
});

Deno.test('the clean-up runs from time to time, and goes on after a failure', async () => {
  const { node, work } = await single();
  await using _ = node;
  const count = () =>
    node.read((db) => rows(db, "SELECT 1 FROM revisions WHERE kind = 'item'"))
      .then(({ length }) => length);
  const time = new SimTime(0);
  const reports: unknown[] = [];
  const cleaning = startCleanUp(node.store, {
    timing: time.timing,
    report: (error) => reports.push(error),
  });
  const calendar = await work();
  await calendar.put('a', event('u', '1'), {});
  node.clock.tick(200 * DAY);
  await calendar.put('a', event('u', '2'), {});
  node.clock.tick(200 * DAY);
  assertEquals(await count(), 2);
  const { write } = node.store;
  node.store.write = () => Promise.reject(new Error('once'));
  time.advance(DAY);
  await idle();
  node.store.write = write;
  assertEquals([reports.length, await count()], [1, 2]);
  time.advance(DAY);
  await idle();
  assertEquals([reports.length, await count()], [1, 1]);
  await cleaning.close();
});

Deno.test('a clean-up that is asked for does not wait, also not for the next time', async () => {
  const { node } = await single();
  await using _ = node;
  const time = new SimTime(0);
  let runs = 0;
  const { write } = node.store;
  const cleaning = startCleanUp(node.store, { timing: time.timing });
  let atWork = Promise.withResolvers<void>();
  node.store.write = async (work) => {
    runs++;
    await atWork.promise;
    return await write.call(node.store, work) as never;
  };
  cleaning.now();
  await idle();
  assertEquals(runs, 1);
  // It has begun with the old settings, so there is one more.
  cleaning.now();
  atWork.resolve();
  await idle();
  assertEquals(runs, 2);
  time.advance(60_000);
  await idle();
  assertEquals(runs, 2);
  atWork = Promise.withResolvers();
  cleaning.now();
  await idle();
  const closing = cleaning.close();
  atWork.resolve();
  await closing;
  assertEquals(runs, 3);
});
