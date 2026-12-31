// The profile and a second password, with whole programs: Home alone, and Home with a Facade.
import { assert, assertEquals } from '@std/assert';
import { lifetime } from '#altay/net/acme/chain.ts';
import { backUp, restore } from '#altay/program/backup.ts';
import { createAuthority } from '../net/acme/fake-ca.ts';
import {
  browserAt,
  calendarOf,
  Household,
  pair,
  PASSWORD,
  setUp,
  statusFor,
  until,
} from './household.ts';
import { HOME_AT } from './network.ts';
import { Phone } from './phones.ts';
import type { Login } from './people.ts';
import { authority, event, HomeFolder, pair as certificate } from './setup.ts';

Deno.test('a phone gets the profile with and without encryption, and the log knows nothing of it', async () => {
  await using folder = new HomeFolder();
  const secrets: string[] = [];
  const lines = await folder.run(async (home) => {
    const browser = await setUp(home);
    const { person } = await browser.signIn('anna', PASSWORD);
    const { device, password, profile } = await browser.call('POST /devices', {
      body: { person: person.id, kind: 'iphone' },
    });
    const { path } = profile!;
    secrets.push(path, path.slice(3), password, device.name);
    const plain = await fetch(`http://${HOME_AT}:${home.ports.http}${path}`);
    assertEquals(plain.status, 200);
    const text = await plain.text();
    const safe = await home.send('GET', path, { person: null });
    assertEquals([safe.status, await safe.text()], [200, text]);
    for (const method of ['HEAD', 'POST', 'OPTIONS', 'PROPFIND']) {
      const other = await home.send(method, path, { person: null });
      assertEquals(other.status, 404, method);
      await other.body?.cancel();
    }
    await browser.call('DELETE /devices/:device/profile', {
      path: [device.id],
    });
    const ended = await home.send('GET', path, { person: null });
    assertEquals(ended.status, 404);
    assert((await ended.text()).includes('This address does not work'));
  });
  assert(lines.some((line) => line.includes(' debug request ')));
  for (const secret of secrets) {
    assert(!lines.some((line) => line.includes(secret)), secret);
  }
});

Deno.test('the page hears whether iOS will know the authority', async () => {
  await using folder = new HomeFolder();
  const { directories } = folder.authority;
  const known = lifetime(certificate.cert).to;
  const other = await createAuthority();
  const cases = [
    { roots: [other.root, authority.root], expected: known },
    { roots: [other.root], expected: null },
  ];
  for (const { roots, expected } of cases) {
    folder.authority = { directories, roots };
    await folder.run(async (home) => {
      const browser = expected === null ? browserAt(home) : await setUp(home);
      const { person } = await browser.signIn('anna', PASSWORD);
      const { profile } = await browser.call('POST /devices', {
        body: { person: person.id, kind: 'iphone' },
      });
      assertEquals([profile!.signed, profile!.verifiedUntil], [true, expected]);
    });
  }
});

Deno.test('a profile that cannot be signed works all the same, and the log says why once', async () => {
  await using folder = new HomeFolder();
  // The files are for the name from before.
  folder.environment.ALTAY_NAME = 'new.example.org';
  const lines = await folder.run(async (home) => {
    const browser = await setUp(home);
    const { person } = await browser.signIn('anna', PASSWORD);
    for (const kind of ['iphone', 'mac'] as const) {
      const { profile } = await browser.call('POST /devices', {
        body: { person: person.id, kind },
      });
      assertEquals(profile!.signed, false);
      const answer = await home.send('GET', profile!.path, { person: null });
      assert((await answer.text()).startsWith('<?xml '));
    }
  });
  const said = lines.filter((line) => line.includes('profile-not-signed'));
  assertEquals(said.map((line) => line.split(' ').slice(1).join(' ')), [
    'warning profile-not-signed reason=other-name',
  ]);
});

Deno.test('setting a device up again ends its old password at Home and at the Facade, also after a restore', async () => {
  await using house = new Household();
  const { home: folder } = house;
  // Nothing tells Home that the device is used away.
  folder.environment.ALTAY_LINK_NOTIFY = 'poll';
  const file = `${folder.dir}/backup.sqlite`;
  await house.startFacade();
  let old: Login;
  let fresh: Login;
  let other: Login;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    const near = house.near(home);
    const { person: { id: person } } = await browser.signIn('anna', PASSWORD);
    const add = async (kind: 'iphone' | 'davx5') => {
      const { device, password } = await browser.call('POST /devices', {
        body: { person, kind },
      });
      return { username: 'anna', password, id: device.id };
    };
    const first = await add('iphone');
    old = first;
    other = await add('davx5');
    await until(async () => {
      const { link } = await browser.call('GET /server');
      return link.state === 'up' && link.inSync;
    }, 'the end of the visit that brings both devices to the Facade');
    // It is used away from home, and Home has not heard of that when somebody sets it up again.
    assertEquals(await statusFor(house.away, old), 207);
    const path = [first.id];
    const page = await browser.call('GET /devices/:device', { path });
    assertEquals([page.lastSeen, page.link], [null, 'up']);
    await backUp(folder.data, file);

    const again = await browser.call('POST /devices/:device/setup', { path });
    const { password } = again;
    // The Facade says nothing at the address of the profile: a phone in another network learns that nothing is there.
    const nobody = { person: null };
    const { path: address } = again.profile!;
    const away = await house.away.send('GET', address, nobody);
    assertEquals([away.status, await away.text()], [404, '']);
    const atHome = await near.send('GET', address, nobody);
    assertEquals(atHome.status, 200);
    await atHome.body?.cancel();
    fresh = { username: 'anna', password };
    assertEquals(await statusFor(near, old), 401);
    await until(
      async () => await statusFor(house.away, old) === 401,
      'the end of the old password at the Facade',
    );
    await until(
      async () => await statusFor(house.away, fresh) === 207,
      'the new password at the Facade',
    );
    assert(await statusFor(near, fresh) === 207);
  });

  // The backup knows only the old password. It must not come back, and nobody loses a calendar.
  restore(folder.data, file);
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    const recovery = await until(async () => {
      const state = await browser.call('GET /recovery');
      return state.state === 'review' && !state.waiting && state;
    }, 'the review after the restore');
    const near = house.near(home);
    assertEquals(recovery.lostDevices, 1);
    assertEquals(recovery.differences, []);
    assertEquals(await statusFor(near, old), 401);
    assertEquals(await statusFor(house.away, old), 401);
    const phone = new Phone(other, await calendarOf(near, other));
    assertEquals(await phone.save(near, 'a.ics', event('a', 'Lunch')), 201);
  });
});
