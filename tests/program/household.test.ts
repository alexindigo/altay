// Home and Facade as two whole programs: everything that a person does and sees, over real connections.
import { assert, assertEquals, assertRejects } from '@std/assert';
import { backUp, restore } from '#altay/program/backup.ts';
import { forgetHome } from '#altay/program/unpair.ts';
import {
  addDevice,
  browserAt,
  calendarOf,
  Household,
  pair,
  PASSWORD,
  setUp,
  until,
} from './household.ts';
import { Phone } from './phones.ts';
import { event } from './setup.ts';

const kinds = (lines: string[]) => lines.map((line) => line.split(' ')[1]);

Deno.test('from two empty folders to phones at home and away', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  let one: Phone, two: Phone;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    const before = await browser.call('GET /server');
    assertEquals([before.link.state, before.certificate.state], [
      'none',
      'none',
    ]);
    const { certificate } = await pair(browser, house.pairingCode());
    assert('source' in certificate && certificate.source === 'server');

    const [first, second] = [
      await addDevice(browser),
      await addDevice(browser),
    ];
    const near = house.near(home);
    const path = await calendarOf(near, first);
    [one, two] = [new Phone(first, path), new Phone(second, path)];
    assertEquals(await one.save(near, 'a.ics', event('a', 'Breakfast')), 201);
    await until(async () => {
      await two.refresh(house.away).catch(() => {});
      return two.titles()['a.ics'] === 'Breakfast';
    }, 'the event of Home at the Facade');

    // A phone comes home and brings what it saw outside.
    assertEquals(
      await two.save(house.away, 'b.ics', event('b', 'Dentist')),
      201,
    );
    await two.refresh(house.away);
    await two.refresh(near);
    assertEquals(two.titles(), { 'a.ics': 'Breakfast', 'b.ics': 'Dentist' });

    // A device that is removed at home cannot come in anywhere.
    const lost = await addDevice(browser);
    const login = async () =>
      (await house.away.send('PROPFIND', '/dav/', { person: lost })).status;
    await until(async () => await login() !== 401, 'the new device');
    await browser.call('DELETE /devices/:device', { path: [lost.id] });
    await until(async () => await login() === 401, 'the removal');
  });

  // Home is away. The Facade goes on alone, also after a restart, with its certificate.
  await house.stopFacade();
  await house.startFacade();
  assertEquals(
    await one!.save(house.away, 'c.ics', event('c', 'Alone')),
    201,
  );
  await folder.run(async (home) => {
    const near = house.near(home);
    await until(async () => {
      await two.refresh(near).catch(() => {});
      return two.titles()['c.ics'] === 'Alone';
    }, 'the event of the Facade at Home');
  });
  assert(!kinds(house.facadeLog).includes('error'));
});

Deno.test('the end of a pairing, and a new one', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  const old = house.pairingCode();
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, old);
    const login = await addDevice(browser);
    const near = house.near(home);
    const phone = new Phone(login, await calendarOf(near, login));
    await phone.save(near, 'a.ics', event('a', 'Stays'));

    await browser.call('DELETE /server');
    const { link, certificate } = await browser.call('GET /server');
    // The certificate works until it ends, so the phones at home do not notice.
    assertEquals([link.state, certificate.state], ['none', 'ready']);
    await phone.refresh(near);
    assertEquals(phone.titles(), { 'a.ics': 'Stays' });

    // The Facade still belongs to the Home that left, until somebody with access to it says otherwise.
    await browser.refused('POST /server', 'server_taken', {
      body: { code: old },
    });
    await house.stopFacade();
    forgetHome(house.facadeData);
    await house.startFacade();
    await pair(browser, house.pairingCode());
    await until(async () => {
      phone.items.clear();
      await phone.refresh(house.away).catch(() => {});
      return phone.titles()['a.ics'] === 'Stays';
    }, 'everything at the new Facade');
  });
});

Deno.test('a restored Home gets back what only the Facade still has', async () => {
  await using house = new Household();
  const { home: folder } = house;
  const file = `${folder.dir}/backup.sqlite`;
  await house.startFacade();
  let phone: Phone;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    const login = await addDevice(browser);
    const near = house.near(home);
    phone = new Phone(login, await calendarOf(near, login));
    await phone.save(near, 'a.ics', event('a', 'Before'));
    await backUp(folder.data, file);
    await phone.save(near, 'b.ics', event('b', 'After the backup'));
    await until(async () => {
      const { link } = await browser.call('GET /server');
      return link.state === 'up' && link.inSync;
    }, 'both nodes with everything');
  });
  restore(folder.data, file);
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    const recovery = await until(async () => {
      const state = await browser.call('GET /recovery');
      return state.state === 'review' && !state.waiting && state;
    }, 'the review after the restore');
    assertEquals([recovery.paired, recovery.lostDevices], [true, 0]);
    phone.items.clear();
    await phone.refresh(house.near(home));
    assertEquals(phone.titles(), {
      'a.ics': 'Before',
      'b.ics': 'After the backup',
    });
    await browser.call('POST /recovery/finish');
    assertEquals(await browser.call('GET /recovery'), { state: 'none' });
  });
});

Deno.test('a Facade without a Home tells strangers nothing', async () => {
  await using house = new Household();
  await house.startFacade();
  // No certificate yet, so no connection for apps.
  await assertRejects(() => house.away.send('GET', '/'));
  const at = `http://127.0.0.1:${house.facadePorts.http}`;
  for (const path of ['/', '/dav/', '/api/v1/session']) {
    const answer = await fetch(at + path);
    await answer.body?.cancel();
    assertEquals(answer.status, 404);
  }
  // This machine may ask whether it works.
  assertEquals((await (await fetch(`${at}/health`)).text()).trim(), 'ok');
});
