// The web API from the outside: what a person does, from the first setup to a removed phone.
import { assert, assertEquals, assertMatch } from '@std/assert';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import { AddressRefused } from '#altay/net/link-address.ts';
import { encodePairingCode } from '#altay/net/pairing-code.ts';
import { beginReview } from '#altay/store/admin/restores.ts';
import { readExchange } from '#altay/store/link/exchange.ts';
import { event } from '../store/setup.ts';
import { openNamed } from './family.ts';
import { newId } from '#altay/crypto/ids.ts';
import { changeHomeCertificate } from '#altay/store/link/keep.ts';
import { Passwords } from '#altay/admin/passwords.ts';
import { BusyError as QueueFull } from '#altay/login/turns.ts';
import { replacePassword } from '#altay/store/admin/people.ts';
import { openWriter, run, transaction } from '#altay/store/database.ts';
import { DAY, household, linkUp, PASSWORD, Web } from './web.ts';

const SETUP = {
  person: { name: ' Mara Vale ', username: 'mara', password: PASSWORD },
  calendar: { name: 'Family', color: '#108176' },
};

Deno.test('the first admin needs the code from the log, once', async () => {
  await using web = await Web.open();
  const browser = web.browser();
  const code = web.home.setupCode!;
  assertEquals(await browser.call('GET /session'), { state: 'setup' });
  await browser.refused('POST /session', 'setup_needed', {
    body: { username: 'mara', password: 'x' },
  });
  await browser.refused('POST /setup/code', 'bad_code', {
    body: { code: 'aaaa-aaaa-aaaa-aaaa' },
  });
  await browser.call('POST /setup/code', { body: { code } });
  await browser.refused('POST /setup', 'bad_code', {
    body: { ...SETUP, code: 'x' },
  });
  const wrong = [
    [{ ...SETUP.person, username: 'a b' }, SETUP.calendar, 'username'],
    [{ ...SETUP.person, password: '' }, SETUP.calendar, 'password'],
    [{ ...SETUP.person, name: ' ' }, SETUP.calendar, 'name'],
    [SETUP.person, { ...SETUP.calendar, color: 'red' }, 'color'],
  ] as const;
  for (const [person, calendar, field] of wrong) {
    const failure = await browser.refused('POST /setup', 'invalid', {
      body: { code, person, calendar },
    });
    assertEquals(failure.field, field);
  }
  assertEquals(await browser.call('GET /session'), { state: 'setup' });

  const body = { code: code.toUpperCase().replaceAll('-', ' '), ...SETUP };
  // Two at once: there is one admin afterwards.
  const both = await Promise.all([
    browser.raw('POST /setup', { body }),
    web.browser().raw('POST /setup', { body }),
  ]);
  assertEquals(both.map(({ status }) => status).sort(), [201, 409]);
  assertEquals(web.home.setupCode, null);
  const again = web.browser();
  await again.refused('POST /setup', 'setup_done', { body });
  await again.refused('POST /setup/code', 'setup_done', { body: { code } });
  await again.signIn('mara', PASSWORD);
  const people = await again.call('GET /people');
  assertEquals(people.map(({ name, role }) => [name, role]), [
    ['Mara Vale', 'admin'],
  ]);
  const names = (await again.call('GET /collections')).map(({ name }) => name);
  assertEquals(names, ['Family', "Mara's contacts"]);
});

Deno.test('guessing the setup code ends in a pause', async () => {
  await using web = await Web.open();
  const browser = web.browser();
  const guess = { body: { code: 'x' } };
  for (let i = 0; i < 9; i++) {
    await browser.refused('POST /setup/code', 'bad_code', guess);
  }
  const { retryAt } = await browser.refused(
    'POST /setup/code',
    'paused',
    guess,
  );
  await browser.refused('POST /setup', 'paused', {
    body: { ...SETUP, code: web.home.setupCode },
  });
  web.node.clock.time = retryAt!;
  await browser.call('POST /setup', {
    body: { ...SETUP, code: web.home.setupCode! },
  });
});

Deno.test('signing in, staying signed in, and signing out', async () => {
  const { web, mara } = await household();
  await using _ = web;
  const browser = web.browser('Safari/1 iPhone');
  const signedIn = await browser.signIn(' MARA ', PASSWORD);
  assertEquals(signedIn, {
    state: 'signed-in',
    person: { id: mara.id, name: 'Mara Vale', username: 'mara', role: 'admin' },
    version: '1.2.3',
    installation: 'docker',
  });
  assertEquals(await browser.call('GET /session'), signedIn);
  const { headers, status } = await browser.raw('GET /session');
  assertEquals(status, 200);
  assertMatch(
    headers.get('set-cookie')!,
    /^altay=[a-z2-7]{52}; Path=\/api\/v1\/; Max-Age=34560000; HttpOnly; SameSite=Strict$/,
  );
  const old = browser.cookie;
  await browser.call('DELETE /session');
  assertEquals(browser.cookie, null);
  browser.cookie = old;
  await browser.refused('GET /overview', 'signed_out');
  await browser.refused('DELETE /session', 'signed_out');
  await mara.browser.call('GET /overview');
});

Deno.test('a wrong sign-in never says what was wrong, and ends in a pause', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  await mara.browser.call('POST /people', {
    body: { name: 'Nina', username: 'nina', password: null },
  });
  const texts = new Set<string>();
  const browser = web.browser();
  for (const username of ['jun', 'nina', 'nobody', '', 'x'.repeat(900)]) {
    for (let i = 0; i < 9; i++) {
      const { text } = await browser.raw('POST /session', {
        body: { username, password: i === 0 ? '' : 'wrong' },
      });
      texts.add(text);
    }
    // The 10th wrong one says so at once.
    await browser.refused('POST /session', 'paused', {
      body: { username, password: 'wrong' },
    });
    // Also with the right password, and in another spelling.
    const failure = await browser.refused('POST /session', 'paused', {
      body: { username: username.toUpperCase(), password: PASSWORD },
    });
    assertEquals(failure.retryAt, web.node.clock.time + 15 * 60_000);
  }
  assertEquals(texts.size, 1);
  // Who is in already stays in, and the admin can help.
  await jun.browser.call('GET /my/devices');
  await mara.browser.call('PATCH /people/:person', {
    path: [jun.id],
    body: { password: 'new one' },
  });
  await browser.signIn('jun', 'new one');
});

