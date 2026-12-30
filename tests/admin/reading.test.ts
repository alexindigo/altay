// Who only reads never makes Home write, and never waits for somebody who writes: a disk can stand still for seconds.
import { assertEquals } from '@std/assert';
import { rows } from '#altay/store/database.ts';
import type { Store } from '#altay/store/store.ts';
import { event, listOf, type TestNode } from '../store/setup.ts';
import { openNamed } from './family.ts';
import { household } from './web.ts';

const MINUTE = 60_000;

/** What is on the disk, the earliest first. */
const seenIn = (node: TestNode) =>
  node.read((db) =>
    rows<{ seen: number }>(db, 'SELECT seen FROM device_details ORDER BY seen')
      .map(({ seen }) => seen)
  );

/** What comes first: the end of `read`, or of a write that began before it. */
async function orderOf(
  store: Store,
  read: () => Promise<unknown>,
): Promise<string[]> {
  const order: string[] = [];
  const end = Promise.withResolvers<void>();
  const writing = store.write(() => end.promise)
    .then(() => order.push('written'));
  // Only so that a read that waits for the write is seen, and does not wait for ever.
  const patience = setTimeout(end.resolve, 10_000);
  await read();
  order.push('read');
  clearTimeout(patience);
  end.resolve();
  await writing;
  return order;
}

Deno.test('an app and a browser that only read make Home write nothing', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { node } = web;
  const { device, password } = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'davx5' },
  });
  const phone = { id: device.id, username: 'jun', password };
  // Only the first connection of a device is written at once.
  const first = node.clock.time;
  await openNamed(node, phone, "Jun's calendar");
  let commits = 0;
  node.store.onCommit(() => commits++);
  for (let i = 1; i <= 3; i++) {
    node.clock.tick(5 * MINUTE);
    const calendar = await openNamed(node, phone, "Jun's calendar");
    await listOf(calendar);
    await jun.browser.call('GET /my/devices');
    // Whatever was only put off would have its turn now.
    await node.store.write(() => Promise.resolve());
    assertEquals([commits, await seenIn(node)], [0, [first]]);

    // The pages know the times all the same.
    const now = node.clock.time;
    const { devices } = await mara.browser.call('GET /devices');
    assertEquals(devices.map(({ lastSeen }) => lastSeen), [now]);
    const [current] = await jun.browser.call('GET /my/sessions');
    assertEquals(current.lastUsed, now);
  }
});

Deno.test('reading does not wait until somebody else has written', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { node } = web;
  const { device, password } = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'davx5' },
  });
  const phone = { id: device.id, username: 'jun', password };
  const reads = {
    app: async () => {
      const calendar = await openNamed(node, phone, "Jun's calendar");
      await listOf(calendar);
      await calendar.changes(calendar.token);
      await calendar.get(['x']);
    },
    browser: () => jun.browser.call('GET /my/devices'),
    overview: () => mara.browser.call('GET /overview'),
  };
  for (const [who, read] of Object.entries(reads)) {
    node.clock.tick(5 * MINUTE);
    assertEquals(await orderOf(node.store, read), ['read', 'written'], who);
  }
});

Deno.test('when somebody was here last is stored with the next change, and at the end', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { node } = web;
  const add = async (name: string) => {
    const { device, password } = await mara.browser.call('POST /devices', {
      body: { person: jun.id, kind: 'davx5', name },
    });
    return { id: device.id, username: 'jun', password };
  };
  const [reads, writes] = [await add('Reads'), await add('Writes')];
  const seen = async () => {
    const { devices } = await mara.browser.call('GET /devices');
    return Object.fromEntries(
      devices.map(({ name, lastSeen }) => [name, lastSeen]),
    );
  };
  node.clock.tick(5 * MINUTE);
  const first = node.clock.time;
  await openNamed(node, reads, "Jun's calendar");
  node.clock.tick(5 * MINUTE);
  const second = node.clock.time;
  let commits = 0;
  node.store.onCommit(() => commits++);
  await (await openNamed(node, writes, "Jun's calendar"))
    .put('x', event('u', 'text'), {});
  // One change, and both times are in it.
  assertEquals(commits, 1);
  assertEquals(await seenIn(node), [first, second]);

  node.clock.tick(5 * MINUTE);
  const third = node.clock.time;
  await openNamed(node, reads, "Jun's calendar");
  assertEquals(await seen(), { Reads: third, Writes: second });
  assertEquals(await seenIn(node), [first, second]);
  await node.restart();
  assertEquals(await seenIn(node), [second, third]);
});
