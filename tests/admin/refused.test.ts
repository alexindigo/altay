// Edits that apps lost with 412: listed, compared, restored and deleted. They are put into the store by hand here.
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { Id, Position } from '#altay/contract/ids.ts';
import type { NewItem } from '#altay/contract/vault.ts';
import { Refusal } from '#altay/admin/refusal.ts';
import { formatPosition, newId } from '#altay/crypto/ids.ts';
import { collectionKeys } from '#altay/crypto/keys.ts';
import { sealRevision } from '#altay/crypto/revision.ts';
import { rootsOf } from '#altay/store/access.ts';
import { removeCollection, share } from '#altay/store/admin/collections.ts';
import { removeDevice } from '#altay/store/admin/devices.ts';
import {
  historyPage,
  listConflicts,
  restoreVersion,
  viewItem,
} from '#altay/store/admin/items.ts';
import { removePerson } from '#altay/store/admin/people.ts';
import { changeSettings } from '#altay/store/admin/settings.ts';
import { clean } from '#altay/store/clean.ts';
import { appendEntries, readNode } from '#altay/store/log.ts';
import { insertRefused, listRefused } from '#altay/store/refused.ts';
import { loadRevision } from '#altay/store/revisions.ts';
import {
  DAY,
  listOf,
  requireConsistent,
  shownIn,
  type TestNode,
} from '../store/setup.ts';
import {
  collectionNamed,
  family,
  type Gadget,
  gadget,
  openNamed,
} from './family.ts';

const event = (uid: string, title: string, more = ''): NewItem => ({
  contentType: 'text/calendar; charset=utf-8',
  body: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n' +
    `UID:${uid}\r\nDTSTART;VALUE=DATE:20261227\r\nSUMMARY:${title}\r\n${more}` +
    'END:VEVENT\r\nEND:VCALENDAR\r\n',
});

type Refused = {
  uid: string | null;
  name?: string;
  item?: NewItem;
  device?: Id;
  account?: Id | null;
  away?: boolean;
};

/** What the store does when an app gets 412 here, or when the entry of the Facade arrives. */
async function refuse(
  { store }: TestNode,
  collection: Id,
  { uid, name = 'a.ics', item, device = newId(), account = null, away }:
    Refused,
): Promise<Position> {
  return await store.write(async (db) => {
    const roots = rootsOf(db, collection)!;
    const run = away ? newId() : store.run;
    const rev = formatPosition(run, readNode(db).seq + 1);
    const time = store.clock();
    const revision = await sealRevision(
      await collectionKeys(roots),
      { collection, rev, key: roots.seals[0].key, replaces: [], time },
      { kind: 'item', name, uid, ...item ?? event(uid!, 'Refused') },
    );
    return store.commit(() => {
      if (!away) {
        appendEntries(db, run, [{
          at: rev,
          type: 'refused',
          device,
          revision,
        }]);
      }
      insertRefused(db, { revision, device, account, learned: time });
      return rev;
    });
  });
}

type Scene = Awaited<ReturnType<typeof family>> & { phone: Gadget };

/** An event `Shown` in Mara's calendar, and Jun's phone. */
async function scene(): Promise<Scene> {
  const all = await family();
  const own = await gadget(all.node, all.mara, 'mara');
  await (await openNamed(all.node, own, 'Family'))
    .put('a.ics', event('a', 'Shown'), {});
  all.node.clock.tick();
  const phone = await gadget(all.node, all.jun, 'jun');
  return { ...all, phone };
}

const editsOf = async ({ store }: TestNode) =>
  (await store.read(listConflicts)).refused;
const view = ({ store }: TestNode, id: string) =>
  store.read((db) => viewItem(db, id, null));
const titles = async (node: TestNode, id: string) =>
  (await view(node, id)).versions.map(({ state, content }) =>
    `${state} ${content?.title}`
  );
const shownTo = async (node: TestNode, person: Id) =>
  await shownIn(
    await openNamed(node, await gadget(node, person, 'mara'), 'Family'),
  );

