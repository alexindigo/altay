// A position of this node that is taken already. The peer can have it: from a snapshot of the machine with its memory in
// it, which goes on with the same run, or because the peer is not what it seems.
import { assert, assertEquals, assertRejects } from '@std/assert';
import { newId } from '#altay/crypto/ids.ts';
import { importRevisions } from '#altay/store/import.ts';
import { readNode } from '#altay/store/log.ts';
import { event, pair, requireConsistent, type TestNode } from './setup.ts';

for (const role of ['home', 'facade'] as const) {
  Deno.test(`one save that fails does not stop the ones after it, at ${role}`, async () => {
    await using both = await pair();
    const node: TestNode = both[role];
    const calendar = await (role === 'home' ? both.atHome() : both.atFacade());
    const { store } = node;
    const { run } = store;
    const { seq } = await node.read(readNode);
    await importRevisions(store, [{
      collection: both.entry.id,
      object: newId(),
      rev: `${run}.${seq + 4}`,
      key: newId(),
      replaces: [],
      kind: 'item',
      time: 1,
      uidTag: null,
      sealed: 'AAAA',
    }]);
    const { view } = store;
    let failed = 0;
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const save = () => calendar.put(name, event(name), {});
      try {
        await save();
      } catch {
        failed++;
        assertEquals((await save()).kind, 'ok');
      }
    }
    assertEquals(failed, 1);
    // Like after a restart.
    assert(store.run !== run && store.view !== view);
    await requireConsistent(node);
  });
}

Deno.test('another failure begins no new run', async () => {
  await using both = await pair();
  const { store } = both.home;
  const { run } = store;
  await assertRejects(() =>
    store.write(() => {
      store.commit(() => {
        throw new Error('something else');
      });
      return Promise.resolve();
    })
  );
  assertEquals(store.run, run);
});