Deno.test('a password that another process sets ends pauses, sessions and what began before', async () => {
  const { web, jun } = await household();
  await using _ = web;
  const { store } = web.node;
  const browser = web.browser();
  const wrong = { body: { username: 'jun', password: 'wrong' } };
  for (let i = 0; i < 9; i++) await browser.raw('POST /session', wrong);
  await browser.refused('POST /session', 'paused', wrong);
  const set = async (password: string) => {
    const hash = await new Passwords(1).hash(password);
    const db = openWriter(web.node.path);
    transaction(db, () => replacePassword(db, jun.id, hash));
    db.close();
  };
  await set('second');
  await jun.browser.refused('GET /my/devices', 'signed_out');
  await browser.refused('POST /session', 'bad_login', wrong);
  await browser.signIn('jun', 'second');

  // The same at the last moment, when everything has been checked.
  const { commit } = store;
  const hash = await new Passwords(1).hash('third');
  const interrupt = () => {
    store.commit = (change, options) => {
      store.commit = commit;
      const db = openWriter(web.node.path);
      transaction(db, () => replacePassword(db, jun.id, hash));
      db.close();
      return commit.call(store, change, options) as never;
    };
  };
  interrupt();
  await web.browser().refused('POST /session', 'bad_login', {
    body: { username: 'jun', password: 'second' },
  });
  await browser.signIn('jun', 'third');
  await set('fourth');
  await browser.signIn('jun', 'fourth');
  interrupt();
  await browser.refused('PUT /my/password', 'bad_password', {
    body: { current: 'fourth', next: 'fifth' },
  });
  await browser.refused('GET /my/devices', 'signed_out');
  await browser.signIn('jun', 'third');
});

Deno.test('many tries at the same moment are counted too', async () => {
  const { web } = await household();
  await using _ = web;
  const browser = web.browser();
  const all = await Promise.all(
    Array.from({ length: 18 }, () =>
      browser.raw('POST /session', {
        body: { username: 'jun', password: 'wrong' },
      })),
  );
  // Only those can say more that were answered before the 10th began.
  const wrong = all.filter(({ status }) => status === 401);
  assert(wrong.length < 10);
  assertEquals(
    all.filter(({ status }) => status === 429).length,
    18 - wrong.length,
  );
  await browser.refused('POST /session', 'paused', {
    body: { username: 'jun', password: PASSWORD },
  });
});

Deno.test('a try that was not checked is not counted', async () => {
  const { web } = await household({ rounds: 200_000 });
  await using _ = web;
  const client = { userAgent: null, secret: null };
  const wrong = (username: string) =>
    web.home.signIn({ username, password: 'wrong' }, client)
      .catch((error) => error.code);
  // More than can wait, so that nothing of Jun is checked.
  const others = Array.from({ length: 30 }, (_, i) => wrong(`name ${i}`));
  const own = Array.from({ length: 12 }, () => wrong('jun'));
  assertEquals(new Set(await Promise.all(own)), new Set(['paused']));
  await Promise.all(others);
  await web.browser().signIn('jun', PASSWORD);
});

Deno.test('a person changes their own password, and other browsers are out', async () => {
  const { web, jun } = await household();
  await using _ = web;
  const other = web.browser();
  await other.signIn('jun', PASSWORD);
  const list = await jun.browser.call('GET /my/sessions');
  assertEquals(list.map(({ name, current }) => [name, current]), [
    ['Safari on iPhone', true],
    ['Firefox on Linux', false],
  ]);
  const body = { current: 'wrong', next: 'next one' };
  const failure = await jun.browser.refused(
    'PUT /my/password',
    'bad_password',
    {
      body,
    },
  );
  assertEquals(failure.field, 'current');
  const empty = { current: PASSWORD, next: '' };
  const { field } = await jun.browser.refused('PUT /my/password', 'invalid', {
    body: empty,
  });
  assertEquals(field, 'next');
  await other.call('GET /my/devices');
  await jun.browser.call('PUT /my/password', {
    body: { current: PASSWORD, next: 'next one' },
  });
  await jun.browser.call('GET /my/devices');
  await other.refused('GET /my/devices', 'signed_out');
  await other.refused('POST /session', 'bad_login', {
    body: { username: 'jun', password: PASSWORD },
  });
  await other.signIn('jun', 'next one');
  for (let i = 0; i < 9; i++) {
    await jun.browser.refused('PUT /my/password', 'bad_password', { body });
  }
  await jun.browser.refused('PUT /my/password', 'paused', { body });
});

Deno.test('a person ends the session of a browser that they do not have any more', async () => {
  const { web, jun } = await household();
  await using _ = web;
  const lost = web.browser('Chrome/1 Android');
  await lost.signIn('jun', PASSWORD);
  web.node.clock.tick(120_000);
  const [current, other] = await jun.browser.call('GET /my/sessions');
  assertEquals([current.lastUsed, other.name], [
    web.node.clock.time,
    'Chrome on Android',
  ]);
  const left = await jun.browser.call('DELETE /my/sessions/:browser', {
    path: [other.id],
  });
  assertEquals(left.map(({ id }) => id), [current.id]);
  await lost.refused('GET /my/devices', 'signed_out');
  // Signing in again does not pile up sessions.
  await jun.browser.signIn('jun', PASSWORD);
  assertEquals((await jun.browser.call('GET /my/sessions')).length, 1);
});

