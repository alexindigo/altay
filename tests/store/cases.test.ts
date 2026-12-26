// The fixed cases of section 13 of the Home-Facade API that need no link, by their numbers. Where two
// nodes take part, revisions go from one to the other as the link would bring them.
import { assert, assertEquals, assertNotEquals } from '@std/assert';
import type { Collection } from '#altay/contract/vault.ts';
import { formatEtag, MAX_REPLACES } from '#altay/crypto/etag.ts';
import { clean, KEEP_MS } from '#altay/store/clean.ts';
import { rows } from '#altay/store/database.ts';
import { importRevisions } from '#altay/store/import.ts';
import {
  addToHome,
  closePair,
  conflictsIn,
  DAY,
  etagOf,
  event,
  exchange,
  giveDevice,
  heldIn,
  login,
  newEntry,
  open,
  type Pair,
  pair,
  propsNamed,
  requireConsistent,
  send,
  shownIn,
  single,
  type TestNode,
  withCollections,
} from './setup.ts';

type Case = Pair & { h: Collection; f: Collection; x: string };

/** Both nodes have `x`; the link is off. */
async function apart(work: (both: Case) => Promise<void>): Promise<void> {
  const both = await pair();
  const always = () => Promise.resolve(true);
  const h = await both.atHome();
  const f = await both.atFacade();
  const x = etagOf(await h.put('x', event('ux', '0'), {}));
  await exchange(both);
  both.clock.tick();
  await work({ ...both, h, f, x });
  both.home.store.setCatchUp(always);
  await requireConsistent(both.home);
  await requireConsistent(both.facade);
  await closePair(both);
}

async function put(
  { clock }: Case,
  calendar: Collection,
  name: string,
  match?: string,
  uid = `u${name}`,
): Promise<string> {
  clock.tick();
  const when = match === undefined ? {} : { match: [match] };
  const text = String(clock.time);
  return etagOf(await calendar.put(name, event(uid, text), when));
}

async function bothShow(
  { h, f }: Case,
  expected: Record<string, string>,
): Promise<void> {
  assertEquals(await shownIn(h), expected);
  assertEquals(await shownIn(f), expected);
}

const heldAt = (node: TestNode, { entry }: Case) =>
  node.read((db) => heldIn(db, entry.id).filter((r) => r.kind !== 'props'));

/** Without the 5 seconds, as if the link answered at once. */
async function cleanBoth({ home, facade }: Case): Promise<void> {
  for (const node of [home, facade]) {
    node.store.setCatchUp(() => Promise.resolve(true));
    await clean(node.store);
    node.store.setCatchUp(null);
  }
}

Deno.test('case 3: an edit at Home, while the version of the Facade is deleted there', async () => {
  await apart(async (both) => {
    const theirs = await put(both, both.f, 'x', both.x);
    const ours = await put(both, both.h, 'x', both.x);
    both.clock.tick();
    const gone = await both.h.remove('x', { match: [theirs] });
    assertEquals(gone.kind, 'ok');
    // The deletion loses at once against an edit that the phone has not seen.
    assertEquals(await shownIn(both.h), { x: ours });
    await exchange(both);
    await bothShow(both, { x: ours });
    assertEquals(await conflictsIn(both.home, both.entry.id), []);
  });
});

Deno.test('case 13: an entry that fails verification', async () => {
  await apart(async (both) => {
    const { home, facade, h, f, x } = both;
    await put(both, f, 'x', x);
    await put(both, f, 'new');
    await f.setProps({ color: '#123456' });
    const { token } = await both.atHome();
    const arrived = (await facade.held()).slice(-3);
    const wrong = arrived.map((one) => ({ ...one, time: one.time + 1 }));
    await importRevisions(home.store, wrong);
    assertEquals(await shownIn(h), { x });
    assertEquals((await both.atHome()).props, propsNamed('work'));
    const quarantined = await home.read((db) =>
      rows(db, "SELECT 1 FROM revisions WHERE place = 'quarantined'").length
    );
    assertEquals(quarantined, 3);
    // A phone that saved `new` at the Facade must drop it. Nobody here can read its name.
    assertEquals(await h.changes(token), { kind: 'invalid-token' });
    const later = (await both.atHome()).token;
    assertNotEquals(later, token);
    assertEquals((await h.changes(later)).kind, 'ok');
  });
});

Deno.test('case 13: a phone gets back the version that a refused edit had replaced', async () => {
  await apart(async (both) => {
    const { home, facade, h, f, x } = both;
    const { token } = await both.atHome();
    await put(both, f, 'x', x);
    const [last] = (await facade.held()).slice(-1);
    await importRevisions(home.store, [{ ...last, time: last.time + 1 }]);
    const changes = await h.changes(token);
    assert(changes.kind === 'ok');
    assertEquals(changes.changed, [{ name: 'x', etag: x }]);
  });
});

