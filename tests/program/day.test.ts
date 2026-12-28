import { assertEquals, assertNotEquals } from '@std/assert';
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

Deno.test('KDE sees that Altay was restarted, and may change what it moved until then', async () => {
  await using folder = new HomeFolder();
  const work = newCollection('calendar', 'Work', ['VEVENT']);
  const garden = newCollection('calendar', 'Garden', ['VEVENT']);
  const [kde, other] = await folder.prepare((store) =>
    addPerson(store, 'anna', [work, garden], 2)
  );
  const [from, to] = [work, garden].map(({ path }) =>
    `/dav/calendars/anna/${path}/`
  );
  const agent = { 'user-agent': 'KDE DAV groupware client' };
  /** Saves the event, moves it, and gives its ETag from before the move. */
  const saveAndMove = async (home: Home, name: string) => {
    const uid = name.replace('.ics', '');
    const saved = await home.send('PUT', from + name, {
      person: kde,
      headers: { ...ICS, ...agent },
      body: event(uid, 'Here'),
    });
    assertEquals(saved.status, 201);
    const moved = await home.send('MOVE', from + name, {
      person: kde,
      headers: {
        ...agent,
        destination: `https://127.0.0.1:${home.ports.https}${to}${name}`,
      },
    });
    assertEquals(moved.status, 201);
    return saved.headers.get('etag')!;
  };
  const change = async (home: Home, name: string, etag: string) => {
    const { status } = await home.send('PUT', to + name, {
      person: kde,
      headers: { ...ICS, ...agent, 'if-match': etag },
      body: event(name.replace('.ics', ''), 'There'),
    });
    return status;
  };
  const remove = async (home: Home, name: string, etag: string) => {
    const headers = { ...agent, 'if-match': etag };
    const call = { person: kde, headers };
    return (await home.send('DELETE', to + name, call)).status;
  };
  /** KDE lists again when this is another one. */
  const tagOf = async (home: Home) => {
    const answer = await home.send('PROPFIND', to, {
      person: kde,
      headers: { ...agent, depth: '0', 'content-type': 'text/xml' },
      body: '<propfind xmlns="DAV:"><prop>' +
        '<getctag xmlns="http://calendarserver.org/ns/"/><sync-token/>' +
        '</prop></propfind>',
    });
    const text = await answer.text();
    assertEquals(answer.status, 207);
    assertEquals(text.includes('<d:sync-token>'), false);
    const tag = /<cs:getctag>([^<]+)</.exec(text)?.[1];
    if (tag === undefined) throw new Error('no getctag');
    return tag;
  };
  let tag = '';
  let late = '';
  await folder.run(async (home) => {
    const first = await saveAndMove(home, 'a.ics');
    assertEquals(await change(home, 'a.ics', first), 204);
    assertEquals(await change(home, 'a.ics', first), 412);
    const second = await saveAndMove(home, 'b.ics');
    assertEquals(await remove(home, 'b.ics', second), 204);
    const third = await saveAndMove(home, 'c.ics');
    const theirs = new Phone(other, to);
    await theirs.refresh(home);
    const saved = theirs.save(home, 'c.ics', event('c', 'Theirs'));
    assertEquals(await saved, 204);
    assertEquals(await change(home, 'c.ics', third), 412);
    assertEquals(await remove(home, 'c.ics', third), 412);
    late = await saveAndMove(home, 'd.ics');
    tag = await tagOf(home);
    assertEquals(await tagOf(home), tag);
  });
  await folder.run(async (home) => {
    assertEquals(await change(home, 'd.ics', late), 412);
    assertNotEquals(await tagOf(home), tag);
  });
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
