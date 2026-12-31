// Somebody controls the Facade. It is correctly paired, and says what it likes. It can read what apps could read there,
// but nothing it says makes Home delete anything for good or take access away. See the Home-Facade API, amendment 25.
import { assert, assertEquals } from '@std/assert';
import type { Id } from '#altay/contract/ids.ts';
import type { Revision } from '#altay/contract/revision.ts';
import type { AllPage, HelloResponse } from '#altay/net/link-calls.ts';
import { newId } from '#altay/crypto/ids.ts';
import { rows } from '#altay/store/database.ts';
import { readExchange } from '#altay/store/link/exchange.ts';
import { addAhead, type Attack, World } from './world.ts';

const P = 'p0';

async function withWorld(work: (w: World) => Promise<void>): Promise<void> {
  const w = await World.create({ seed: 1, plain: true });
  try {
    await work(w);
    assertEquals(w.failures, []);
  } catch (error) {
    console.log(w.story());
    throw error;
  } finally {
    await w.close();
  }
}

/** Two events of a phone at Home, on both nodes. */
async function fill(w: World): Promise<Id> {
  const [phone] = w.phones;
  for (const name of ['x', 'y']) w.edit(phone, P, name);
  await w.sync(phone, P);
  await w.calm();
  const id = w.home.accessOf(phone.device).get(P)!;
  assertEquals(w.home.view(id).visible.size, 2);
  return id;
}

/** "Home, you were rolled back": it names a position that Home never had. */
const claimRollback = (answer: HelloResponse): HelloResponse => ({
  ...answer,
  processed: `${newId()}.5`,
});

/** Everything that Home could be told to take away: all devices, one calendar, and the versions in the other. */
function removeAll(w: World, id: Id) {
  const { devices, paths } = w.home.picture;
  const shown = [...w.home.view(id).visible.values()];
  return ({ removed }: AllPage) => {
    removed.devices.push(...devices.keys());
    removed.collections.push(paths.get('p1')!);
    for (const { rev, replaces } of shown) {
      removed.cleared.push({ collection: id, rev, replaces });
    }
  };
}

/** What the attack is after. */
function belongings(w: World, id: Id) {
  const { devices, paths, removedDevices, removedCollections } = w.home.picture;
  return {
    devices: [...devices.keys()],
    collections: [...paths],
    events: [...w.home.view(id).visible.keys()].sort(),
    access: w.phones.map(({ device }) => [...w.home.accessOf(device).keys()]),
    removed: [...removedDevices, ...removedCollections],
  };
}

Deno.test('a false rollback with false removals and marks takes nothing away', async () => {
  await withWorld(async (w) => {
    const id = await fill(w);
    const before = belongings(w, id);
    w.attack = { hello: claimRollback, all: removeAll(w, id) };
    await again(w);
    assertEquals(belongings(w, id), before);
    assert(!w.home.home!.status.up);
  });
});

const asks = (w: World) => w.home.look(readExchange).asked;

/** The Facade ends the session, so that Home says `hello` again. */
async function again(w: World): Promise<void> {
  await w.setLink(false);
  w.network.endSession();
  await w.setLink(true);
  for (let i = 0; i < 40; i++) await w.deliver();
}

const PROBLEM = 'unexpected-rollback';

Deno.test('the question stays after a restart, and goes when the Facade is in order again', async () => {
  await withWorld(async (w) => {
    const id = await fill(w);
    const before = belongings(w, id);
    const exchanges = w.network.fullExchanges;
    w.attack = { hello: claimRollback, all: removeAll(w, id) };
    await again(w);
    assertEquals([asks(w), w.home.home!.status.problem], [true, PROBLEM]);
    await w.setLink(false);
    await w.crash('home');
    assert(asks(w));
    // Home serves apps all the time, and only waits with the exchange.
    const [phone] = w.phones;
    w.edit(phone, P, 'z');
    await w.sync(phone, P, { read: false });
    assert(w.home.view(id).visible.has('z'));
    assertEquals(w.network.fullExchanges, exchanges);

    w.attack = null;
    await again(w);
    await w.calm();
    assertEquals([asks(w), w.home.home!.status.problem], [false, null]);
    assertEquals(w.network.fullExchanges, exchanges);
    const events = [...before.events, 'z'];
    assertEquals(belongings(w, id), { ...before, events });
    assertEquals(
      belongings(w, id).events,
      [
        ...w.facade.view(id).visible.keys(),
      ].sort(),
    );
  });
});

