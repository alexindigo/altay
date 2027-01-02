// The invented Home has to behave like the real one where the pages depend on it.
import { assert, assertEquals, assertThrows } from '@std/assert';
import {
  createHome,
  PASSWORD,
  Refused,
  SETUP_CODE,
} from '../../web/dev/home.ts';
import { createDevServer } from '../../web/dev/server.ts';
import { makeHousehold, NOW } from '../../web/dev/household.ts';
import type {
  DevicePage,
  DeviceSetup,
  Overview,
  Profile,
  Recovery,
  Server,
} from '#altay/admin/types.ts';

const MINUTE = 60_000;
const url = (path: string) => new URL(path, 'http://home');

function start(scenario: string) {
  let now = NOW;
  const home = createHome(makeHousehold(scenario), () => now);
  return {
    ...home,
    wait: (time: number) => void (now += time),
    call: (route: string, body: unknown = null) => {
      const [method, path] = route.split(' ');
      return home.answer(method, url(path), body);
    },
  };
}

Deno.test('a pause ends by itself, and not before', () => {
  const { call, wait } = start('signed-out');
  const wrong = { username: 'mara', password: 'wrong' };
  const right = { username: 'mara', password: PASSWORD };
  for (let tries = 0; tries < 10; tries++) {
    assertThrows(() => call('POST /session', wrong), Refused);
  }
  assertThrows(() => call('POST /session', right), Refused, 'too many');
  wait(14 * MINUTE);
  assertThrows(() => call('POST /session', right), Refused, 'too many');
  wait(MINUTE);
  assertThrows(() => call('POST /session', wrong), Refused, 'wrong');
  assertEquals(
    (call('POST /session', right) as { state: string }).state,
    'signed-in',
  );
});

Deno.test('a password is kept exactly as it was typed', () => {
  const { call } = start('everyday');
  call('PUT /my/password', { current: PASSWORD, next: ' new ' });
  call('PATCH /people/jun', { password: ' his ' });
  call('DELETE /session');
  call('POST /session', { username: 'mara', password: ' new ' });
  call('POST /session', { username: 'jun', password: ' his ' });
});

Deno.test('a refused setup changes nothing', () => {
  const { call, home } = start('setup');
  const person = { name: 'Ada', username: 'ada', password: 'x' };
  const setup = (name: string) => ({
    code: SETUP_CODE,
    person,
    calendar: { name, color: '#226cd3' },
  });
  assertThrows(() => call('POST /setup', setup('  ')), Refused);
  assertEquals(home.people, []);
  call('POST /setup', setup('Family'));
  assertEquals(home.people.length, 1);
});

Deno.test('a profile can be fetched again for a few minutes', () => {
  const { call, profile, wait } = start('everyday');
  const added = () =>
    call('POST /devices', { person: 'jun', kind: 'mac' }) as DeviceSetup;
  const codeOf = ({ profile }: DeviceSetup) => profile!.path.slice(3);
  const first = codeOf(added());
  wait(10 * MINUTE);
  assertEquals(typeof profile(first), 'string');
  wait(4 * MINUTE);
  assertEquals(typeof profile(first), 'string');
  wait(MINUTE);
  assertEquals(profile(first), null);
  const second = added();
  assertEquals(typeof profile(codeOf(second)), 'string');
  call(`DELETE /devices/${second.device.id}/profile`);
  assertEquals(profile(codeOf(second)), null);
});

Deno.test('only GET gets a profile, and nothing else begins its last minutes', async () => {
  const answer = createDevServer();
  const ask = (path: string, init?: RequestInit) =>
    answer(new Request(`http://altay.home${path}`, init));
  const started = await ask('/dev/start?scenario=everyday');
  const cookie = started.headers.get('set-cookie')!.split(';')[0];
  const made = await ask('/api/v1/devices', {
    method: 'POST',
    headers: { cookie, origin: 'http://altay.home' },
    body: JSON.stringify({ person: 'jun', kind: 'iphone' }),
  });
  const { profile } = await made.json() as DeviceSetup;
  for (const method of ['HEAD', 'POST', 'DELETE']) {
    assertEquals((await ask(profile!.path, { method })).status, 404, method);
  }
  assertEquals((await ask(profile!.path)).status, 200);
});

Deno.test('the dev pages allow only same-origin fonts and keep their protection', async () => {
  const answer = await createDevServer()(new Request('http://altay.home/dev/'));
  assertEquals(answer.status, 200);
  assertEquals(
    answer.headers.get('content-security-policy'),
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
      "font-src 'self'; connect-src 'self'; base-uri 'none'; " +
      "form-action 'none'; frame-ancestors 'none'",
  );
  assertEquals(answer.headers.get('x-content-type-options'), 'nosniff');
  assertEquals(answer.headers.get('referrer-policy'), 'no-referrer');
  assertEquals(answer.headers.get('cache-control'), 'no-store');
  await answer.body?.cancel();
});

Deno.test('without a certificate there is no new address, and the old one stays', () => {
  const { call, profile, home } = start('everyday');
  const { device, password, profile: first } = call('POST /devices', {
    person: 'jun',
    kind: 'iphone',
  }) as DeviceSetup;
  home.certificate = { state: 'waiting' };
  const { failure } = assertThrows(
    () => call(`POST /devices/${device.id}/profile`, { password }),
    Refused,
  );
  assertEquals(failure.error, 'no_certificate');
  assertEquals(typeof profile(first!.path.slice(3)), 'string');
});

