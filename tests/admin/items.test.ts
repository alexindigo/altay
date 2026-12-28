// Conflicts, history and restoring, with real content on two nodes.
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { Id } from '#altay/contract/ids.ts';
import type { Collection, NewItem } from '#altay/contract/vault.ts';
import { Refusal } from '#altay/admin/refusal.ts';
import type { ErrorCode, ItemView } from '#altay/admin/types.ts';
import { parseEtag } from '#altay/crypto/etag.ts';
import { markOf, newId } from '#altay/crypto/ids.ts';
import { deviceById, storeDevice } from '#altay/store/access.ts';
import { storedCollection } from '#altay/store/admin/change.ts';
import { removeCollection } from '#altay/store/admin/collections.ts';
import {
  conflictGroups,
  parseCursor,
  parseItem,
} from '#altay/store/admin/item-group.ts';
import {
  checkUnreadable,
  historyPage,
  isBetweenServers,
  listConflicts,
  listUnreadable,
  restoreVersion,
  viewItem,
  viewUnreadable,
} from '#altay/store/admin/items.ts';
import { changeSettings, readSettings } from '#altay/store/admin/settings.ts';
import { clean } from '#altay/store/clean.ts';
import {
  allCleared,
  applyCleared,
  prepareCleared,
} from '#altay/store/cleared.ts';
import { rows } from '#altay/store/database.ts';
import { importRevisions } from '#altay/store/import.ts';
import {
  DAY,
  dump,
  etagOf,
  forge,
  propsNamed,
  requireConsistent,
  send,
  shownIn,
  TestNode,
} from '../store/setup.ts';
import {
  type Family,
  family,
  type Gadget,
  gadget,
  openNamed,
  signIn,
} from './family.ts';