Deno.test('the admin gives a new password to others, not to themselves', async () => {
  const { web, mara } = await household();
  await using _ = web;
  const { field } = await mara.browser.refused(
    'PATCH /people/:person',
    'invalid',
    { path: [mara.id], body: { password: 'x' } },
  );
  assertEquals(field, 'password');
  const view = await mara.browser.call('PATCH /people/:person', {
    path: [mara.id],
    body: { name: 'Mara V.' },
  });
  assertEquals([view.name, view.hasPassword], ['Mara V.', true]);
  const added = await mara.browser.raw('POST /people', {
    body: { name: 'Nina', username: 'nina', password: null },
  });
  assertEquals(added.status, 201);
  assertEquals(JSON.parse(added.text).hasPassword, false);
  const twice = await mara.browser.refused('POST /people', 'username_taken', {
    body: { name: 'N', username: 'NINA', password: null },
  });
  assertEquals(twice.field, 'username');
  await mara.browser.refused('DELETE /people/:person', 'last_admin', {
    path: [mara.id],
    body: { handOver: [] },
  });
});

Deno.test('an iPhone gets its profile, with a password that works', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const setup = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'iphone', name: ' ' },
  });
  assertEquals(setup.device, {
    id: setup.device.id,
    name: "Jun's iPhone",
    kind: 'iphone',
    lastSeen: null,
    person: { id: jun.id, name: 'Jun Vale', username: 'jun' },
  });
  assertMatch(setup.password, /^([a-z]{3,9}-){3}[a-z]{3,9}$/);
  assertEquals(setup.server, 'https://sync.vale.example/');
  const { path, until } = setup.profile!;
  assertEquals(until, web.node.clock.time + 15 * 60_000);
  // HEAD does not begin the last 5 minutes.
  assertEquals((await web.phone(path, { method: 'HEAD' })).status, 404);
  web.node.clock.tick(6 * 60_000);
  const profile = await web.phone(path);
  assertEquals(
    profile.headers.get('content-type'),
    'application/x-apple-aspen-config',
  );
  assertMatch(profile.headers.get('content-disposition')!, /^attachment; /);
  assertEquals(profile.headers.get('cache-control'), 'no-store');
  assertEquals(profile.headers.get('referrer-policy'), 'no-referrer');
  assertEquals(profile.headers.get('set-cookie'), null);
  const password = /<key>CalDAVPassword<\/key>\s*<string>([^<]+)/
    .exec(profile.text)![1];
  assertEquals(password, setup.password);
  assert(await web.node.vault.unlock('jun', password) !== null);
  // Safari may ask twice.
  assertEquals((await web.phone(path)).text, profile.text);
  web.node.clock.tick(5 * 60_000);
  assertEquals((await web.phone(path)).status, 404);

  // Nothing of it is on the disk.
  const files = [...Deno.readDirSync(web.node.dir)].map(({ name }) =>
    new TextDecoder('latin1').decode(
      Deno.readFileSync(`${web.node.dir}/${name}`),
    )
  ).join('');
  for (const secret of [password, setup.password, path.slice(3)]) {
    assert(!files.includes(secret));
  }
  assert(!files.includes(mara.browser.cookie!.split('=')[1]));
  assert(!files.includes(PASSWORD));
});

Deno.test('a profile is handed out signed, and the page knows whether it is', async () => {
  const cases = [
    { signed: true, verifiedUntil: 5 },
    { signed: true, verifiedUntil: null },
    { signed: false, verifiedUntil: null },
  ];
  for (const { signed, verifiedUntil } of cases) {
    const { web, mara, jun } = await household({
      sign: (profile) => {
        const file = new TextEncoder().encode(`signed ${profile}`);
        return signed ? { file, verifiedUntil } : null;
      },
    });
    await using _ = web;
    const { device, password, profile } = await mara.browser.call(
      'POST /devices',
      { body: { person: jun.id, kind: 'iphone' } },
    );
    const renewed = await mara.browser.call('POST /devices/:device/profile', {
      path: [device.id],
      body: { password },
    });
    for (const one of [profile!, renewed]) {
      assertEquals([one.signed, one.verifiedUntil], [signed, verifiedUntil]);
    }
    const { text } = await web.phone(renewed.path);
    assertEquals(text.startsWith('signed <?xml'), signed);
    assert(text.includes(password));
  }
});

Deno.test('Done, or removing the device, throws the profile away', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const add = async () => {
    const { device, profile } = await mara.browser.call('POST /devices', {
      body: { person: jun.id, kind: 'mac' },
    });
    return { id: device.id, path: profile!.path };
  };
  const requireGone = async ({ path }: { path: string }) =>
    assertEquals((await web.phone(path)).status, 404);
  const [first, second, third, fourth] = [
    await add(),
    await add(),
    await add(),
    await add(),
  ];
  await mara.browser.call('DELETE /devices/:device/profile', {
    path: [first.id],
  });
  await requireGone(first);
  await jun.browser.call('DELETE /my/devices/:device/profile', {
    path: [second.id],
  });
  await requireGone(second);
  await mara.browser.call('DELETE /devices/:device', { path: [third.id] });
  await requireGone(third);
  assertEquals((await web.phone(fourth.path)).status, 200);
  await mara.browser.call('DELETE /people/:person', {
    path: [jun.id],
    body: { handOver: [] },
  });
  await requireGone(fourth);
});