const replacedBy = (node: TestNode, rev: Position) =>
  node.read((db) => loadRevision(db, rev)!.replaces);

async function refusedWith(
  work: () => Promise<unknown>,
  code: string,
): Promise<void> {
  assertEquals((await assertRejects(work, Refusal)).code, code);
}

Deno.test('a refused edit is listed with whose it was, and apps see no difference', async () => {
  const { node, mara, jun, shared, phone } = await scene();
  await using _ = node;
  const before = await shownTo(node, mara);
  const own = { uid: 'a', device: phone.id, account: jun };
  const rev = await refuse(node, shared, own);
  assertEquals(await shownTo(node, mara), before);
  const learned = node.clock.time;
  const [listed, ...others] = await editsOf(node);
  assertEquals(others, []);
  assertEquals(listed, {
    item: { ...listed.item, title: 'Shown', date: '2026-12-27' },
    version: rev,
    time: { date: '2026-12-27', time: null, zone: null },
    refusedAt: learned,
    deletedAt: learned + 180 * DAY,
    person: { id: jun, name: 'Jun Vale', username: 'jun' },
    device: { id: phone.id, name: "Jun's Android phone" },
  });
  // Nothing competes with what is shown.
  assertEquals((await node.store.read(listConflicts)).conflicts, []);
  const { versions } = await view(node, listed.item.id);
  assertEquals(versions.map(({ state }) => state), ['shown', 'refused']);
  const [, edit] = versions;
  assert(edit.state === 'refused');
  assertEquals(edit.id, rev);
  assertEquals([edit.recordedBy, edit.recordedAt], ['home', learned]);
  assertEquals(edit.content.title, 'Refused');
  assertEquals(edit.person?.name, 'Jun Vale');
  assertEquals(edit.device, { id: phone.id, name: "Jun's Android phone" });
  // It is no history: nothing was replaced.
  const history = await node.store.read((db) => historyPage(db, null));
  assertEquals(history.items, []);
  await requireConsistent(node);
});

Deno.test('it stays when the device or the person is gone', async () => {
  const { node, jun, shared, phone } = await scene();
  await using _ = node;
  await refuse(node, shared, { uid: 'a', device: phone.id, account: jun });
  node.clock.tick();
  await refuse(node, shared, { uid: 'a', away: true });
  const [{ item: { id } }] = await editsOf(node);
  const whose = async () =>
    (await view(node, id)).versions.flatMap((one) =>
      one.state === 'refused'
        ? [[one.recordedBy, one.person?.username, one.device?.name]]
        : []
    );
  const unknown = ['away', undefined, undefined];
  assertEquals(await whose(), [
    unknown,
    ['home', 'jun', "Jun's Android phone"],
  ]);
  await removeDevice(node.store, phone.id);
  assertEquals(await whose(), [unknown, ['home', 'jun', undefined]]);
  await removePerson(node.store, jun, { handOver: [] });
  assertEquals(await whose(), [unknown, ['home', undefined, undefined]]);
});

Deno.test('restoring one makes it a version, and leaves the others', async () => {
  const { node, mara, shared } = await scene();
  await using _ = node;
  const first = await refuse(node, shared, { uid: 'a' });
  node.clock.tick();
  const other = event('a', 'Another');
  await refuse(node, shared, { uid: 'a', item: other });
  const [{ item: { id } }] = await editsOf(node);
  const { versions } = await view(node, id);
  const shown = versions[0].id;
  const restore = (version: string, seen: string[]) =>
    restoreVersion(node.store, id, { version, seen });
  await refusedWith(() => restore(first, []), 'changed');
  await refusedWith(() => restore(first, [shown, first]), 'changed');
  node.clock.tick();
  assertEquals(await restore(first, [shown]), id);
  assertEquals(await titles(node, id), [
    'shown Refused',
    'refused Another',
    'replaced Shown',
  ]);
  assertEquals(Object.keys(await shownTo(node, mara)), ['a.ics']);
  const [now] = (await view(node, id)).versions;
  await refusedWith(() => restore(first, [now.id]), 'changed');
  // A refused edit is never named in what a version replaces.
  assertEquals((await replacedBy(node, now.id)).length, 1);
  await requireConsistent(node);
});