Deno.test('after "No" everything is still there, and nothing is asked', async () => {
  await withWorld(async (w) => {
    const id = await fill(w);
    const before = belongings(w, id);
    w.attack = { hello: claimRollback, all: removeAll(w, id) };
    await again(w);
    await w.answer(false);
    assert(!w.paired && !asks(w));
    assertEquals(belongings(w, id), before);
    // A fresh Facade gets it all.
    w.attack = null;
    await w.replaceFacade();
    await w.setLink(true);
    await w.calm();
    assertEquals(belongings(w, id), before);
    assertEquals([...w.facade.view(id).visible.keys()].sort(), before.events);
  });
});

/** Home is put back to a time before a device was removed and an event came in. */
async function putBack(w: World, isMarked: boolean): Promise<Id> {
  const id = await fill(w);
  w.backup();
  const [phone, , other] = w.phones;
  await w.removeDevice(other);
  w.edit(phone, P, 'z');
  await w.sync(phone, P);
  await w.calm();
  await w.restore(0, isMarked);
  return id;
}

function requireAsBefore(w: World, id: Id): void {
  const { events, removed } = belongings(w, id);
  assertEquals(events, ['x', 'y', 'z']);
  assert(removed.includes(w.phones[2].device));
}

Deno.test('a database that was put back by hand asks, and "Yes" goes on as after any restore', async () => {
  await withWorld(async (w) => {
    const id = await putBack(w, false);
    await again(w);
    assert(asks(w) && !w.home.home!.status.up);
    assertEquals(belongings(w, id).events, ['x', 'y']);
    assert(w.home.picture.devices.has(w.phones[2].device));
    await w.answer(true);
    await w.calm();
    requireAsBefore(w, id);
    assert(!asks(w) && w.home.home!.status.up);

    // That was this restore, and no other one.
    const before = belongings(w, id);
    w.attack = { hello: claimRollback, all: removeAll(w, id) };
    await again(w);
    assert(asks(w));
    assertEquals(belongings(w, id), before);
  });
});

Deno.test('after `altay restore` nothing is asked', async () => {
  await withWorld(async (w) => {
    const id = await putBack(w, true);
    await w.calm();
    requireAsBefore(w, id);
    assertEquals(w.counts.get('question after files were put back'), undefined);
  });
});

Deno.test('a restore of which the Facade noticed nothing is no excuse later', async () => {
  await withWorld(async (w) => {
    const id = await fill(w);
    w.backup();
    await w.restore(0);
    assert(w.home.look(readExchange).expected);
    await w.calm();
    assert(!w.home.look(readExchange).expected);
    const before = belongings(w, id);
    w.attack = { hello: claimRollback, all: removeAll(w, id) };
    await again(w);
    assert(asks(w));
    assertEquals(belongings(w, id), before);
  });
});

Deno.test('nor is one from before the pairing', async () => {
  await withWorld(async (w) => {
    await fill(w);
    w.backup();
    await w.setLink(false);
    await w.restore(0);
    assert(w.home.look(readExchange).expected);
    await w.unpair();
    assert(!w.home.look(readExchange).expected);
  });
});

/** A new Facade needs everything, so it can ask for a full exchange at any time. */
const claimEmpty = (answer: HelloResponse): HelloResponse => ({
  ...answer,
  filled: false,
});