const event = (uid: string, title: string, day = 27): NewItem => ({
  contentType: 'text/calendar; charset=utf-8',
  body: [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTART;VALUE=DATE:202612${day}`,
    `SUMMARY:${title}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n'),
});

type Pair = Family & {
  away: TestNode;
  phone: Gadget;
  here: () => Promise<Collection>;
  there: () => Promise<Collection>;
  /** Everything arrives on both sides. */
  meet: () => Promise<void>;
  [Symbol.asyncDispose]: () => Promise<void>;
};

async function pair(): Promise<Pair> {
  const home = await family();
  const { node, mara } = home;
  await node.pair();
  const away = new TestNode({ clock: node.clock, role: 'facade' });
  await away.pair();
  const phone = await gadget(node, mara, 'mara');
  const record = (await node.read((db) => deviceById(db, phone.id)))!;
  await away.store.write((db) =>
    Promise.resolve(away.store.commit(() => storeDevice(db, record, null)))
  );
  await send(node, away);
  return {
    ...home,
    away,
    phone,
    here: () => openNamed(node, phone, 'Family'),
    there: () => openNamed(away, phone, 'Family'),
    meet: async () => {
      await send(node, away);
      await send(away, node);
    },
    async [Symbol.asyncDispose]() {
      await node[Symbol.asyncDispose]();
      await away[Symbol.asyncDispose]();
    },
  };
}

const conflictsOf = ({ node }: { node: TestNode }) =>
  node.store.read(listConflicts);
const historyOf = async ({ node }: { node: TestNode }) =>
  (await node.store.read((db) => historyPage(db, null))).items;
const view = ({ node }: { node: TestNode }, id: string) =>
  node.store.read((db) => viewItem(db, id, null));
const short = ({ versions }: ItemView) =>
  versions.map(({ state, content, recordedBy }) =>
    `${state} ${recordedBy} ${content?.title ?? '-'}`
  );
const seenIn = ({ versions }: ItemView) =>
  versions.filter(({ state }) => state !== 'replaced').map(({ id }) => id);

async function refused(
  work: () => Promise<unknown>,
  code: ErrorCode,
): Promise<void> {
  assertEquals((await assertRejects(work, Refusal)).code, code);
}

/** The public server learns from the log what Home has deleted. */
async function tellAway({ node, away }: Pair): Promise<void> {
  const { store } = away;
  const marks = await prepareCleared(
    await node.read((db) => [...allCleared(db)]),
  );
  await store.write((db) =>
    Promise.resolve(
      store.commit(() => applyCleared(store, db, marks, store.clock())),
    )
  );
}

/** One event, changed on both sides while the link is down. The one of Home is later. */
async function clash(both: Pair): Promise<void> {
  const { clock } = both.node;
  await (await both.here()).put('a.ics', event('a', 'First'), {});
  await both.meet();
  clock.tick();
  await (await both.there()).put('a.ics', event('a', 'Away'), {});
  clock.tick();
  await (await both.here()).put('a.ics', event('a', 'Home', 28), {});
  clock.tick();
  await both.meet();
}

Deno.test('two edits of one event: both are shown, and either can be kept', async () => {
  for (const keep of ['Home', 'Away']) {
    await using both = await pair();
    await clash(both);
    const { conflicts, unreadable } = await conflictsOf(both);
    assertEquals(unreadable, []);
    assertEquals(conflicts.length, 1);
    const [{ id, title, date, collection, competing }] = conflicts;
    assertEquals([title, date, competing], ['Home', '2026-12-28', 1]);
    assertEquals([collection.name, collection.removed], ['Family', false]);
    const before = await view(both, id);
    assertEquals(short(before), [
      'shown home Home',
      'competing away Away',
      'replaced home First',
    ]);
    assertEquals(before.otherDifferences, false);
    const [group] = await both.node.read(conflictGroups);
    assert(isBetweenServers(group));

    const chosen = before.versions.find((one) => one.content?.title === keep)!;
    const restored = await restoreVersion(both.node.store, id, {
      version: chosen.id,
      seen: seenIn(before),
    });
    assertEquals(restored, id);
    const after = short(await view(both, id));
    assertEquals(after[0], `shown home ${keep}`);
    assertEquals(after.length, 4);
    assert(after.slice(1).every((text) => text.startsWith('replaced')));
    assertEquals((await conflictsOf(both)).conflicts, []);
    await both.meet();
    assertEquals(
      await shownIn(await both.here()),
      await shownIn(await both.there()),
    );
    await requireConsistent(both.node);
  }
});

Deno.test('in a calendar for several kinds each entry says what it is', async () => {
  await using both = await pair();
  const session = await signIn(both.node, both.phone);
  await session.create('calendar', 'all', {
    ...propsNamed('All'),
    components: ['VEVENT', 'VTODO', 'VJOURNAL'],
  });
  const all = await openNamed(both.node, both.phone, 'All');
  const names = { VEVENT: 'event', VTODO: 'task', VJOURNAL: 'note' };
  for (const [component, uid] of Object.entries(names)) {
    for (const title of ['First', 'Second']) {
      const { body, contentType } = event(uid, title);
      const item = {
        contentType,
        body: body.replaceAll('VEVENT', component),
      };
      assertEquals((await all.put(`${uid}.ics`, item, {})).kind, 'ok');
      both.node.clock.tick();
    }
  }
  const refs = await historyOf(both);
  assertEquals(refs.map(({ kind }) => kind), ['note', 'task', 'event']);
  assertEquals(refs[1].collection.contents, ['events', 'tasks', 'notes']);
  assertEquals((await view(both, refs[1].id)).kind, 'task');
  await all.remove('task.ics', {});
  assertEquals((await historyOf(both))[0].kind, 'task');
});

Deno.test('the day of deletion follows the setting at once', async () => {
  await using both = await pair();
  await clash(both);
  const { store, clock } = both.node;
  const learned = clock.time;
  const days = async () => {
    const [{ id, deletedAt }] = (await conflictsOf(both)).conflicts;
    const [shown, lost, old] = (await view(both, id)).versions;
    assert(!('deletedAt' in shown) && !('deletedAt' in old));
    assert(lost.state === 'competing');
    assertEquals(lost.deletedAt, deletedAt);
    return (deletedAt! - learned) / DAY;
  };
  clock.tick(5 * DAY);
  assertEquals(await store.read((db) => Promise.resolve(readSettings(db))), {
    conflictDays: 180,
  });
  assertEquals(await days(), 180);
  for (const conflictDays of [1, 30, 400]) {
    await changeSettings(store, { conflictDays });
    assertEquals(await days(), conflictDays);
  }
  const before = await dump(both.node);
  for (const conflictDays of [0, -1, 1.5, 1e9, Infinity, NaN]) {
    await refused(() => changeSettings(store, { conflictDays }), 'invalid');
  }
  assertEquals(await dump(both.node), before);
});

Deno.test('after its days a competing version is in no list, no history and no database', async () => {
  await using both = await pair();
  await clash(both);
  const { node, away } = both;
  const { clock, store } = node;
  const [{ id, deletedAt }] = (await conflictsOf(both)).conflicts;
  const [shown, lost, old] = (await view(both, id)).versions;
  assertEquals(deletedAt, clock.time + 180 * DAY);
  const apps = await shownIn(await both.here());
  const has = (one: TestNode, rev: string) =>
    one.read((db) =>
      rows(db, 'SELECT 1 FROM revisions WHERE rev = ?', rev).length > 0
    );

  // Not before the last moment of its last day.
  clock.time = deletedAt!;
  await clean(store);
  assertEquals((await conflictsOf(both)).conflicts.length, 1);
  assert(await has(node, lost.id));
  clock.tick(1);
  await clean(store);
  assertEquals((await conflictsOf(both)).conflicts, []);
  assertEquals((await view(both, id)).versions.map((one) => one.id), [
    shown.id,
  ]);
  assertEquals(await historyOf(both), []);
  assertEquals(await has(node, lost.id), false);
  // The first version was only the ordinary history, and has had its days as well.
  assertEquals(await has(node, old.id), false);
  await requireConsistent(node);

  // The public server learns of it from the log.
  const marks = await prepareCleared(
    await node.read((db) => [...allCleared(db)]),
  );
  assertEquals(marks.map(({ cleared }) => cleared.rev), [lost.id]);
  await away.store.write((db) =>
    Promise.resolve(
      away.store.commit(() => applyCleared(away.store, db, marks, clock.now())),
    )
  );
  await clean(away.store);
  assertEquals(await has(away, lost.id), false);
  await requireConsistent(away);
  for (const calendar of [await both.here(), await both.there()]) {
    assertEquals(await shownIn(calendar), apps);
  }
});

Deno.test('a forged version over good events does not shorten their history', async () => {
  await using both = await pair();
  const { node, away, shared } = both;
  const { clock, store } = node;
  const calendar = await both.here();
  const good = ['b', 'c', 'd'];
  for (const name of ['a', ...good, 'deleted']) {
    await calendar.put(name, event(name, `Good ${name}`), {});
  }
  // An event with two versions, and one that has never been changed: that one had no history until now.
  clock.tick();
  await calendar.put('b', event('b', 'Better b'), {});
  await calendar.remove('deleted', {});
  await both.meet();
  const before = await shownIn(calendar);
  const revs = [
    ...good.map((name) => parseEtag(before[name])!.rev),
    ...await node.read((db) =>
      rows<{ rev: string }>(
        db,
        "SELECT rev FROM revisions WHERE kind = 'deleted'",
      ).map(({ rev }) => rev)
    ),
  ];
  const replaces = await Promise.all(revs.map(markOf));
  clock.tick();
  const roots = await node.read((db) => storedCollection(db, shared));
  const lie = event('a', 'Forged');
  const forged = await forge(
    away,
    { ...roots, id: shared },
    'a',
    lie,
    replaces,
  );
  await both.meet();
  const learned = clock.time;
  assertEquals(await shownIn(calendar), { a: before.a });

  // Home deletes it after a week. The good ones are ordinary replaced versions, on both servers.
  await changeSettings(store, { conflictDays: 7 });
  clock.tick(7 * DAY + 1);
  await clean(store);
  await tellAway(both);
  await clean(away.store);
  assertEquals((await conflictsOf(both)).conflicts, []);
  const has = async (rev: string) =>
    await Promise.all(
      [node, away].map((one) =>
        one.read((db) =>
          rows(db, 'SELECT 1 FROM revisions WHERE rev = ?', rev).length > 0
        )
      ),
    );
  assertEquals(await has(forged), [false, false]);
  for (const rev of revs) assertEquals(await has(rev), [true, true]);

  // The page of the history has each of them, and restores one.
  const titles = async () =>
    (await historyOf(both)).map(({ title }) => title).sort();
  const all = ['Better b', 'Good c', 'Good d', 'Good deleted'];
  assertEquals(await titles(), all);
  const item = (await historyOf(both)).find((one) => one.title === 'Good c')!;
  const now = await view(both, item.id);
  assertEquals(short(now), ['replaced home Good c']);
  const restored = await restoreVersion(store, item.id, {
    version: now.versions[0].id,
    seen: seenIn(now),
  });
  assertEquals(restored, item.id);
  assertEquals(Object.keys(await shownIn(calendar)), ['a', 'c']);
  await both.meet();
  assertEquals(await shownIn(await both.there()), await shownIn(calendar));

  // Until their own 180 days are over.
  const { token } = await both.here();
  for (const [time, left] of [[-1, true], [0, false]] as const) {
    clock.time = learned + 180 * DAY + time;
    for (const one of [node, away]) await clean(one.store);
    for (const rev of revs) assertEquals(await has(rev), [left, left]);
  }
  assertEquals(await historyOf(both), []);
  // No phone has to read everything because of that.
  assertEquals((await calendar.changes(token)).kind, 'ok');
  for (const one of [node, away]) await requireConsistent(one);
});

Deno.test('what a deleted duplicate had replaced is in the history of the event that is shown', async () => {
  await using both = await pair();
  const { node } = both;
  const { clock, store } = node;
  await (await both.there()).put('b.ics', event('u', 'First away'), {});
  clock.tick();
  await (await both.there()).put('b.ics', event('u', 'Away'), {});
  clock.tick();
  await (await both.here()).put('a.ics', event('u', 'Home'), {});
  await both.meet();
  const [{ id }] = (await conflictsOf(both)).conflicts;
  await changeSettings(store, { conflictDays: 7 });
  clock.tick(7 * DAY + 1);
  await clean(store);
  assertEquals((await historyOf(both)).map((one) => one.id), [id]);
  const now = await view(both, id);
  const lines = ['shown home Home', 'replaced away First away'];
  assertEquals(short(now), lines);
  // Also when its old name is asked for.
  const { collection } = parseItem(id)!;
  const [{ object }] = await node.read((db) =>
    rows<{ object: string }>(
      db,
      'SELECT object FROM objects WHERE shown IS NULL',
    )
  );
  assertEquals(await view(both, `${collection}-${object}`), now);
  // It comes back under the name that is shown.
  const restored = await restoreVersion(store, id, {
    version: now.versions[1].id,
    seen: seenIn(now),
  });
  assertEquals(restored, id);
  assertEquals(Object.keys(await shownIn(await both.here())), ['a.ics']);
  assertEquals((await view(both, id)).title, 'First away');
  await requireConsistent(node);
});

Deno.test('a shorter time deletes at the next clean-up, a longer one waits', async () => {
  await using both = await pair();
  await clash(both);
  const { store, clock } = both.node;
  const count = async () => {
    await clean(store);
    return (await conflictsOf(both)).conflicts.length;
  };
  clock.tick(10 * DAY + 1);
  assertEquals(await count(), 1);
  await changeSettings(store, { conflictDays: 11 });
  assertEquals(await count(), 1);
  await changeSettings(store, { conflictDays: 10 });
  assertEquals(await count(), 0);
});

Deno.test('a version that has to wait has no day, and says for what', async () => {
  await using both = await pair();
  const { node } = both;
  const { clock, store } = node;
  await (await both.here()).put('a.ics', event('a', 'Home'), {});
  clock.tick();
  await (await both.there()).put('a.ics', event('a', 'Away'), {});
  await importRevisions(store, await both.away.held());
  const deletion = async () => {
    const [{ id, deletedAt, waitsFor }] = (await conflictsOf(both)).conflicts;
    const lost = (await view(both, id)).versions[1];
    assert(lost.state === 'competing');
    assertEquals([lost.deletedAt, lost.waitsFor], [deletedAt, waitsFor]);
    return { deletedAt, waitsFor };
  };
  assertEquals(await deletion(), { deletedAt: null, waitsFor: 'server' });
  const day = clock.time + 180 * DAY;
  // However long that takes.
  clock.tick(400 * DAY);
  await clean(store);
  assertEquals(await deletion(), { deletedAt: null, waitsFor: 'server' });
  await both.meet();
  assertEquals(await deletion(), { deletedAt: day, waitsFor: null });
  await clean(store);
  assertEquals((await conflictsOf(both)).conflicts, []);
});

Deno.test('a version under the name of another conflict waits for that one', async () => {
  await using both = await pair();
  const { node } = both;
  const { clock, store } = node;
  await (await both.there()).put('x.ics', event('other', 'Under it'), {});
  clock.tick();
  await (await both.here()).put('x.ics', event('u', 'Hidden'), {});
  clock.tick();
  await (await both.there()).put('y.ics', event('u', 'Visible'), {});
  await both.meet();
  const [{ id, competing, deletedAt }] = (await conflictsOf(both)).conflicts;
  assertEquals([competing, deletedAt], [2, clock.time + 180 * DAY]);
  const words = (await view(both, id)).versions.flatMap((one) =>
    one.state === 'competing' ? [[one.content.title, one.waitsFor]] : []
  );
  assertEquals(words, [['Hidden', 'other-version'], ['Under it', null]]);
  // Both go at once, because the first one makes the second possible.
  clock.tick(181 * DAY);
  await clean(store);
  assertEquals((await conflictsOf(both)).conflicts, []);
  assertEquals(Object.keys(await shownIn(await both.here())), ['y.ics']);
});

Deno.test('a decision about something else than what is there changes nothing', async () => {
  await using both = await pair();
  await clash(both);
  const [{ id }] = (await conflictsOf(both)).conflicts;
  const before = await view(both, id);
  const [shown, competing, replaced] = before.versions.map(({ id }) => id);
  const restore = (version: string, seen: string[], item = id) => () =>
    restoreVersion(both.node.store, item, { version, seen });
  await refused(restore(shown, [shown]), 'changed');
  await refused(restore(shown, [shown, replaced]), 'changed');
  await refused(restore(shown, [shown, shown]), 'changed');
  await refused(restore('x', [shown, competing]), 'changed');
  const missing = `${newId()}-${newId()}`;
  await refused(restore(shown, [shown, competing], missing), 'not_found');
  await refused(restore(shown, [shown, competing], 'x'), 'not_found');
  assertEquals(await view(both, id), before);
  await (await both.here()).put('a.ics', event('a', 'Newer'), {});
  await refused(restore(competing, [shown, competing]), 'changed');
});

Deno.test('the same invitation under two names is one conflict', async () => {
  await using both = await pair();
  await (await both.there()).put('b.ics', event('u', 'Away'), {});
  both.node.clock.tick();
  await (await both.here()).put('a.ics', event('u', 'Home'), {});
  await both.meet();
  const { conflicts } = await conflictsOf(both);
  assertEquals(conflicts.map(({ competing }) => competing), [1]);
  const { id } = conflicts[0];
  const before = await view(both, id);
  assertEquals(short(before), ['shown home Home', 'competing away Away']);
  // Also when the hidden one is asked for.
  const { collection, object } = parseItem(id)!;
  const hidden = await both.node.read((db) =>
    db.prepare(
      `SELECT object FROM objects WHERE collection = ? AND object <> ?
         AND uid_tag IS NOT NULL`,
    ).get(collection, object) as { object: string }
  );
  assertEquals(await view(both, `${collection}-${hidden.object}`), before);
  // The other one is saved under the name that is shown.
  await restoreVersion(both.node.store, id, {
    version: before.versions[1].id,
    seen: seenIn(before),
  });
  assertEquals(Object.keys(await shownIn(await both.here())), ['a.ics']);
  assertEquals((await view(both, id)).title, 'Away');
  assertEquals((await conflictsOf(both)).conflicts, []);
  assertEquals((await historyOf(both)).map((one) => one.id), [id]);
});

Deno.test('two events under one name can both be kept', async () => {
  await using both = await pair();
  await (await both.there()).put('a.ics', event('one', 'Away'), {});
  both.node.clock.tick();
  await (await both.here()).put('a.ics', event('two', 'Home'), {});
  await both.meet();
  const [{ id }] = (await conflictsOf(both)).conflicts;
  const before = await view(both, id);
  const restored = await restoreVersion(both.node.store, id, {
    version: before.versions[1].id,
    seen: seenIn(before),
  });
  assert(restored !== id);
  assertEquals((await view(both, id)).title, 'Home');
  assertEquals((await view(both, restored)).title, 'Away');
  assertEquals((await conflictsOf(both)).conflicts, []);
  assertEquals(Object.keys(await shownIn(await both.here())).length, 2);
  await requireConsistent(both.node);
});

Deno.test('keeping what is shown ends every kind of conflict', async () => {
  const kinds = [
    { name: 'b.ics', uid: 'one', what: 'one event under two names' },
    { name: 'a.ics', uid: 'two', what: 'two events under one name' },
  ];
  for (const { name, uid, what } of kinds) {
    await using both = await pair();
    await (await both.there()).put(name, event(uid, 'Away'), {});
    both.node.clock.tick();
    await (await both.here()).put('a.ics', event('one', 'Home'), {});
    await both.meet();
    const [{ id }] = (await conflictsOf(both)).conflicts;
    const before = await view(both, id);
    assertEquals(
      short(before),
      ['shown home Home', 'competing away Away'],
      what,
    );
    both.node.clock.tick();
    const kept = await restoreVersion(both.node.store, id, {
      version: before.versions[0].id,
      seen: seenIn(before),
    });
    assertEquals(kept, id, what);
    assertEquals(short(await view(both, id)), [
      'shown home Home',
      'replaced home Home',
      'replaced away Away',
    ], what);
    await both.meet();
    assertEquals((await conflictsOf(both)).conflicts, [], what);
    for (const side of [both.here, both.there]) {
      assertEquals(Object.keys(await shownIn(await side())), ['a.ics'], what);
    }
    await requireConsistent(both.node);
  }
});

Deno.test('an old version that needs a new name still ends the conflict', async () => {
  await using both = await pair();
  await (await both.here()).put('a.ics', event('zero', 'Zero'), {});
  await both.meet();
  for (const [side, uid] of [['there', 'one'], ['here', 'two']] as const) {
    both.node.clock.tick();
    const calendar = await both[side]();
    await calendar.remove('a.ics', {});
    await calendar.put('a.ics', event(uid, uid), {});
  }
  await both.meet();
  const [{ id }] = (await conflictsOf(both)).conflicts;
  const before = await view(both, id);
  const old = before.versions.find((one) => one.content?.title === 'Zero')!;
  assertEquals(old.state, 'replaced');
  const restored = await restoreVersion(both.node.store, id, {
    version: old.id,
    seen: seenIn(before),
  });
  assertEquals((await view(both, restored)).title, 'Zero');
  assertEquals((await view(both, id)).title, 'two');
  assertEquals((await conflictsOf(both)).conflicts, []);
  await requireConsistent(both.node);
});

Deno.test('a deleted event comes back from its history', async () => {
  await using both = await pair();
  const calendar = await both.here();
  await calendar.put('a.ics', event('a', 'Kept'), {});
  assertEquals(await historyOf(both), []);
  both.node.clock.tick();
  await calendar.remove('a.ics', {});
  const [ref] = await historyOf(both);
  assertEquals([ref.title, ref.changedAt], ['Kept', both.node.clock.time]);
  const before = await view(both, ref.id);
  assertEquals(short(before), ['shown home -', 'replaced home Kept']);
  const [deletion, version] = before.versions.map(({ id }) => id);
  await refused(
    () =>
      restoreVersion(both.node.store, ref.id, {
        version: deletion,
        seen: [deletion],
      }),
    'bad_request',
  );
  await restoreVersion(both.node.store, ref.id, { version, seen: [deletion] });
  assertEquals(Object.keys(await shownIn(calendar)), ['a.ics']);
  assertEquals((await view(both, ref.id)).title, 'Kept');
});

Deno.test('an event that lives under another name is updated there', async () => {
  await using both = await pair();
  const calendar = await both.here();
  await calendar.put('a.ics', event('a', 'Old'), {});
  both.node.clock.tick();
  await calendar.remove('a.ics', {});
  const [ref] = await historyOf(both);
  const before = await view(both, ref.id);
  both.node.clock.tick();
  await calendar.put('b.ics', event('a', 'New'), {});
  // The old name has no history of its own any more.
  assertEquals(await historyOf(both), []);
  const restored = await restoreVersion(both.node.store, ref.id, {
    version: before.versions[1].id,
    seen: seenIn(before),
  });
  assert(restored !== ref.id);
  assertEquals((await view(both, restored)).title, 'Old');
  assertEquals(Object.keys(await shownIn(calendar)), ['b.ics']);
});

Deno.test('history goes on page by page, the latest first', async () => {
  await using both = await pair();
  const calendar = await both.here();
  const names = Array.from({ length: 60 }, (_, i) => `${i}`);
  for (const name of names) {
    await calendar.put(name, event(name, name), {});
    // Two at the same moment, so that the time alone does not order them.
    if (Number(name) % 2 === 0) both.node.clock.tick();
  }
  for (const name of names) {
    await calendar.put(name, event(name, `${name}!`), {});
  }
  const titles: (string | null)[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page: Awaited<ReturnType<typeof historyPage>> = await both.node.store
      .read((db) => historyPage(db, cursor));
    titles.push(...page.items.map(({ title }) => title));
    cursor = page.next;
    pages++;
  } while (cursor !== null);
  assertEquals(titles.toSorted(), names.map((name) => `${name}!`).toSorted());
  assertEquals(pages, 3);
  for (const wrong of ['', 'x', '1-', `1-${newId()}`, `-1-${newId()}-a`]) {
    assertEquals(parseCursor(wrong), null);
    await refused(
      () => both.node.store.read((db) => historyPage(db, wrong)),
      'bad_request',
    );
  }
});

Deno.test('the order of the history fits its times, also after a clock was set back', async () => {
  await using both = await pair();
  const calendar = await both.here();
  const { clock } = both.node;
  await calendar.put('early', event('e', 'Early'), {});
  clock.tick(1000);
  await calendar.put('early', event('e', 'Early!'), {});
  clock.tick(1000);
  await calendar.put('old', event('m', 'Moved'), {});
  // Its new name has an earlier time than the version that it replaces.
  clock.tick(-2000);
  const session = await signIn(both.node, both.phone);
  const { path } = calendar;
  await session.move({ path, name: 'old' }, { path, name: 'new' }, {}, false);
  const items = await historyOf(both);
  assertEquals(items.map(({ title }) => title), ['Moved', 'Early!']);
  const times = items.map(({ changedAt }) => changedAt);
  assertEquals(times, times.toSorted((a, b) => b - a));
});

Deno.test('the history of a removed calendar can be read, not restored', async () => {
  await using both = await pair();
  await clash(both);
  await removeCollection(both.node.store, both.shared);
  assertEquals((await conflictsOf(both)).conflicts, []);
  const [ref] = await historyOf(both);
  assertEquals(ref.collection.removed, true);
  assertEquals(ref.collection.name, 'Family');
  const now = await view(both, ref.id);
  assertEquals(short(now), [
    'replaced home Home',
    'replaced away Away',
    'replaced home First',
  ]);
  await refused(
    () =>
      restoreVersion(both.node.store, ref.id, {
        version: now.versions[0].id,
        seen: [],
      }),
    'collection_removed',
  );
});

Deno.test('an edit that cannot be read is named, until the admin has seen it', async () => {
  await using both = await pair();
  await (await both.there()).put('a.ics', event('a', 'x'), {});
  const [revision] = (await both.away.held(both.shared))
    .filter(({ kind }) => kind === 'item');
  const unknown: Id = newId();
  const { sealed } = revision;
  const broken = `${sealed.slice(0, 40)}${sealed[40] === 'A' ? 'B' : 'A'}${
    sealed.slice(41)
  }`;
  both.node.clock.tick();
  await importRevisions(both.node.store, [{ ...revision, sealed: broken }]);
  const second = { ...revision, collection: unknown, rev: `${newId()}.1` };
  await importRevisions(both.node.store, [second]);
  const all = await both.node.store.read(listUnreadable);
  assertEquals(all.map(({ id }) => id), [second.rev, revision.rev]);
  assertEquals(all.map(({ collection }) => collection?.name), [
    undefined,
    'Family',
  ]);
  assertEquals(all[0].receivedAt, both.node.clock.time);
  await checkUnreadable(both.node.store, revision.rev);
  const left = (await conflictsOf(both)).unreadable;
  assertEquals(left.map(({ id }) => id), [second.rev]);
  const again = () =>
    both.node.store.read((db) => viewUnreadable(db, revision.rev));
  await refused(again, 'not_found');
  await refused(
    () => checkUnreadable(both.node.store, revision.rev),
    'not_found',
  );
  const kept = await both.node.read((db) =>
    db.prepare("SELECT 1 FROM revisions WHERE place = 'quarantined'").all()
  );
  assertEquals(kept.length, 2);
});

Deno.test('a phone that is behind deletes what was changed: the edit wins, without a conflict', async () => {
  await using both = await pair();
  const etag = etagOf(
    await (await both.here()).put('a.ics', event('a', 'First'), {}),
  );
  await both.meet();
  both.node.clock.tick();
  await (await both.here()).put('a.ics', event('a', 'Edited'), {});
  both.node.clock.tick();
  await (await both.there()).remove('a.ics', { match: [etag] });
  await both.meet();
  assertEquals((await conflictsOf(both)).conflicts, []);
  const [ref] = await historyOf(both);
  assertEquals(short(await view(both, ref.id)), [
    'shown home Edited',
    'replaced away -',
    'replaced home First',
  ]);
});
