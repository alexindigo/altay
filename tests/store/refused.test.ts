import { assert, assertEquals } from '@std/assert';
import type { Position } from '#altay/contract/ids.ts';
import type { Revision } from '#altay/contract/revision.ts';
import { formatPosition, newId } from '#altay/crypto/ids.ts';
import { forgetCollection } from '#altay/store/access.ts';
import { rows } from '#altay/store/database.ts';
import { appendEntries, readNode } from '#altay/store/log.ts';
import {
  deleteRefused,
  deleteRefusedBefore,
  insertRefused,
  listRefused,
  loadRefused,
  unconfirmedRefused,
} from '#altay/store/refused.ts';
import { event, pair, single, type TestNode } from './setup.ts';

const DEVICE = newId();

/** Stores refused edits of `sample` as this node would, each with a position of its own. */
async function refuse(
  { store }: TestNode,
  sample: Revision,
  learned: number[],
): Promise<Position[]> {
  return await store.write((db) =>
    Promise.resolve(store.commit(() =>
      learned.map((time) => {
        const at = formatPosition(store.run, readNode(db).seq + 1);
        const revision = { ...sample, rev: at, replaces: [], time };
        const entry = { type: 'refused', device: DEVICE, revision } as const;
        appendEntries(db, store.run, [{ at, ...entry }]);
        const account = null;
        insertRefused(db, {
          revision,
          device: DEVICE,
          account,
          learned: time,
        });
        return at;
      })
    ))
  );
}

const logged = (node: TestNode) =>
  node.read((db) =>
    rows<{ type: string }>(db, 'SELECT type FROM log ORDER BY seq')
      .map(({ type }) => type)
  );

Deno.test('a refused edit of the Facade goes with its entry, whichever goes first', async () => {
  await using both = await pair();
  const { facade } = both;
  await (await both.atFacade()).put('x', event('u'), {});
  const [sample] = (await facade.held()).slice(-1);
  await facade.confirm();
  const revs = await refuse(facade, sample, [1, 2, 3]);
  assertEquals(await logged(facade), ['refused', 'refused', 'refused']);
  await facade.read((db) => {
    const { time: _, ...rest } = { ...sample, rev: revs[1], replaces: [] };
    const entry = loadRefused(db, revs[1]);
    const revision = { ...rest, time: 2 };
    assertEquals(entry, { type: 'refused', device: DEVICE, revision });
    const all = [...unconfirmedRefused(db)];
    assertEquals(all.map(({ entry }) => entry.revision.rev), revs);
    const [next] = unconfirmedRefused(db, all[0].seq);
    assertEquals(next, all[1]);
  });
  const { store } = facade;
  await store.write((db) =>
    Promise.resolve(store.commit(() => {
      assert(deleteRefused(db, revs[1]));
      assert(!deleteRefused(db, revs[1]));
    }))
  );
  assertEquals(await logged(facade), ['refused', 'refused']);
  // Home has processed the first one.
  const seq = Number(revs[0].split('.')[1]);
  await facade.confirm(seq);
  const left = await facade.read((db) => listRefused(db).map(({ rev }) => rev));
  assertEquals(left, [revs[2]]);
});

Deno.test('Home does not log its own refused edits, also with a Facade', async () => {
  await using both = await pair();
  const { home, entry } = both;
  await (await both.atHome()).put('x', event('u'), {});
  const [sample] = (await home.held()).slice(-1);
  await home.confirm();
  const [rev] = await refuse(home, sample, [1]);
  assertEquals(await logged(home), []);
  await home.read((db) => {
    assertEquals([...unconfirmedRefused(db)], []);
    assertEquals(listRefused(db), [{
      rev,
      collection: entry.id,
      object: sample.object,
      uidTag: sample.uidTag,
      device: DEVICE,
      account: null,
      time: 1,
      learned: 1,
      here: true,
    }]);
  });
});

Deno.test('refused edits are listed by collection, and deleted by age', async () => {
  const { node, entry, work } = await single();
  await using _ = node;
  await (await work()).put('x', event('u'), {});
  const [sample] = (await node.held()).slice(-1);
  const revs = await refuse(node, sample, [10, 20, 30]);
  const listed = (collection?: string) =>
    node.read((db) => listRefused(db, collection).map(({ rev }) => rev));
  assertEquals(await listed(), revs.toReversed());
  assertEquals(await listed(entry.id), revs.toReversed());
  assertEquals(await listed(newId()), []);
  const { store } = node;
  const gone = await store.write((db) =>
    Promise.resolve(store.commit(() => deleteRefusedBefore(db, 20)))
  );
  assertEquals(gone, 1);
  assertEquals(await listed(), [revs[2], revs[1]]);
});

Deno.test('removing a calendar deletes its refused edits, on both nodes', async () => {
  await using both = await pair();
  const { entry } = both;
  await (await both.atHome()).put('x', event('u'), {});
  const [sample] = (await both.home.held()).slice(-1);
  const other = { ...sample, collection: newId() };
  for (const node of [both.home, both.facade]) {
    await refuse(node, sample, [1, 2]);
    const [kept] = await refuse(node, other, [3]);
    const { store } = node;
    await store.write((db) =>
      Promise.resolve(store.commit(() => forgetCollection(db, entry.id)))
    );
    const left = await node.read((db) => listRefused(db));
    assertEquals(left.map(({ rev }) => rev), [kept]);
  }
  assertEquals(await logged(both.facade), ['refused']);
});