Deno.test('a new address for the profile needs the password, and ends the old one', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const setup = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'iphone' },
  });
  const { device, password } = setup;
  const other = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'davx5' },
  });
  const text = (await web.phone(setup.profile!.path)).text;
  const passwordIn = (profile: string) =>
    /<key>CalDAVPassword<\/key>\s*<string>([^<]+)/.exec(profile)![1];
  for (const wrong of ['', 'wrong', other.password]) {
    const { field } = await mara.browser.refused(
      'POST /devices/:device/profile',
      'invalid',
      { path: [device.id], body: { password: wrong } },
    );
    assertEquals(field, 'password');
  }
  assertEquals((await web.phone(setup.profile!.path)).status, 200);
  web.node.clock.tick(20 * 60_000);
  let old = setup.profile!.path;
  for (
    const [browser, route] of [
      [mara.browser, 'POST /devices/:device/profile'],
      [jun.browser, 'POST /my/devices/:device/profile'],
    ] as const
  ) {
    const { path, until } = await browser.call(route, {
      path: [device.id],
      body: { password },
    });
    assertEquals(until, web.node.clock.time + 15 * 60_000);
    assertEquals((await web.phone(old)).status, 404);
    const again = await web.phone(path);
    assertEquals(again.status, 200);
    assertEquals(passwordIn(again.text), passwordIn(text));
    old = path;
  }
  // An app that has no profile gets none.
  await mara.browser.refused('POST /devices/:device/profile', 'not_found', {
    path: [other.device.id],
    body: { password: other.password },
  });
});

Deno.test('a device that is removed while its password is checked gets no profile', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { store } = web.node;
  const open = store.logins.open.bind(store.logins);
  const { profiles } = web.home;
  const kept: string[] = [];
  const add = profiles.add.bind(profiles);
  // Before the password is compared, and right after it was found to be right.
  for (const moment of ['before', 'after'] as const) {
    store.logins.open = open;
    profiles.add = add;
    const { device, password } = await mara.browser.call('POST /devices', {
      body: { person: jun.id, kind: 'iphone', name: moment },
    });
    profiles.add = (id, text) => {
      kept.push(moment);
      return add(id, text);
    };
    const remove = () =>
      store.commitNow((db) => {
        run(db, 'DELETE FROM device_details WHERE device = ?', device.id);
        run(db, 'DELETE FROM devices WHERE device = ?', device.id);
      });
    store.logins.open = async (attempt) => {
      const opened = await open(attempt);
      if (moment === 'before') remove();
      return {
        ...opened,
        settle(isRight) {
          opened.settle(isRight);
          if (moment === 'after') remove();
        },
      };
    };
    await mara.browser.refused('POST /devices/:device/profile', 'not_found', {
      path: [device.id],
      body: { password },
    });
  }
  assertEquals(kept, []);
});

Deno.test('the page of a device knows how far its setup is, but not the address', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { clock } = web.node;
  const { device, password, profile } = await mara.browser.call(
    'POST /devices',
    { body: { person: jun.id, kind: 'iphone' } },
  );
  const path = [device.id];
  const read = async () => {
    const page = await mara.browser.call('GET /devices/:device', { path });
    const own = await jun.browser.call('GET /my/devices/:device', { path });
    assertEquals([own.profile, own.lastSeen], [page.profile, page.lastSeen]);
    assert(!JSON.stringify([page, own]).includes(profile!.path.slice(3)));
    return { ...page.profile, seen: page.lastSeen };
  };
  const { until } = profile!;
  assertEquals(await read(), { loaded: null, until, seen: null });
  clock.tick(60_000);
  await web.phone(profile!.path);
  const loaded = clock.time;
  const soon = loaded + 5 * 60_000;
  assertEquals(await read(), { loaded, until: soon, seen: null });
  clock.tick(60_000);
  assert(await web.node.vault.unlock('jun', password) !== null);
  assertEquals(await read(), { loaded, until: soon, seen: clock.time });
  const other = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'davx5' },
  });
  const page = await mara.browser.call('GET /devices/:device', {
    path: [other.device.id],
  });
  assertEquals(page.profile, null);
});

Deno.test('a page that still names a device from before it was set up again leads to the device', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { device: { id: first } } = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'iphone' },
  });
  const again = async (id: string) =>
    await mara.browser.call('POST /devices/:device/setup', { path: [id] });
  const second = await again(first);
  const third = await again(second.device.id);
  const { id } = third.device;
  for (const old of [first, second.device.id, id]) {
    const path = [old];
    const page = await mara.browser.call('GET /devices/:device', { path });
    assertEquals([page.id, page.name], [id, "Jun's iPhone"]);
    const own = await jun.browser.call('GET /my/devices/:device', { path });
    assertEquals(own.id, id);
  }
  // Whoever decides on an old page looks first: the new password may be on the phone already.
  for (const old of [first, second.device.id]) {
    const path = [old];
    await mara.browser.refused('POST /devices/:device/setup', 'changed', {
      path,
    });
    await jun.browser.refused('POST /my/devices/:device/setup', 'changed', {
      path,
    });
    // An old page ends only its own address, and gets no new one.
    await mara.browser.refused('DELETE /devices/:device/profile', 'not_found', {
      path,
    });
    await mara.browser.refused('POST /devices/:device/profile', 'not_found', {
      path,
      body: { password: third.password },
    });
  }
  assertEquals((await web.phone(third.profile!.path)).status, 200);
  const renamed = await mara.browser.call('PATCH /devices/:device', {
    path: [first],
    body: { name: 'Blue phone' },
  });
  assertEquals([renamed.id, renamed.name], [id, 'Blue phone']);
  // Nobody learns anything about the devices of others.
  const { device: { id: hers } } = await mara.browser.call('POST /devices', {
    body: { person: mara.id, kind: 'mac' },
  });
  await again(hers);
  await jun.browser.refused('GET /my/devices/:device', 'not_found', {
    path: [hers],
  });
  await jun.browser.refused('POST /my/devices/:device/setup', 'not_found', {
    path: [hers],
  });
  // Removing it also ends what its last address leads to.
  await mara.browser.call('DELETE /devices/:device', { path: [first] });
  assertEquals((await web.phone(third.profile!.path)).status, 404);
  for (const old of [first, second.device.id, id]) {
    await mara.browser.refused('GET /devices/:device', 'not_found', {
      path: [old],
    });
  }
});