Deno.test('a full exchange without a restore takes nothing from the Facade but edits', async () => {
  await withWorld(async (w) => {
    const id = await fill(w);
    const before = belongings(w, id);
    const records = w.home.look((db) => rows(db, 'SELECT * FROM devices'));
    const stranger = newId();
    w.attack = {
      hello: claimEmpty,
      all: (page) => {
        removeAll(w, id)(page);
        // Newer than the records of Home, with another password and no calendars.
        const nonsense = { version: 1e9, verifier: 'AAAA', keyring: 'AAAA' };
        page.devices = page.devices.map((one) => ({ ...one, ...nonsense }));
        page.devices.push({ device: stranger, ...nonsense });
        // Nobody has this key. Home must not ask the admin to give the calendar up.
        const [one] = page.revisions;
        page.revisions.push({
          ...one,
          rev: `${w.facade.store.run}.${2 ** 30}`,
          key: newId(),
          replaces: [],
        });
      },
    };
    await again(w);
    assertEquals(belongings(w, id), before);
    assertEquals(
      w.home.look((db) => rows(db, 'SELECT * FROM devices')),
      records,
    );
    const { status } = w.home.home!;
    assertEquals([status.up, status.problem, asks(w)], [
      true,
      'false-marks',
      false,
    ]);
    assertEquals(
      w.home.look((db) => rows(db, 'SELECT * FROM lost_devices')),
      [],
    );
    assertEquals(w.home.picture.quarantined.size, 1);
  });
});

Deno.test('a restore that Home has dealt with cannot be used again', async () => {
  await withWorld(async (w) => {
    const id = await putBack(w, true);
    await w.calm();
    const { decided } = w.home.look(readExchange);
    assert(decided !== null);
    const before = belongings(w, id);
    w.attack = {
      hello: (answer) => ({ ...answer, processed: decided.processed }),
      all: removeAll(w, id),
    };
    const exchanges = w.network.fullExchanges;
    await again(w);
    assert(w.network.fullExchanges > exchanges);
    assertEquals(belongings(w, id), before);
    assertEquals(w.home.home!.status.problem, 'false-marks');
  });
});

Deno.test('the admin hears of each thing that Home never removed', async () => {
  await withWorld(async (w) => {
    await fill(w);
    const { devices, paths } = w.home.picture;
    const [device] = devices.keys();
    const lies: ((page: AllPage) => void)[] = [
      ({ removed }) => removed.devices.push(device),
      ({ removed }) => removed.collections.push(paths.get('p1')!),
      ({ devices }) => devices.push({ ...devices[0], device: newId() }),
    ];
    const problem = () => w.home.home!.status.problem;
    for (const all of lies) {
      w.attack = { hello: claimEmpty, all };
      await again(w);
      assertEquals(problem(), 'false-marks');
      w.attack = { hello: claimEmpty, all: () => {} };
      await again(w);
      assertEquals(problem(), null);
    }
  });
});

/** A phone at Home saves so often that it needs every position that was claimed. */
async function saveMuch(w: World, id: Id): Promise<void> {
  const [phone] = w.phones;
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  for (const name of names) {
    w.edit(phone, P, name);
    await w.sync(phone, P, { read: false });
  }
  const { visible } = w.home.view(id);
  assertEquals(names.filter((name) => !visible.has(name)), []);
}

for (const by of [1, 3]) {
  Deno.test(`a version at a position that Home will use is refused, ${by} ahead`, async () => {
    await withWorld(async (w) => {
      const id = await fill(w);
      const mine = { ...w.revisionAhead(by) };
      const attacks: [string, Attack][] = [
        ['changes', { changes: (page) => addAhead(page, mine) }],
        ['an entry without a version', {
          changes: (page) => {
            page.entries.push({ at: mine.rev, type: 'started' });
            page.through = page.head = mine.rev;
          },
        }],
        ['through', { changes: (page) => void (page.through = mine.rev) }],
        ['all', {
          hello: claimEmpty,
          all: ({ revisions }) => void revisions.push(mine),
        }],
        ['refused in all', {
          hello: claimEmpty,
          all: ({ refused }) =>
            void refused.push({
              type: 'refused',
              device: w.phones[0].device,
              revision: mine,
            }),
        }],
      ];
      const { processed } = w.home.cuts;
      for (const [name, attack] of attacks) {
        w.attack = attack;
        await again(w);
        const { inSync, problem } = w.home.home!.status;
        assertEquals([inSync, problem], [false, 'false-marks'], name);
        assertEquals(w.home.cuts.processed, processed, name);
        assertEquals(w.home.picture.quarantined.size, 0, name);
      }
      await w.setLink(false);
      await saveMuch(w, id);
      // Both have everything again, and the admin still hears of it.
      w.attack = null;
      await w.setLink(true);
      await w.calm();
      const { up, inSync, problem } = w.home.home!.status;
      assertEquals([up, inSync, problem], [true, true, 'false-marks']);
      assertEquals(w.facade.view(id).visible.size, 8);
    });
  });
}

