import { assertEquals } from '@std/assert';
import { listRefused } from '#altay/store/refused.ts';
import { addPerson, newCollection } from './people.ts';
import { Phone, twoPhones } from './phones.ts';
import { event, type Home, HomeFolder, ICS } from './setup.ts';

Deno.test('a day in the life of two phones', async () => {
  await using folder = new HomeFolder();
  const [one, two] = await twoPhones(folder);
  await folder.run(async (home) => {
    const both = async () => {
      await one.refresh(home);
      await two.refresh(home);
      assertEquals(one.titles(), two.titles());
      return one.titles();
    };
    assertEquals(await both(), {});
    assertEquals(await one.save(home, 'a.ics', event('a', 'Breakfast')), 201);
    assertEquals(await two.save(home, 'b.ics', event('b', 'Dentist')), 201);
    assertEquals(await both(), { 'a.ics': 'Breakfast', 'b.ics': 'Dentist' });

    // Both change the same event. The second one learns that its copy is old.
    assertEquals(await one.save(home, 'b.ics', event('b', 'At nine')), 204);
    assertEquals(await two.save(home, 'b.ics', event('b', 'At ten')), 412);
    await two.refresh(home);
    assertEquals(await two.save(home, 'b.ics', event('b', 'At ten')), 204);
    assertEquals(await both(), { 'a.ics': 'Breakfast', 'b.ics': 'At ten' });

    // A deletion does not take a newer edit with it.
    assertEquals(await one.save(home, 'a.ics', event('a', 'Brunch')), 204);
    assertEquals(await two.remove(home, 'a.ics'), 412);
    assertEquals(await one.remove(home, 'a.ics'), 204);
    assertEquals(await both(), { 'b.ics': 'At ten' });
    assertEquals([one.lists, two.lists], [1, 1]);
  });
});

Deno.test('after a restart phones list everything once and lose nothing', async () => {
  await using folder = new HomeFolder();
  const [one, two] = await twoPhones(folder);
  await folder.run(async (home) => {
    await one.save(home, 'a.ics', event('a', 'Breakfast'));
    await one.save(home, 'b.ics', event('b', 'Dentist'));
    await one.refresh(home);
    await two.refresh(home);
    await one.remove(home, 'a.ics');
  });
  await folder.run(async (home) => {
    for (const phone of [one, two, one, two]) await phone.refresh(home);
    assertEquals(two.titles(), { 'b.ics': 'Dentist' });
    assertEquals(one.titles(), two.titles());
    assertEquals([one.lists, two.lists], [2, 2]);
    assertEquals(await two.save(home, 'b.ics', event('b', 'Later')), 204);
  });
});

Deno.test('an event that an iPhone moves keeps the change of another device', async () => {
  // Altay remembers what was read and written only until it stops. A write that would undo an older change is then
  // accepted, as by any server.
  for (
    const [restart, status, title] of [
      ['never', 412, 'New place'],
      ['before the change', 412, 'New place'],
      ['before the change, and the phone refreshes', 412, 'New place'],
      ['after the change', 204, 'Old place'],
    ] as const
  ) {
    await using folder = new HomeFolder();
    const work = newCollection('calendar', 'Work', ['VEVENT']);
    const garden = newCollection('calendar', 'Garden', ['VEVENT']);
    const [phone, mac] = await folder.prepare((store) =>
      addPerson(store, 'anna', [work, garden], 2)
    );
    const [from, to] = [work, garden].map(({ path }) =>
      `/dav/calendars/anna/${path}/`
    );
    const [mine, theirs] = [new Phone(phone, from), new Phone(mac, from)];
    const create = async (home: Home) => {
      await mine.save(home, 'a.ics', event('a', 'Old place'));
      await mine.refresh(home);
      await theirs.refresh(home);
    };
    const change = async (home: Home) => {
      const saved = theirs.save(home, 'a.ics', event('a', 'New place'));
      assertEquals(await saved, 204);
    };
    const move = async (home: Home) => {
      const moved = await home.send('MOVE', `${from}a.ics`, {
        person: phone,
        headers: {
          destination: `https://127.0.0.1:${home.ports.https}${to}a.ics`,
        },
      });
      assertEquals(moved.status, 201);
      const asked = await home.send('HEAD', `${to}a.ics`, { person: phone });
      const written = await home.send('PUT', `${to}a.ics`, {
        person: phone,
        headers: { ...ICS, 'if-match': asked.headers.get('etag')! },
        body: event('a', 'Old place'),
      });
      assertEquals(written.status, status);
      const shown = new Phone(mac, to);
      await shown.refresh(home);
      assertEquals(shown.titles(), { 'a.ics': title });
    };
    const refresh = (home: Home) => mine.refresh(home);
    const runs = {
      'never': [[create, change, move]],
      'before the change': [[create], [change, move]],
      'before the change, and the phone refreshes': [
        [create],
        [refresh, change, move],
      ],
      'after the change': [[create, change], [move]],
    }[restart];
    for (const steps of runs) {
      await folder.run(async (home) => {
        for (const step of steps) await step(home);
      });
    }
  }
});

Deno.test('an edit that a phone loses is kept by Home, once', async () => {
  await using folder = new HomeFolder();
  const [one, two] = await twoPhones(folder);
  await folder.run(async (home) => {
    await one.save(home, 'a.ics', event('a', 'Dentist'));
    await two.refresh(home);
    await one.save(home, 'a.ics', event('a', 'At nine'));
    const lost = event('a', 'At ten');
    // The answer is the same however often the phone tries.
    assertEquals(await two.save(home, 'a.ics', lost), 412);
    assertEquals(await two.save(home, 'a.ics', lost), 412);
    await two.refresh(home);
    assertEquals(two.titles(), { 'a.ics': 'At nine' });
  });
  const kept = await folder.prepare((store) =>
    store.read((db) => Promise.resolve(listRefused(db)))
  );
  assertEquals(kept.length, 1);
});