Deno.test('a device that never connected gets a new password, and the old one ends', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { vault } = web.node;
  const first = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'iphone', name: 'Blue phone' },
  });
  const page = await mara.browser.call('GET /devices/:device', {
    path: [first.device.id],
  });
  assertEquals([page.lastSeen, page.link], [null, 'none']);
  const second = await mara.browser.call('POST /devices/:device/setup', {
    path: [first.device.id],
  });
  // To people it is the same one.
  const { id, ...rest } = second.device;
  assertEquals({ ...rest, id: first.device.id }, first.device);
  assertEquals((await mara.browser.call('GET /devices')).devices, [
    second.device,
  ]);
  assertEquals((await web.phone(first.profile!.path)).status, 404);
  assertEquals((await web.phone(second.profile!.path)).status, 200);
  assertEquals(await vault.unlock('jun', first.password), null);

  // The person can do it too.
  const third = await jun.browser.call('POST /my/devices/:device/setup', {
    path: [id],
  });
  assertEquals(third.device.name, 'Blue phone');
  assertEquals(await vault.unlock('jun', second.password), null);
  assert(await vault.unlock('jun', third.password) !== null);

  // Now Home has seen it, also when nothing has been written to the disk since.
  for (
    const [browser, route] of [
      [mara.browser, 'POST /devices/:device/setup'],
      [jun.browser, 'POST /my/devices/:device/setup'],
    ] as const
  ) {
    const { message } = await browser.refused(route, 'in_use', {
      path: [third.device.id],
    });
    // A member cannot remove a device.
    assert(message.includes('the admin'), message);
  }
  assert(await vault.unlock('jun', third.password) !== null);
});

Deno.test('a device that has connected is in use, also after a crash', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { node } = web;
  const { device, password } = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'iphone' },
  });
  assert(await node.vault.unlock('jun', password) !== null);
  // Everything that is only in memory is gone.
  node.store.lastUse.stored();
  await mara.browser.refused('POST /devices/:device/setup', 'in_use', {
    path: [device.id],
  });
  assert(await node.vault.unlock('jun', password) !== null);
});

Deno.test('until the public server knows, the old password of a device is named', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  await web.node.pair();
  web.server.status = linkUp(web.node.clock.time);
  const add = (name: string) =>
    mara.browser.call('POST /devices', {
      body: { person: jun.id, kind: 'iphone', name },
    });
  const again = (await add('Blue phone')).device;
  const gone = (await add('Red phone')).device;
  await mara.browser.call('POST /devices/:device/setup', { path: [again.id] });
  await mara.browser.call('DELETE /devices/:device', { path: [gone.id] });
  const { removals } = await mara.browser.call('GET /devices');
  const found = removals.map((
    { device, name, again },
  ) => [device, name, again]);
  assertEquals(
    found.sort(([, a], [, b]) => String(a) < String(b) ? -1 : 1),
    [[again.id, 'Blue phone', true], [gone.id, 'Red phone', false]],
  );
  const { attention } = await mara.browser.call('GET /overview');
  assertEquals(
    attention.flatMap((one) =>
      one.kind === 'removal' ? [one.removal.device] : []
    ).sort(),
    [again.id, gone.id].sort(),
  );
});

Deno.test('the slow work for a new password holds up no other change', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { store } = web.node;
  const open = store.logins.open.bind(store.logins);
  const order: string[] = [];
  store.logins.open = async (attempt) => {
    // Home's own work goes first (Home-Facade API, section 6).
    assertEquals(attempt.address, null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('waited'), 10_000);
    });
    const other = store.write(() => Promise.resolve('written'));
    order.push(await Promise.race([other, late]));
    clearTimeout(timer);
    return await open(attempt);
  };
  const { device } = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'iphone' },
  });
  await mara.browser.call('POST /devices/:device/setup', {
    path: [device.id],
  });
  assertEquals(order, ['written', 'written']);
});

Deno.test('when too many passwords wait, the pages say when to try again', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { device, password } = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'iphone' },
  });
  web.node.store.logins.open = () => Promise.reject(new QueueFull());
  const path = [device.id];
  for (
    const refused of [
      await mara.browser.refused('POST /devices', 'paused', {
        body: { person: jun.id, kind: 'mac' },
      }),
      await mara.browser.refused('POST /devices/:device/setup', 'paused', {
        path,
      }),
      await jun.browser.refused('POST /my/devices/:device/profile', 'paused', {
        path,
        body: { password },
      }),
    ]
  ) assert(refused.retryAt! > web.node.clock.time);
  // The old one has not ended.
  assertEquals((await mara.browser.call('GET /devices')).devices, [device]);
});

Deno.test('the page of a device says whether Home hears of a sign-in at the public server', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const status = web.server.status = linkUp(web.node.clock.time);
  const { device: { id } } = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'davx5' },
  });
  const path = [id];
  const views = [
    await mara.browser.call('GET /devices/:device', { path }),
    await mara.browser.call('PATCH /devices/:device', {
      path,
      body: { name: 'Red phone' },
    }),
    await jun.browser.call('GET /my/devices/:device', { path }),
  ];
  assertEquals(views.map(({ link }) => link), ['up', 'up', 'up']);
  web.server.status = { ...status, state: 'down' };
  const { link } = await mara.browser.call('GET /devices/:device', { path });
  assertEquals(link, 'down');
});

Deno.test('no device without a certificate that apps accept', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { now } = await mara.browser.call('GET /server');
  const body = { person: jun.id, kind: 'davx5' };
  const failed = {
    state: 'failed',
    source: 'server',
    reason: null,
  } as const;
  for (
    const [state, ready] of [
      [{ state: 'none' }, false],
      [{ state: 'waiting' }, false],
      [{ ...failed, validUntil: null }, false],
      [{ ...failed, validUntil: now }, false],
      [{ ...failed, validUntil: now + 1 }, true],
      [{ state: 'ready', validUntil: now - 1, source: 'files' }, false],
    ] as const
  ) {
    web.server.state = state;
    assertEquals((await mara.browser.call('GET /devices')).ready, ready);
    const { status } = await mara.browser.raw('POST /devices', { body });
    assertEquals(status, ready ? 201 : 409);
  }
  const unknown = { ...body, person: newId() };
  web.server.state = { state: 'ready', validUntil: now + DAY, source: 'files' };
  const { field } = await mara.browser.refused('POST /devices', 'invalid', {
    body: unknown,
  });
  assertEquals(field, 'person');
});