Deno.test('only a device that never connected is set up again', () => {
  const { call, profile } = start('unconnected');
  const again = call('POST /devices/jun-new/setup') as DeviceSetup;
  assertEquals(again.device.name, "Jun's new iPhone");
  // The address from before leads to it, but nobody decides anything there.
  assertEquals(
    (call('GET /devices/jun-new') as DevicePage).id,
    again.device.id,
  );
  assertThrows(() => call('POST /devices/jun-new/setup'), Refused, 'meanwhile');
  const { path } = call(`POST /devices/${again.device.id}/profile`, {
    password: again.password,
  }) as Profile;
  assertEquals(profile(again.profile!.path.slice(3)), null);
  assertEquals(typeof profile(path.slice(3).toUpperCase()), 'string');
  assertThrows(() => call('POST /devices/jun-phone/setup'), Refused, 'already');
  // An app that has no profile gets none.
  const { device, password } = call('POST /devices', {
    person: 'jun',
    kind: 'davx5',
  }) as DeviceSetup;
  const failure = assertThrows(
    () => call(`POST /devices/${device.id}/profile`, { password }),
    Refused,
  );
  assertEquals(failure.failure.error, 'not_found');
  assertThrows(() => call('POST /my/devices/jun-new/setup'), Refused);
});

Deno.test('one refused edit can be deleted, and nothing else', () => {
  const { call, home } = start('attention');
  const before = home.items[0].versions.length;
  assertThrows(() => call('DELETE /items/concert/refused/concert-3'), Refused);
  call('DELETE /items/concert/refused/concert-late');
  assertEquals(home.items[0].versions.length, before - 1);
  assertThrows(
    () => call('DELETE /items/concert/refused/concert-late'),
    Refused,
  );
});

Deno.test('"Did you restore Home?" ends with either answer', () => {
  const kinds = ({ call }: ReturnType<typeof start>) =>
    (call('GET /overview') as Overview).attention.map(({ kind }) => kind);
  const yes = start('asked');
  assertEquals(kinds(yes), ['unexpected-restore']);
  assertEquals(
    (yes.call('POST /recovery/confirm') as Recovery).state,
    'review',
  );
  assertEquals(kinds(yes), ['recovery']);
  assertEquals(yes.call('POST /recovery/finish'), { state: 'none' });
  const no = start('asked');
  no.call('DELETE /server', { exposed: true });
  assertEquals(kinds(no), []);
  assertEquals(no.call('POST /recovery/confirm'), { state: 'none' });
});

Deno.test('the setup needs its code, and works once', () => {
  const { call, home } = start('setup');
  const setup = (code: string, username: string) => ({
    code,
    person: { name: 'Ada', username, password: 'x' },
    calendar: { name: 'Family', color: '#226cd3' },
  });
  assertThrows(
    () => call('POST /setup', setup('wrong', 'ada')),
    Refused,
    'code',
  );
  assertEquals(home.people, []);
  call('POST /setup', setup(SETUP_CODE, 'ada'));
  call('DELETE /session');
  const again = () => call('POST /setup', setup(SETUP_CODE, 'eve'));
  assertThrows(again, Refused, 'already');
  assertThrows(
    () => call('POST /setup/code', { code: SETUP_CODE }),
    Refused,
    'already',
  );
  assertEquals(home.people.length, 1);
});

Deno.test('any word can be a wrong pairing code', () => {
  const { call } = start('local');
  for (const code of ['constructor', 'toString', '__proto__']) {
    const body = { code, address: '203.0.113.7' };
    assertThrows(() => call('POST /server', body), Refused, 'whole');
  }
});

Deno.test('the review shows access that was taken away since', () => {
  const { call } = start('restored');
  call('DELETE /collections/weekends/shares/jun');
  const { differences } = call('GET /recovery') as {
    differences: { person: { id: string }; now: string | null }[];
  };
  assertEquals(
    differences.find(({ person }) => person.id === 'jun')?.now,
    null,
  );
});

Deno.test('a check that worked says when the next one is, also the first after pairing', () => {
  for (const scenario of ['everyday', 'first-check']) {
    const { call } = start(scenario);
    const { link } = call('POST /server/check') as Server;
    if (link.state === 'none') throw new Error('no link');
    assertEquals(
      [link.checking, link.lastSync, link.nextCheck],
      [false, NOW, NOW + 5 * MINUTE],
    );
  }
});

Deno.test('a calendar without a name is in the overview until it has one', () => {
  const { call } = start('nameless');
  const all = () => (call('GET /overview') as Overview).attention;
  const [one] = all();
  assert(one.kind === 'nameless');
  call(`PATCH /collections/${one.collection.id}`, { name: 'Family' });
  assertEquals(all(), []);
});

Deno.test('only a name or a color repairs it', () => {
  const { call } = start('nameless');
  const all = () => (call('GET /overview') as Overview).attention;
  call('PATCH /collections/weekends', {});
  assertEquals(all().length, 1);
  call('PATCH /collections/weekends', { color: '#7a4b9a' });
  assertEquals(all(), []);
});

Deno.test('a calendar without a name can be deleted', () => {
  const { call } = start('nameless');
  call('DELETE /collections/weekends');
  assertEquals((call('GET /overview') as Overview).attention, []);
});