Deno.test('case 15: two phones on the Facade, one has an old copy', async () => {
  await apart(async (both) => {
    const first = await put(both, both.f, 'x', both.x);
    const late = await both.f.put('x', event('ux'), { match: [both.x] });
    assertEquals(late.kind, 'precondition-failed');
    const gone = await both.f.remove('x', { match: [both.x] });
    assertEquals(gone.kind, 'precondition-failed');
    await exchange(both);
    await bothShow(both, { x: first });
    // Also at the other node, which never had the old copy as its latest version.
    const there = await both.h.put('x', event('ux'), { match: [both.x] });
    assertEquals(there.kind, 'precondition-failed');
  });
});

Deno.test('case 16: the winner of a conflict is deleted', async () => {
  await apart(async (both) => {
    const { home, facade, entry } = both;
    await put(both, both.f, 'x', both.x);
    const winner = await put(both, both.h, 'x', both.x);
    await exchange(both);
    await bothShow(both, { x: winner });
    for (const node of [home, facade]) {
      assertEquals((await conflictsIn(node, entry.id)).length, 1);
    }
    both.clock.tick();
    await both.h.remove('x', { match: [winner] });
    await exchange(both);
    await bothShow(both, {});
    for (const days of [0, 181]) {
      both.clock.tick(days * DAY);
      await cleanBoth(both);
      await bothShow(both, {});
      assertEquals(await conflictsIn(home, entry.id), []);
    }
    assertEquals(await heldAt(home, both), []);
  });
});

Deno.test('case 17: a visible item with a hidden duplicate is deleted', async () => {
  for (const place of ['h', 'f'] as const) {
    await apart(async (both) => {
      await put(both, both.f, 'two', undefined, 'same');
      await put(both, both.f, 'two', undefined, 'same');
      const one = await put(both, both.h, 'one', undefined, 'same');
      await exchange(both);
      await bothShow(both, { one, x: both.x });
      // The hidden one is not there for apps.
      const hidden = await both[place].remove('two', {});
      assertEquals(hidden.kind, 'not-found');
      both.clock.tick();
      await both[place].remove('one', { match: [one] });
      await bothShowAfter(both, { x: both.x });
    });
  }
});

/** After the exchange, and still after the clean-up. */
async function bothShowAfter(
  both: Case,
  expected: Record<string, string>,
): Promise<void> {
  await exchange(both);
  await bothShow(both, expected);
  both.clock.tick(181 * DAY);
  await cleanBoth(both);
  await bothShow(both, expected);
}

Deno.test('case 31: a deletion names a lost version, and the one before is unknown', async () => {
  await apart(async (both) => {
    const { home, facade, h, f } = both;
    const first = await put(both, h, 'y');
    const [kept] = (await home.held()).slice(-1);
    // Home loses this one; the Facade never gets either.
    const lost = lostEdit(await put(both, h, 'y', first));
    both.clock.tick();
    const gone = await f.remove('y', { match: [lost] });
    assertEquals(gone.kind, 'ok');
    // Now the version before arrives. The ETag told that it is replaced.
    await importRevisions(facade.store, [kept]);
    assertEquals(await shownIn(f), { x: both.x });
    both.clock.tick(181 * DAY);
    await send(facade, home);
  });
});

/** An ETag of the same content under a run that no node knows. */
function lostEdit(etag: string): string {
  const marks = etag.slice(1, -1).split('~')[1];
  const run = 'a'.repeat(26);
  return formatEtag({ rev: `${run}.9`, replaces: marks.match(/.{12}/g) ?? [] });
}

Deno.test('case 34: a calendar is removed and one with the same name is created', async () => {
  const both = await pair();
  const { home, facade, phone, entry } = both;
  await (await both.atHome()).put('a', event('a'), {});
  await exchange(both);
  const { token: old } = await both.atHome();
  const session = await login(home, phone);
  await session.removeCollection('work');
  const again = await session.create('calendar', 'work', propsNamed('work'));
  assertEquals(again.kind, 'exists');
  // Home's administration adds a random part to the name, so the path is another one.
  const next = newEntry('work-k3v9q2mt');
  const last = await withCollections({
    ...phone,
    record: { ...phone.record, version: 9 },
  }, [next]);
  await addToHome(home, [next], [last]);
  const fresh = await open(home, phone, next.path);
  const b = etagOf(await fresh.put('b', event('b'), {}));
  assertEquals(await fresh.changes(old), { kind: 'invalid-token' });
  assertEquals(await session.collection('work'), {
    kind: 'behind',
    retryAfter: 60,
  });
  // The Facade does not know the new one yet, and must not say that it does not exist.
  const there = await login(facade, phone);
  assertEquals(await there.collection(next.path), {
    kind: 'behind',
    retryAfter: 60,
  });
  await send(home, facade);
  await giveDevice(facade, last);
  // It has the calendar now, but only catching up proves that nothing is missing.
  const early = await open(facade, phone, next.path);
  assertEquals((await early.list()).kind, 'behind');
  facade.store.setCatchUp(() => Promise.resolve(true));
  assertEquals(await shownIn(early), { b });
  assertNotEquals(next.id, entry.id);
  await requireConsistent(home);
  await closePair(both);
});