Deno.test('without a public name there is nothing to connect to', async () => {
  const { web, mara, jun } = await household({ name: null });
  await using _ = web;
  assertEquals((await mara.browser.call('GET /overview')).publicName, null);
  await mara.browser.refused('POST /devices', 'no_certificate', {
    body: { person: jun.id, kind: 'davx5' },
  });
});

Deno.test('calendars from start to end', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { browser } = mara;
  const made = await browser.call('POST /collections', {
    body: {
      name: ' Errands ',
      color: '#AC468B',
      owner: jun.id,
      contents: 'tasks',
    },
  });
  assertEquals([made.name, made.color, made.owner.name, made.shares], [
    'Errands',
    '#ac468b',
    'Jun Vale',
    [],
  ]);
  assertEquals(made.contents, ['tasks']);
  const listed = await browser.call('GET /collections');
  assertEquals(listed.find(({ id }) => id === made.id)?.contents, ['tasks']);
  // Only apps make a calendar for several kinds.
  for (const contents of [['events', 'tasks'], 'notes']) {
    const body = { name: 'x', color: '#ac468b', owner: jun.id, contents };
    await browser.refused('POST /collections', 'bad_request', { body });
  }
  const at = { path: [made.id] };
  await browser.call('PATCH /collections/:id', {
    ...at,
    body: { name: 'New' },
  });
  const share = { path: [made.id, mara.id] };
  const shared = await browser.call('PUT /collections/:id/shares/:person', {
    ...share,
    body: { access: 'read' },
  });
  assertEquals(shared.name, 'New');
  assertEquals(shared.shares.map(({ access }) => access), ['read']);
  await browser.refused('PUT /collections/:id/shares/:person', 'is_owner', {
    path: [made.id, jun.id],
    body: { access: 'read' },
  });
  await browser.call('POST /collections/:id/key', at);
  const rest = await browser.call('DELETE /collections/:id/shares/:person', {
    ...share,
  });
  assertEquals(rest.shares, []);
  await browser.call('DELETE /collections/:id', at);
  await browser.refused('GET /collections/:id', 'not_found', at);
  for (const body of [{ name: '' }, { color: 'x' }]) {
    const { field } = await browser.refused(
      'PATCH /collections/:id',
      'invalid',
      {
        path: [made.id],
        body,
      },
    );
    assertEquals(field, Object.keys(body)[0]);
  }
});

Deno.test('requests that are no requests', async () => {
  const { web, mara } = await household();
  await using _ = web;
  const headers = { origin: web.origin };
  for (const body of ['{', '[]', '"x"', 'null', '{"name":1}', undefined]) {
    const { status, text } = await mara.browser.send('POST', '/people', {
      body,
      headers,
    });
    assertEquals([status, JSON.parse(text).error], [400, 'bad_request']);
  }
  const huge = JSON.stringify({ name: 'x'.repeat(300_000) });
  const { status } = await mara.browser.send('POST', '/people', {
    body: huge,
    headers,
  });
  assertEquals(status, 400);
});

Deno.test('pairing: every way it can fail has its own answer', async () => {
  const { web, mara } = await household();
  await using _ = web;
  const { browser } = mara;
  const secret = 'a'.repeat(32);
  const pin = btoa('x'.repeat(32));
  const code = encodePairingCode({
    name: 'sync.example',
    port: 5232,
    pin,
    secret,
  });
  await browser.refused('DELETE /server', 'not_paired', {
    body: { exposed: false },
  });
  await browser.refused('PUT /server/address', 'not_paired', {
    body: { address: '203.0.113.7' },
  });
  await browser.refused('POST /server', 'bad_pairing_code', {
    body: { code: code.slice(0, -8), address: '203.0.113.7' },
  });
  const body = { code, address: '203.0.113.7' };
  const problems = [
    [new LinkError('bad_secret'), 'pairing_expired'],
    [new LinkError('paired'), 'server_taken'],
    [new LinkError('version_unsupported'), 'server_version'],
    [new LinkError('internal'), 'server_unreachable'],
    [new LinkFailure('unreachable'), 'server_unreachable'],
    [new LinkFailure('wrong_peer'), 'wrong_server'],
    [new LinkFailure('bad_answer'), 'server_version'],
  ] as const;
  for (const [problem, expected] of problems) {
    web.server.problem = problem;
    await browser.refused('POST /server', expected, { body });
  }
  const wrongAddresses = [
    [new AddressRefused('unusable'), 'bad_address'],
    [new AddressRefused('public-name'), 'public_name'],
    [new AddressRefused('itself'), 'own_address'],
  ] as const;
  for (const [problem, expected] of wrongAddresses) {
    web.server.problem = problem;
    const { address } = body;
    for (
      const failure of [
        await browser.refused('POST /server', expected, { body }),
        await browser.refused('PUT /server/address', expected, {
          body: { address },
        }),
      ]
    ) assertEquals(failure.field, 'address');
  }
  web.server.problem = null;
  const paired = await browser.call('POST /server', {
    body: { ...body, code: `${code}\n` },
  });
  assertEquals(paired.link.state, 'up');
  assertEquals(web.server.paired.map((one) => one.secret), [secret]);
  const moved = await browser.call('PUT /server/address', {
    body: { address: '2001:db8::7' },
  });
  assert(moved.link.state !== 'none' && moved.link.address === '2001:db8::7');
  assertEquals(web.server.addresses, ['203.0.113.7', '2001:db8::7']);
  await browser.refused('POST /server', 'already_paired', { body });
  await browser.refused('DELETE /server', 'bad_request');
  for (const exposed of [true, false]) {
    const { link } = await browser.call('DELETE /server', {
      body: { exposed },
    });
    assertEquals(link, { state: 'none' });
    if (exposed) await browser.call('POST /server', { body });
  }
  assertEquals(web.server.exposed, [true, false]);
});

