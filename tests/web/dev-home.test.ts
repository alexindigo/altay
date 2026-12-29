// The invented Home has to behave like the real one where the pages depend on it.
import { assertEquals, assertThrows } from '@std/assert';
import {
  createHome,
  PASSWORD,
  Refused,
  SETUP_CODE,
} from '../../web/dev/home.ts';
import { makeHousehold, NOW } from '../../web/dev/household.ts';
import type { Overview, Recovery } from '#altay/admin/types.ts';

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
  const added = () => {
    const { profile } = call('POST /devices', {
      person: 'jun',
      kind: 'mac',
    }) as {
      profile: string;
    };
    return profile.split('/').pop()!;
  };
  const first = added();
  wait(10 * MINUTE);
  assertEquals(typeof profile(first), 'string');
  wait(4 * MINUTE);
  assertEquals(typeof profile(first), 'string');
  wait(MINUTE);
  assertEquals(profile(first), null);
  const second = added();
  assertEquals(typeof profile(second), 'string');
  call(`DELETE /profiles/${second}`);
  assertEquals(profile(second), null);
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