/** After `altay restore`, up to the moment when the first page of everything is on its way to Home. */
async function untilFirstPage(w: World): Promise<void> {
  const isPage = () =>
    w.network.queue.some(({ to, name }) => to === 'home' && name === 'all');
  for (let i = 0; i < 40 && !isPage(); i++) await w.deliver();
  assert(isPage());
}

Deno.test('the simulated Facade does not ask for a calendar while Home has to believe it', async () => {
  await withWorld(async (w) => {
    await putBack(w, true);
    // One page with a version at the next position of Home. When it arrives, Home has used that position.
    await w.setLink(false);
    await w.step({ op: 'lie', a: 0, b: 0, c: 1, t: 0 });
    await w.setLink(true);
    await untilFirstPage(w);
    assertEquals(w.counts.get('false position sent'), 1);
    const [phone] = w.phones;
    w.edit(phone, P, 'v');
    await w.sync(phone, P, { read: false });
    await w.settle();
    assertEquals([...w.given], []);
  });
});

Deno.test('after a restore a version that nobody can open only leads to a question', async () => {
  await withWorld(async (w) => {
    const id = await putBack(w, true);
    const before = belongings(w, id);
    const forged: Revision = {
      ...w.revisionAhead(1),
      rev: `${w.facade.store.run}.${2 ** 30}`,
      key: newId(),
    };
    w.attack = { all: ({ revisions }) => void revisions.push(forged) };
    await again(w);
    const { problem, stopped, unrecoverable } = w.home.home!.status;
    assertEquals([problem, stopped], ['unrecoverable', true]);
    assertEquals(unrecoverable, [forged.collection]);
    assertEquals(belongings(w, id), before);
    // Without a "yes" of the admin the exchange goes on as soon as the Facade is honest and Home tries again.
    w.attack = null;
    await w.crash('home');
    await w.calm();
    requireAsBefore(w, id);
    assertEquals([...w.given], []);
  });
});

/** The mark of a conflict that Home never deleted. It names the properties of the calendar, or is one of them itself. */
const falseMarks = (w: World, id: Id) => {
  const { rev, mark } = w.home.view(id).props!;
  const stranger = `${newId()}.9` as const;
  return [
    { collection: id, rev: stranger, replaces: [mark] },
    { collection: id, rev, replaces: [mark] },
  ];
};

for (const isRestored of [false, true]) {
  const when = isRestored ? 'after' : 'without';
  Deno.test(`a false mark takes the properties of no calendar away, ${when} a restore`, async () => {
    await withWorld(async (w) => {
      const id = isRestored ? await putBack(w, true) : await fill(w);
      const { rev } = w.home.view(id).props!;
      const [phone] = w.phones;
      const marks = falseMarks(w, id);
      w.attack = {
        ...isRestored ? {} : { hello: claimEmpty },
        all: ({ removed }) => void removed.cleared.push(...marks),
      };
      await again(w);
      assert(w.home.home!.status.up);
      const isKnown = w.home.picture.cleared.get(id)?.has(rev) ?? false;
      assertEquals(isKnown, isRestored); // Home has to believe it then.
      const hears = async () => {
        assertEquals(w.home.view(id).props?.rev, rev);
        const { found, listed } = await w.told('home', phone, P);
        assertEquals([found, listed.includes(P)], ['there', true]);
      };
      await hears();
      w.attack = null;
      await w.jump(181);
      await w.calm();
      await w.cleanUp('home');
      await w.calm();
      await hears();
    });
  });
}

Deno.test('Home takes no mark from the log of the Facade', async () => {
  await withWorld(async (w) => {
    const id = await fill(w);
    const { rev } = w.home.view(id).props!;
    const at = `${w.facade.store.run}.${2 ** 30}` as const;
    const [mark] = falseMarks(w, id).slice(1);
    w.attack = {
      changes: (page) => {
        page.entries.push({ at, type: 'cleared', ...mark });
        page.through = page.head = at;
      },
    };
    await again(w);
    assertEquals(w.home.view(id).props?.rev, rev);
    assertEquals(w.home.picture.cleared.size, 0);
  });
});