Deno.test('the overview: what needs the admin, the most urgent first', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { browser } = mara;
  const { server, node, exchange } = web;
  const calm = await browser.call('GET /overview');
  assertEquals([calm.attention, calm.attentionTotal, calm.people], [[], 0, 2]);
  assertEquals([calm.link, calm.devices], [{ state: 'none' }, []]);
  await node.pair();
  const { device, password } = await browser.call('POST /devices', {
    body: { person: jun.id, kind: 'davx5' },
  });
  await browser.call('POST /devices', {
    body: { person: jun.id, kind: 'thunderbird' },
  });
  const phone = { id: device.id, username: 'jun', password };
  await (await openNamed(node, phone, "Jun's calendar"))
    .put('x', event('u', 'text'), {});
  await node.store.write(() => Promise.resolve());
  const seen = (await browser.call('GET /overview')).devices;
  assertEquals(seen.map(({ lastSeen }) => lastSeen), [node.clock.time, null]);
  await browser.call('DELETE /devices/:device', { path: [device.id] });

  const { time } = node.clock;
  server.status = {
    ...linkUp(time),
    problem: 'storage-full',
    clockDifference: -120_000,
  };
  server.state = {
    state: 'failed',
    source: 'server',
    reason: 'no answer',
    validUntil: time + 1,
  };
  exchange.result = { ...exchange.result, lostDevices: 1 };
  const busy = await browser.call('GET /overview');
  assertEquals(busy.attention.map(({ kind }) => kind), [
    'recovery',
    'link',
    'certificate',
    'removal',
    'clocks',
  ]);
  assertEquals(busy.attentionTotal, 5);
  assertEquals(busy.link.state === 'up' && busy.link.minutes.length, 30);
  assertEquals(busy.publicName, 'sync.vale.example');
});

Deno.test('the overview says that Home is full, until there is room', async () => {
  const disk = { isFull: false, hasRoom: true };
  const { web, mara } = await household({
    reserve: {
      refill: () => !disk.isFull,
      release: () => false,
      hasRoom: () => disk.hasRoom,
    },
  });
  await using _ = web;
  const { browser } = mara;
  const kinds = async () =>
    (await browser.call('GET /overview')).attention.map(({ kind }) => kind);
  const create = {
    body: {
      name: 'New',
      color: '#2f7d6b',
      owner: mara.id,
      contents: 'events',
    },
  };
  web.server.state = {
    state: 'failed',
    source: 'files',
    reason: null,
    validUntil: null,
  };
  assertEquals(await kinds(), ['certificate']);
  Object.assign(disk, { isFull: true, hasRoom: false });
  await browser.refused('POST /collections', 'storage_full', create);
  assertEquals(await kinds(), ['home-full', 'certificate']);
  // A little space is not enough yet.
  disk.isFull = false;
  assertEquals(await kinds(), ['home-full', 'certificate']);
  disk.hasRoom = true;
  assertEquals(await kinds(), ['certificate']);
});

Deno.test('the admin sees that a removed server still knows keys', async () => {
  const { web, mara, family } = await household();
  await using _ = web;
  const attention = async () =>
    (await mara.browser.call('GET /overview')).attention;
  const left = (exposed: string[]) =>
    web.node.store.commitNow((db) =>
      changeHomeCertificate(db, (state) => ({ ...state, exposed }))
    );
  assertEquals(await attention(), []);
  left([family, newId()]);
  assertEquals(await attention(), [{ kind: 'keys', collections: 2 }]);
  left([]);
  assertEquals(await attention(), []);
});

Deno.test('after a restore the admin sees every difference, and ends the review', async () => {
  const { web, mara, jun, family } = await household();
  await using _ = web;
  const { browser } = mara;
  const { node, exchange } = web;
  assertEquals(await browser.call('GET /recovery'), { state: 'none' });
  const { device } = await browser.call('POST /devices', {
    body: { person: jun.id, kind: 'mac' },
  });
  await beginReview(node.store, node.clock.time - 200 * DAY);
  for (const { browser } of [mara, jun]) {
    await browser.refused('GET /my/devices', 'signed_out');
  }
  await browser.signIn('mara', PASSWORD);
  const lost = newId();
  exchange.result = {
    waiting: true,
    unrecoverable: [lost],
    asked: false,
    lostDevices: 2,
    differences: [
      { device: device.id, collection: family, home: 'write', facade: 'read' },
      { device: newId(), collection: family, home: 'write', facade: 'read' },
    ],
  };
  const paused = await browser.call('GET /recovery');
  assertEquals(paused, {
    state: 'paused',
    backupAt: node.clock.time - 200 * DAY,
    old: true,
    paired: false,
    unrecoverable: [{ id: lost, name: null, contents: null }],
  });
  await browser.refused('POST /recovery/finish', 'not_ready');
  for (const collections of [[], [family], [lost, family]]) {
    await browser.refused('POST /recovery/accept-loss', 'changed', {
      body: { collections },
    });
  }
  const review = await browser.call('POST /recovery/accept-loss', {
    body: { collections: [lost] },
  });
  assert(review.state === 'review');
  assertEquals([review.waiting, review.lostDevices], [true, 2]);
  assertEquals(review.devices.map(({ name }) => name), ["Jun's Mac"]);
  assertEquals(
    review.differences.map(({ backup, away, now }) => [
      backup,
      away,
      now,
    ]),
    [['write', 'read', null]],
  );
  await browser.call('PUT /collections/:id/shares/:person', {
    path: [family, jun.id],
    body: { access: 'write' },
  });
  const granted = await browser.call('GET /recovery');
  assertEquals(
    granted.state === 'review' && granted.differences[0].now,
    'write',
  );
  await browser.refused('POST /recovery/finish', 'not_ready');
  exchange.result = { ...exchange.result, waiting: false };
  assertEquals(await browser.call('POST /recovery/finish'), { state: 'none' });
});

