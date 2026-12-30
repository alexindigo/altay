// The address of a profile works without signing in. So it has to be a secret, and everything else has to be silent.
import { assert, assertEquals, assertMatch } from '@std/assert';
import { cleanCode, newCode } from '#altay/admin/handover-code.ts';
import {
  createHandover,
  handoverPath,
  WRONG_CODES,
} from '#altay/admin/handover.ts';
import { Profiles } from '#altay/admin/profile.ts';
import { PAUSE_MS } from '#altay/admin/tries.ts';
import { household } from './web.ts';

const PHONE = '192.0.2.20';
const OTHER = '192.0.2.66';

function start() {
  let now = 1_000_000;
  const clock = () => now;
  const profiles = new Profiles(clock);
  const handover = createHandover({ profiles, clock });
  return {
    profiles,
    wait: (time: number) => void (now += time),
    ask: async (
      path: string,
      remoteAddress: string | undefined = PHONE,
      method = 'GET',
    ) => {
      const request = new Request(`http://altay.home${path}`, { method });
      const answer = await handover(request, { remoteAddress });
      const { status, headers } = answer;
      return { status, headers: [...headers], text: await answer.text() };
    },
  };
}

Deno.test('a code has 12 letters that are easy to type, and none comes twice', () => {
  const codes = Array.from({ length: 2000 }, newCode);
  for (const code of codes) {
    assertMatch(
      code,
      /^([bcdfghjkmnpqrstvwxyz]{4}-){2}[bcdfghjkmnpqrstvwxyz]{4}$/,
    );
    assertEquals(cleanCode(code), code);
  }
  assertEquals(new Set(codes).size, codes.length);
  // Each of the 20 letters at each of the 12 places. The chance that one is missing by accident is below 10^-40.
  for (let place = 0; place < 14; place++) {
    if (place % 5 === 4) continue;
    assertEquals(new Set(codes.map((code) => code[place])).size, 20);
  }
});

Deno.test('a code can be typed in capital letters, and without the hyphens', () => {
  for (
    const typed of [
      'BDKM-RTWX-HJQS',
      'bdkmrtwxhjqs',
      ' bdkm rtwx hjqs ',
      'Bdkm-rtwxhjqs',
    ]
  ) assertEquals(cleanCode(typed), 'bdkm-rtwx-hjqs');
  for (
    const typed of ['', 'bdkm-rtwx-hjq', 'bdkm-rtwx-hjqsb', 'adkm-rtwx-hjqs']
  ) assertEquals(cleanCode(typed), null);
});

Deno.test('a wrong address, an old one and a pause look the same', async () => {
  const { profiles, wait, ask } = start();
  const { code } = profiles.add('one', 'A');
  const path = handoverPath(code);
  assertEquals((await ask(path)).text, 'A');
  assertEquals((await ask(path.toUpperCase().replace('/P/', '/p/'))).text, 'A');
  const wrong = await ask('/p/bdkm-rtwx-hjqs');
  assertEquals(wrong.status, 404);
  wait(5 * 60_000);
  assertEquals(await ask(path), wrong);
  for (
    const odd of ['/p/', '/p/%', '/p/%00', '/p/x/../..', '/p/constructor']
  ) assertEquals(await ask(odd), wrong, odd);
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'PROPFIND']) {
    assertEquals(await ask(path, PHONE, method), wrong, method);
  }
  for (let i = 0; i < WRONG_CODES; i++) await ask('/p/x', OTHER);
  const fresh = handoverPath(profiles.add('one', 'B').code);
  assertEquals(await ask(fresh, OTHER), wrong);
  // It says what to do next, and nothing about this house.
  assert(wrong.text.includes('Set up again'));
});

Deno.test('guessing is paused for the address that guesses, and for nobody else', async () => {
  const { profiles, wait, ask } = start();
  const guess = () => ask(handoverPath(newCode()), OTHER);
  const path = () => handoverPath(profiles.add('one', 'A').code);
  // A right one in between begins anew.
  for (let i = 1; i < WRONG_CODES; i++) await guess();
  assertEquals((await ask(path(), OTHER)).status, 200);
  for (let i = 0; i < WRONG_CODES; i++) await guess();
  assertEquals((await ask(path(), OTHER)).status, 404);
  assertEquals((await ask(path())).status, 200);
  wait(PAUSE_MS);
  assertEquals((await ask(path(), OTHER)).status, 200);
});

Deno.test('the address opens the profile and nothing else', async () => {
  const { web, mara, jun } = await household();
  await using _ = web;
  const { profile } = await mara.browser.call('POST /devices', {
    body: { person: jun.id, kind: 'iphone' },
  });
  const { path } = profile!;
  const answer = await web.phone(path);
  assertEquals(answer.status, 200);
  for (
    const [name, value] of Object.entries({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    })
  ) {
    assertEquals(answer.headers.get(name), value);
    assertEquals((await web.phone('/p/x')).headers.get(name), value);
  }
  assertEquals(answer.headers.get('set-cookie'), null);
  assertEquals(answer.headers.get('access-control-allow-origin'), null);
  // The code is no cookie and no login.
  const code = path.slice(3);
  const stranger = web.browser();
  for (const cookie of [`altay=${code}`, `altay=${path}`]) {
    stranger.cookie = cookie;
    await stranger.refused('GET /overview', 'signed_out');
  }
  for (const below of ['/', '/api/v1/overview', '/../api/v1/people']) {
    assertEquals((await web.phone(`${path}${below}`)).status, 404, below);
  }
});