Deno.test('it belongs to the item with its UID, whatever the name is now', async () => {
  const { node, mara, shared } = await scene();
  await using _ = node;
  const phone = await gadget(node, mara, 'mara');
  const calendar = await openNamed(node, phone, 'Family');
  await refuse(node, shared, { uid: 'a' });
  const [{ item: before }] = await editsOf(node);
  node.clock.tick();
  await calendar.remove('a.ics', {});
  assertEquals((await editsOf(node)).map(({ item }) => item.id), [before.id]);
  await calendar.put('b.ics', event('a', 'Renamed'), {});
  const [{ item: after }] = await editsOf(node);
  assert(after.id !== before.id);
  assertEquals(after.title, 'Renamed');
  const old = await titles(node, before.id);
  assertEquals(old.includes('refused Refused'), false);
  const { versions } = await view(node, after.id);
  const edit = versions.find(({ state }) => state === 'refused')!;
  await restoreVersion(node.store, after.id, {
    version: edit.id,
    seen: [versions[0].id],
  });
  assertEquals(Object.keys(await shownIn(calendar)), ['b.ics']);
});

Deno.test('one that has no item any more can still be seen and restored', async () => {
  const { node, mara, shared } = await scene();
  await using _ = node;
  const lost = { uid: 'gone', name: 'gone.ics' };
  const version = await refuse(node, shared, lost);
  const [{ item: conflict }] = await editsOf(node);
  assertEquals([conflict.title, conflict.date, conflict.changedAt], [
    'Refused',
    '2026-12-27',
    node.clock.time,
  ]);
  assertEquals(await titles(node, conflict.id), ['refused Refused']);
  const id = await restoreVersion(node.store, conflict.id, {
    version,
    seen: [],
  });
  assertEquals(id, conflict.id);
  assertEquals(Object.keys(await shownTo(node, mara)).sort(), [
    'a.ics',
    'gone.ics',
  ]);
  assertEquals(await editsOf(node), []);
});

Deno.test('one whose name another event has gets a new name', async () => {
  const { node, mara, shared } = await scene();
  await using _ = node;
  const version = await refuse(node, shared, { uid: 'other' });
  const [{ item: { id } }] = await editsOf(node);
  const [shown] = (await view(node, id)).versions;
  const seen = [shown.id];
  const restored = await restoreVersion(node.store, id, { version, seen });
  assert(restored !== id);
  assertEquals(await titles(node, id), ['shown Shown']);
  assertEquals(await titles(node, restored), ['shown Refused']);
  const [now] = (await view(node, restored)).versions;
  assertEquals(await replacedBy(node, now.id), []);
  assertEquals(Object.keys(await shownTo(node, mara)).length, 2);
  await requireConsistent(node);
});

Deno.test('differences that are not shown count for refused edits too', async () => {
  const { node, shared } = await scene();
  await using _ = node;
  await refuse(node, shared, { uid: 'a' });
  const [{ item: { id } }] = await editsOf(node);
  assertEquals((await view(node, id)).otherDifferences, false);
  const item = event('a', 'Refused', 'CATEGORIES:Music\r\n');
  await refuse(node, shared, { uid: 'a', item });
  assertEquals((await view(node, id)).otherDifferences, true);
});