Deno.test('case 36: of two lost edits only the first arrived, and a deletion names the second', async () => {
  await apart(async (both) => {
    const { home, facade, h, f, x } = both;
    const first = await put(both, h, 'x', x);
    const [arrived] = (await home.held()).slice(-1);
    const second = lostEdit(await put(both, h, 'x', first));
    await importRevisions(facade.store, [arrived]);
    assertEquals(await shownIn(f), { x: first });
    both.clock.tick();
    assertEquals((await f.remove('x', { match: [second] })).kind, 'ok');
    assertEquals(await shownIn(f), {});
    await facade.confirm();
    both.clock.tick(181 * DAY);
    facade.store.setCatchUp(() => Promise.resolve(true));
    await clean(facade.store);
    assertEquals(await shownIn(f), {});
    assertEquals(await heldAt(facade, both), []);
  });
});

Deno.test('case 37: many edits on top of a version that is lost for good', async () => {
  await apart(async (both) => {
    const { home, h, x, entry } = both;
    const conflicting = await put(both, h, 'x', x);
    const lost = lostEdit(formatEtag({
      rev: `${'b'.repeat(25)}a.1`,
      replaces: [],
    }));
    let last = lost;
    for (let i = 0; i < 130; i++) last = await put(both, h, 'x', last);
    assertNotEquals(last, conflicting);
    assertEquals(await shownIn(h), { x: last });
    assertEquals(await conflictsIn(home, entry.id), []);
    const lengths = (await heldAt(home, both)).map((r) => r.replaces.length);
    assertEquals(Math.max(...lengths), MAX_REPLACES);
    await exchange(both);
    await bothShow(both, { x: last });
    both.clock.tick(181 * DAY);
    await cleanBoth(both);
    await bothShow(both, { x: last });
    for (const node of [home, both.facade]) {
      assertEquals((await heldAt(node, both)).length, 1);
    }
  });
});

Deno.test('case 38: a phone away for more than 180 days, on a node that did not restart', async () => {
  const { node, work } = await single();
  await using _ = node;
  const calendar = await work();
  await calendar.put('x', event('u'), {});
  await calendar.put('y', event('v'), {});
  const { token } = await work();
  node.clock.tick(DAY);
  await calendar.remove('x', {});
  node.clock.tick(KEEP_MS);
  await clean(node.store);
  // `x` cannot be named any more. The phone lists everything and drops it.
  assertEquals(await calendar.changes(token), { kind: 'invalid-token' });
  assertEquals(Object.keys(await shownIn(calendar)), ['y']);
});

Deno.test('case 39: more than 100 edits, some of them not yet shared', async () => {
  for (const end of ['edited', 'deleted']) {
    for (const confirmed of [0, 6, 20, 60, 150]) {
      await apart(async (both) => {
        const { home, facade, f, entry } = both;
        let last = both.x;
        for (let i = 0; i < 150; i++) last = await put(both, f, 'x', last);
        const first = await facade.read((db) =>
          rows<{ seq: number }>(db, 'SELECT min(seq) seq FROM log')[0].seq
        );
        const early = (await facade.held()).slice(-150, -150 + confirmed || 9e9)
          .slice(0, confirmed);
        await importRevisions(home.store, early);
        await facade.confirm(first + confirmed - 1);
        await clean(facade.store, { history: 0 });
        for (let i = 0; i < 10; i++) last = await put(both, f, 'x', last);
        if (end === 'deleted') await f.remove('x', { match: [last] });
        const expected: Record<string, string> = end === 'deleted'
          ? {}
          : { x: last };
        await clean(facade.store, { history: 0 });
        assertEquals(await shownIn(f), expected);
        await send(facade, home);
        for (const days of [0, 100, 100]) {
          both.clock.tick(days * DAY);
          await cleanBoth(both);
          await bothShow(both, expected);
          for (const node of [home, facade]) {
            assertEquals(await conflictsIn(node, entry.id), []);
          }
        }
      });
    }
  }
});