Deno.test('the admin says that Home was restored, but only when asked', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { node, exchange } = web;
  const { browser } = mara;
  const kinds = async () =>
    (await browser.call('GET /overview')).attention.map(({ kind }) => kind);
  const state = () => node.read((db) => readExchange(db));
  assertEquals(await browser.call('POST /recovery/confirm'), { state: 'none' });
  assertEquals((await state()).expected, false);

  await node.sql('INSERT INTO exchange (id, asked) VALUES (1, 1)');
  exchange.result = { ...exchange.result, asked: true, waiting: true };
  assertEquals(await kinds(), ['unexpected-restore']);
  await jun.browser.refused('POST /recovery/confirm', 'admin_only');
  exchange.retries = 0;
  const review = await browser.call('POST /recovery/confirm');
  assert(review.state === 'review');
  assertEquals([review.waiting, review.backupAt], [true, null]);
  const { expected, asked } = await state();
  assertEquals([expected, asked, exchange.retries], [true, false, 1]);
  // Nobody has to sign in again for that.
  exchange.result = { ...exchange.result, asked: false };
  assertEquals(await kinds(), ['recovery']);
});

Deno.test('conflicts and history over the web', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { browser } = mara;
  const { device, password } = await browser.call('POST /devices', {
    body: { person: jun.id, kind: 'davx5' },
  });
  const phone = { id: device.id, username: 'jun', password };
  const calendar = await openNamed(web.node, phone, "Jun's calendar");
  await calendar.put('x', event('u', 'one'), {});
  web.node.clock.tick();
  await calendar.put('x', event('u', 'two'), {});
  const { recent, conflicts, refused, unreadable } = await browser.call(
    'GET /conflicts',
  );
  assertEquals(refused, []);
  assertEquals([conflicts, unreadable, recent.items.length], [[], [], 1]);
  const [{ id }] = (await browser.call('GET /history', { query: '' })).items;
  await browser.refused('GET /history', 'bad_request', { query: '?cursor=x' });
  const view = await browser.call('GET /items/:item', { path: [id] });
  assertEquals(view.clockDifference, null);
  const [shown, old] = view.versions;
  const restored = await browser.call('POST /items/:item/restore', {
    path: [id],
    body: { version: old.id, seen: [shown.id] },
  });
  assertEquals(restored.versions.length, 3);
  const [item] = await calendar.get(['x']);
  assertEquals(item?.body, event('u', 'one').body);
  await browser.refused('GET /unreadable/:edit', 'not_found', { path: ['x'] });
});

Deno.test('the admin sets after how many days conflicts are deleted', async () => {
  const { web, mara } = await household();
  await using _ = web;
  const { browser } = mara;
  assertEquals(await browser.call('GET /settings'), { conflictDays: 180 });
  const body = { conflictDays: 30 };
  assertEquals(await browser.call('PUT /settings', { body }), body);
  assertEquals(web.cleanUps, 1);
  assertEquals(await browser.call('GET /settings'), body);
  const { field } = await browser.refused('PUT /settings', 'invalid', {
    body: { conflictDays: 0 },
  });
  assertEquals(field, 'conflictDays');
  await browser.refused('PUT /settings', 'bad_request', {
    body: { conflictDays: '30' },
  });
  assertEquals(web.cleanUps, 1);
});

Deno.test('an error inside tells nobody anything, also not the log', async () => {
  const { web, mara } = await household();
  await using _ = web;
  const lines: string[] = [];
  const { error } = console;
  console.error = (...all) => lines.push(all.join(' '));
  try {
    web.server.problem = new Error('secret at /home/mara');
    const code = encodePairingCode({
      name: 'sync.example',
      port: 5232,
      pin: btoa('x'.repeat(32)),
      secret: 'a'.repeat(32),
    });
    const failure = await mara.browser.refused('POST /server', 'internal', {
      body: { code, address: '203.0.113.7' },
    });
    assertEquals(failure.message, 'Something went wrong in Altay.');
  } finally {
    console.error = error;
  }
  assertEquals(lines, ['api: internal error (Error)']);
});

Deno.test('a refused edit in the overview, and deleting it at once', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { browser } = mara;
  const { device, password } = await browser.call('POST /devices', {
    body: { person: jun.id, kind: 'davx5' },
  });
  const phone = { id: device.id, username: 'jun', password };
  const open = () => openNamed(web.node, phone, "Jun's calendar");
  await (await open()).put('x', event('u', 'one'), {});
  await (await open()).keepRefused('x', event('u', 'two'));
  const { attention, attentionTotal } = await browser.call('GET /overview');
  assertEquals(attentionTotal, 1);
  const [one] = attention;
  assert(one.kind === 'refused');
  assertEquals([one.edit.device?.id, one.edit.person?.id], [device.id, jun.id]);
  const at = { path: [one.edit.item.id, one.edit.version] };
  const name = 'DELETE /items/:item/refused/:version';
  await browser.refused(name, 'not_found', { path: [one.edit.item.id, 'x'] });
  await browser.refused(name, 'not_found', { path: ['x', one.edit.version] });
  const { token } = await open();
  await browser.call(name, at);
  assertEquals((await browser.call('GET /overview')).attention, []);
  await browser.refused(name, 'not_found', at);
  // For apps nothing has happened.
  const after = await open();
  assertEquals(after.token, token);
  assertEquals((await after.get(['x']))[0]?.body, event('u', 'one').body);
});