Deno.test('the clean-up deletes them after the days of the setting, for good', async () => {
  const { node, shared } = await scene();
  await using _ = node;
  await refuse(node, shared, { uid: 'a' });
  node.clock.tick(20 * DAY);
  await refuse(node, shared, { uid: 'a', item: event('a', 'Later') });
  const count = async () => {
    await clean(node.store);
    return (await node.read(listRefused)).length;
  };
  assertEquals(await count(), 2);
  await changeSettings(node.store, { conflictDays: 20 });
  assertEquals(await count(), 2);
  node.clock.tick(1);
  assertEquals(await count(), 1);
  const [{ deletedAt }] = await editsOf(node);
  node.clock.time = deletedAt;
  assertEquals(await count(), 1);
  node.clock.tick(1);
  assertEquals(await count(), 0);
  assertEquals(await editsOf(node), []);
});

Deno.test('a removed calendar takes its refused edits along', async () => {
  const { node, shared } = await scene();
  await using _ = node;
  await refuse(node, shared, { uid: 'a' });
  await removeCollection(node.store, shared);
  assertEquals(await editsOf(node), []);
  assertEquals(await node.read(listRefused), []);
});

Deno.test('a full disk does not stop the clean-up of refused edits', async () => {
  const { node, shared } = await scene();
  await using _ = node;
  await refuse(node, shared, { uid: 'a' });
  node.clock.tick(181 * DAY);
  await node.store.write((db) => {
    const size = db.prepare('PRAGMA page_count').get() as {
      page_count: number;
    };
    db.exec(`PRAGMA max_page_count = ${size.page_count}`);
    return Promise.resolve();
  });
  await clean(node.store);
  assertEquals(await node.read(listRefused), []);
});

Deno.test('from the app that got 412 to the restored event', async () => {
  const { node, mara, jun, shared, phone } = await scene();
  await using _ = node;
  await share(node.store, shared, jun, 'write');
  const his = await openNamed(node, phone, 'Family');
  const [{ etag }] = (await listOf(his)).items;
  const hers = await openNamed(
    node,
    await gadget(node, mara, 'mara'),
    'Family',
  );
  node.clock.tick();
  await hers.put('a.ics', event('a', 'By Mara'), {});
  // Jun's phone does not know that yet.
  node.clock.tick();
  const edit = event('a', 'By Jun');
  const answer = await his.put('a.ics', edit, { match: [etag] });
  assertEquals(answer.kind, 'precondition-failed');
  assertEquals((await his.keepRefused('a.ics', edit)).kind, 'kept');
  const [{ item: { id, title } }] = await editsOf(node);
  assertEquals(title, 'By Mara');
  const { versions } = await view(node, id);
  const kept = versions[1];
  assert(kept.state === 'refused');
  assertEquals([kept.person?.name, kept.device?.id], ['Jun Vale', phone.id]);
  await restoreVersion(node.store, id, {
    version: kept.id,
    seen: [versions[0].id],
  });
  assertEquals((await hers.get(['a.ics']))[0]?.body, edit.body);
  assertEquals(await editsOf(node), []);
  assertEquals((await titles(node, id)).slice(0, 2), [
    'shown By Jun',
    'replaced By Mara',
  ]);
});

Deno.test('a restored contact without a UID is not listed any more', async () => {
  const { node, mara } = await scene();
  await using _ = node;
  const book = await collectionNamed(node, "Mara's contacts");
  const card = (name: string, uid = ''): NewItem => ({
    contentType: 'text/vcard',
    body: `BEGIN:VCARD\r\nVERSION:3.0\r\n${uid}FN:${name}\r\nEND:VCARD\r\n`,
  });
  const own = await gadget(node, mara, 'mara');
  const contacts = await openNamed(node, own, "Mara's contacts");
  await contacts.put('a.vcf', card('Nina', 'UID:n\r\n'), {});
  const version = await refuse(node, book, {
    uid: null,
    name: 'a.vcf',
    item: card('Theo'),
  });
  const [{ item: { id }, time }] = await editsOf(node);
  assertEquals(time, null);
  const [shown] = (await view(node, id)).versions;
  const seen = [shown.id];
  const restored = await restoreVersion(node.store, id, { version, seen });
  assertEquals((await view(node, restored)).title, 'Theo');
  assertEquals((await view(node, id)).title, 'Nina');
  assertEquals(await editsOf(node), []);
});
