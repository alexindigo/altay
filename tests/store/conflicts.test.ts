import { assertEquals } from '@std/assert';
import { changeSettings } from '#altay/store/admin/settings.ts';
import { clean } from '#altay/store/clean.ts';
import { rows } from '#altay/store/database.ts';
import {
  conflictsIn,
  DAY,
  event,
  exchange,
  type Pair,
  pair,
  requireConsistent,
  type TestNode,
} from './setup.ts';

const sinceIn = (node: TestNode) =>
  node.read((db) =>
    rows<{ since: number }>(db, 'SELECT since FROM conflicts ORDER BY rev')
      .map(({ since }) => since)
  );

/** Both sides change the same event. Home is later, so the version of the Facade loses. */
async function clash(both: Pair, name = 'a', uid = 'u'): Promise<void> {
  await (await both.atFacade()).put(name, event(uid, 'away'), {});
  both.clock.tick();
  await (await both.atHome()).put('a', event('u', 'home'), {});
}

Deno.test('a conflict counts from when Home learns of it, not from the edit', async () => {
  await using both = await pair();
  await clash(both);
  both.clock.tick(40 * DAY);
  assertEquals(await sinceIn(both.home), []);
  await exchange(both);
  const learned = both.clock.time;
  assertEquals(await sinceIn(both.home), [learned]);
  // Only Home decides about conflicts.
  assertEquals(await sinceIn(both.facade), []);
  both.clock.tick(DAY);
  await exchange(both);
  await clean(both.home.store);
  await both.home.restart();
  assertEquals(await sinceIn(both.home), [learned]);
  await requireConsistent(both.home);
  await (await both.atHome()).put('a', event('u', 'decided'), {});
  assertEquals(await sinceIn(both.home), []);
  await requireConsistent(both.home);
});

Deno.test('a clean-up of the history does not begin the count anew', async () => {
  await using both = await pair();
  await (await both.atHome()).put('a', event('u', 'first'), {});
  await exchange(both);
  await clash(both);
  await exchange(both);
  const learned = both.clock.time;
  const count = async () => (await both.home.held(both.entry.id)).length;
  const before = await count();
  // Longer than the history, which is what this is about.
  await changeSettings(both.home.store, { conflictDays: 400 });
  both.clock.tick(200 * DAY);
  await clean(both.home.store);
  assertEquals(await count(), before - 1);
  assertEquals(await sinceIn(both.home), [learned]);
  await requireConsistent(both.home);
});

Deno.test('the version of Home that loses counts too, and so does a hidden one', async () => {
  await using both = await pair();
  await (await both.atHome()).put('b', event('u', 'home'), {});
  both.clock.tick(10 * DAY);
  await (await both.atFacade()).put('a', event('u', 'away'), {});
  both.clock.tick(DAY);
  await exchange(both);
  assertEquals(await sinceIn(both.home), [both.clock.time]);
  assertEquals((await conflictsIn(both.home, both.entry.id)).length, 0);
  await requireConsistent(both.home);
  // Deleting the visible one replaces the hidden one as well.
  await (await both.atHome()).remove('a', {});
  assertEquals(await sinceIn(both.home), []);
});

Deno.test('a removed calendar has no conflicts', async () => {
  await using both = await pair();
  await clash(both);
  await exchange(both);
  assertEquals((await sinceIn(both.home)).length, 1);
  const session = await both.home.vault.unlock(
    'zo\u00eb',
    both.phone.password,
  );
  await session!.removeCollection('work');
  assertEquals(await sinceIn(both.home), []);
});
