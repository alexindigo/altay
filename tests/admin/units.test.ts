// The small parts of the administration, each on its own.
import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertRejects,
  assertThrows,
} from '@std/assert';
import { parseXml } from '#altay/dav/xml.ts';
import {
  browserName,
  endedCookie,
  hashSecret,
  newSecret,
  secretIn,
  sessionCookie,
} from '#altay/admin/browser.ts';
import { nameToTry } from '#altay/admin/administration.ts';
import { firstDeletion } from '#altay/admin/deletion.ts';
import { LinkHistory, minutesOf } from '#altay/admin/link-minutes.ts';
import { BusyError, Passwords, ROUNDS } from '#altay/admin/passwords.ts';
import {
  AGAIN_MS,
  escapeXml,
  PROFILE_MS,
  Profiles,
  REMEMBER_MS,
  writeProfile,
} from '#altay/admin/profile.ts';
import { Refusal } from '#altay/admin/refusal.ts';
import { isSetupCode, newSetupCode } from '#altay/admin/setup-code.ts';
import { MAX_TRIES, PAUSE_MS, Tries } from '#altay/admin/tries.ts';
import { ERROR_STATUS, type ErrorCode } from '#altay/admin/types.ts';
import {
  cleanColor,
  cleanName,
  cleanPassword,
  cleanUsername,
  foldUsername,
  shownColor,
} from '#altay/admin/values.ts';

Deno.test('an item is listed with the first deletion among its versions', () => {
  const day = (deletedAt: number) => ({ deletedAt, waitsFor: null });
  const server = { deletedAt: null, waitsFor: 'server' } as const;
  const other = { deletedAt: null, waitsFor: 'other-version' } as const;
  assertEquals(firstDeletion([day(7), server, day(5), other]), day(5));
  assertEquals(firstDeletion([other, server]), server);
  assertEquals(firstDeletion([other]), other);
});

Deno.test('a password is stored as a slow hash with its rounds and salt', async () => {
  assertEquals(ROUNDS, 600_000);
  const passwords = new Passwords();
  const stored = await passwords.hash('caf\u00e9');
  assertMatch(stored, /^pbkdf2-sha256\$600000\$[\w+/]{22}==\$[\w+/]{43}=$/);
  assert(await passwords.verify('caf\u00e9', stored));
  assert(!await passwords.verify('cafe', stored));
  assertNotEquals(await passwords.hash('caf\u00e9'), stored);
  // From another implementation: hashlib.pbkdf2_hmac('sha256', b'password', b'salt', 4096) in Python.
  const known =
    'pbkdf2-sha256$4096$c2FsdA==$xeR41ZKIyEGqUw22hFxMjZYok6ABzk4RpJY4c6qYE0o=';
  assert(await passwords.verify('password', known));
});

Deno.test('the rounds can grow later, and broken text never fits', async () => {
  const old = await new Passwords(2).hash('x');
  const passwords = new Passwords(3);
  assert(await passwords.verify('x', old));
  const [, , salt, hash] = old.split('$');
  for (
    const broken of [
      null,
      '',
      'x',
      `md5$2$${salt}$${hash}`,
      `pbkdf2-sha256$0$${salt}$${hash}`,
      `pbkdf2-sha256$2$${salt}`,
      `pbkdf2-sha256$2$${salt}$`,
      `${old}$`,
    ]
  ) assert(!await passwords.verify('x', broken));
});

Deno.test('only so many passwords wait to be hashed', async () => {
  const passwords = new Passwords(1);
  const all = Array.from({ length: 21 }, () => passwords.hash('x'));
  await assertRejects(() => all[20], BusyError);
  await Promise.all(all.slice(0, 20));
  await passwords.hash('x');
});

Deno.test('after 10 tries there is a pause, which more tries do not make longer', () => {
  let now = 1000;
  const tries = new Tries(() => now);
  for (let i = 0; i < MAX_TRIES; i++) assertEquals(tries.begin('a'), null);
  assertEquals(tries.begin('a'), 1000 + PAUSE_MS);
  now += PAUSE_MS - 1;
  assertEquals(tries.begin('a'), 1000 + PAUSE_MS);
  assertEquals(tries.begin('b'), null);
  now += 1;
  for (let i = 0; i < MAX_TRIES; i++) assertEquals(tries.begin('a'), null);
  assert(tries.begin('a') !== null);
  tries.forget('a');
  assertEquals(tries.begin('a'), null);
});

Deno.test('other names never end a pause, and memory has a limit', () => {
  let now = 1000;
  const tries = new Tries(() => now, { names: 100 });
  for (let i = 0; i < MAX_TRIES; i++) tries.begin('a');
  assertEquals(tries.pausedUntil('a'), 1000 + PAUSE_MS);
  now += 5;
  for (let i = 0; i < 99; i++) assertEquals(tries.begin(`name ${i}`), null);
  // It is full. New names wait until the oldest one is forgotten, whoever they are.
  assertEquals(tries.begin('b'), 1000 + PAUSE_MS);
  assertEquals(tries.pausedUntil('a'), 1000 + PAUSE_MS);
  assertEquals(tries.begin('name 1'), null);
  now = 1000 + PAUSE_MS;
  assertEquals(tries.pausedUntil('a'), null);
  assertEquals(tries.begin('b'), null);
  assertEquals(tries.begin('a'), 1005 + PAUSE_MS);
});

Deno.test('a clock that is set back makes no pause longer', () => {
  let now = 20 * PAUSE_MS;
  const tries = new Tries(() => now);
  for (let i = 0; i < MAX_TRIES; i++) tries.begin('a');
  now -= 5 * 60_000;
  assertEquals(tries.begin('a'), now + PAUSE_MS);
  now -= 10 * PAUSE_MS;
  assertEquals(tries.pausedUntil('a'), now + PAUSE_MS);
  now += PAUSE_MS;
  assertEquals(tries.begin('a'), null);
});

Deno.test('the setup code is typed as people do', async () => {
  const code = newSetupCode();
  assertMatch(code, /^([a-z]{3,9}-){3}[a-z]{3,9}$/);
  assertNotEquals(newSetupCode(), code);
  assert(await isSetupCode(code, code));
  assert(
    await isSetupCode(` ${code.toUpperCase().replaceAll('-', ' ')}`, code),
  );
  for (const wrong of ['', 'x', code.slice(1), `${code}a`, '\ud800']) {
    assert(!await isSetupCode(wrong, code));
  }
});

Deno.test('browsers have names, and never the ones that they send', () => {
  const names = {
    'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0':
      'Firefox on Linux',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15':
      'Safari on Mac',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1':
      'Chrome on iPhone',
    'Mozilla/5.0 (Linux; Android 16; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36':
      'Chrome on Android',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0':
      'Edge on Windows',
    'curl/8': 'A browser',
    'Something (Linux)': 'A browser on Linux',
    '<b>Firefox/1</b>': 'Firefox',
  };
  for (const [text, name] of Object.entries(names)) {
    assertEquals(browserName(text), name);
  }
  assertEquals(browserName(null), 'A browser');
});

Deno.test('the cookie is only for the browser itself, and one for HTTPS needs HTTPS', async () => {
  const secret = newSecret();
  const plain = sessionCookie(secret, false);
  assertEquals(
    plain,
    `altay=${secret}; Path=/api/v1/; Max-Age=34560000; HttpOnly; SameSite=Strict`,
  );
  const encrypted = sessionCookie(secret, true);
  assertMatch(
    encrypted,
    /^__Secure-altay=.*; HttpOnly; SameSite=Strict; Secure$/,
  );
  assertMatch(endedCookie(true), /^__Secure-altay=; .*Max-Age=0; .*Secure$/);
  const header = `a=b; ${plain.split(';')[0]}; c`;
  assertEquals(secretIn(header, false), secret);
  assertEquals(secretIn(header, true), null);
  assertEquals(secretIn(encrypted.split(';')[0], true), secret);
  for (const wrong of [null, '', 'altay', 'altay=', 'altay=x']) {
    assertEquals(secretIn(wrong, false), null);
  }
  assert(!(await hashSecret(secret)).includes(secret));
});

Deno.test('names, usernames, colors and passwords', () => {
  const refused = (work: () => unknown, field: string) => {
    const error = assertThrows(work, Refusal);
    assertEquals([error.code, error.field], ['invalid', field]);
  };
  assertEquals(cleanName('  Jun  Vale '), 'Jun  Vale');
  assertEquals(cleanName('\u{1F382}'.repeat(200)).length, 400);
  for (const name of ['', ' ', 'a\nb', 'x'.repeat(201), '\ud800']) {
    refused(() => cleanName(name), 'name');
  }
  for (const name of ['jun', 'j\u00fcn', 'Jun-1', 'a.b', '100%', '..a']) {
    assertEquals(cleanUsername(name), name);
  }
  assertEquals(cleanUsername('u\u0308'), '\u00fc');
  const wrong = ['', 'a b', 'a@b', 'a:b', 'a/b', '.', '..', 'a%41', 'a\0'];
  for (const name of [...wrong, 'x'.repeat(201), '\ud800']) {
    refused(() => cleanUsername(name), 'username');
  }
  assertEquals(foldUsername('J\uff35N'), 'jun');
  assertEquals(nameToTry(' J\uff35N '), 'jun');
  assertEquals(nameToTry('\ufdfa'.repeat(200)).length, 3600);
  assertEquals(cleanColor('#AABBCC'), '#aabbcc');
  for (const color of ['', 'red', '#abc', '#aabbccdd', '#aabbcg']) {
    refused(() => cleanColor(color), 'color');
  }
  assertEquals(shownColor('#AABBCCFF'), '#aabbcc');
  assertEquals(shownColor('#aabbcc'), '#aabbcc');
  for (const color of [null, '', 'red', '#aabbccd', 'x#aabbcc']) {
    assertEquals(shownColor(color), null);
  }
  assertEquals(cleanPassword('u\u0308 ', 'next'), '\u00fc ');
  // The same password from two keyboards.
  const typed = ['\u00e9', 'e\u0301'].map((one) => one.repeat(600));
  assertEquals(
    cleanPassword(typed[1], 'next'),
    cleanPassword(typed[0], 'next'),
  );
  for (const password of ['', 'x'.repeat(1001), '\ud800']) {
    refused(() => cleanPassword(password, 'next'), 'next');
  }
});

const account = {
  device: 'abc',
  deviceName: 'Jun & <Co>',
  username: 'jun',
  password: 'secret',
  address: { name: 'sync.vale.example', port: 8443 },
};

Deno.test('a profile has both accounts, as Apple describes them', () => {
  const text = writeProfile(account);
  const root = parseXml(text.replace(/<!DOCTYPE[^>]*>\n/, ''));
  assertEquals(root.name, 'plist');
  const valueOf = (key: string) =>
    new RegExp(`<key>${key}</key>\\s*<(\\w+)(?:/>|>([^<]*)<)`).exec(text)
      ?.slice(1);
  for (const prefix of ['CalDAV', 'CardDAV']) {
    assertEquals(valueOf(`${prefix}HostName`), ['string', 'sync.vale.example']);
    assertEquals(valueOf(`${prefix}Port`), ['integer', '8443']);
    assertEquals(valueOf(`${prefix}UseSSL`), ['true', undefined]);
    assertEquals(valueOf(`${prefix}Username`), ['string', 'jun']);
    assertEquals(valueOf(`${prefix}Password`), ['string', 'secret']);
    const type = `com.apple.${prefix.toLowerCase()}.account`;
    assert(text.includes(`<string>${type}</string>`));
  }
  assert(text.includes('Altay for Jun &amp; &lt;Co&gt;'));
  const ids = [...text.matchAll(/<key>PayloadUUID<\/key>\s*<string>([^<]+)/g)]
    .map(([, id]) => id);
  assertEquals(new Set(ids).size, 3);
  assertEquals(escapeXml('a\u0001\uffff]]>'), 'a]]&gt;');
});

Deno.test('a profile can be asked for again within minutes, and never after 15', () => {
  let now = 0;
  const profiles = new Profiles(() => now);
  const add = (device: string, text: string) => {
    const { code, until } = profiles.add(device, text);
    assertEquals(until, now + PROFILE_MS);
    return code;
  };
  const first = add('one', 'A');
  assertEquals(profiles.take('x'), null);
  assertEquals(profiles.take(first), 'A');
  now += AGAIN_MS - 1;
  // Asking again does not make it last longer.
  assertEquals(profiles.take(first), 'A');
  now += 1;
  assertEquals(profiles.take(first), null);
  const second = add('one', 'B');
  now += PROFILE_MS - 1;
  assertEquals(profiles.take(second), 'B');
  now += 1;
  assertEquals(profiles.take(second), null);
  const third = add('one', 'C');
  const fourth = add('two', 'D');
  profiles.dropDevice('one');
  assertEquals([third, fourth].map((one) => profiles.take(one)), [null, 'D']);
  // A device has one address at a time.
  const fifth = add('two', 'E');
  assertEquals([fourth, fifth].map((one) => profiles.take(one)), [null, 'E']);
  const last = add('two', 'F');
  profiles.clear();
  assertEquals(profiles.take(last), null);
});

Deno.test('Home remembers for an hour what became of a profile, and nothing of a device that is gone', () => {
  let now = 1000;
  const profiles = new Profiles(() => now);
  assertEquals(profiles.stateOf('one'), null);
  const { code, until } = profiles.add('one', 'A');
  assertEquals(profiles.stateOf('one'), { loaded: null, until });
  now += 10;
  profiles.take(code);
  const loaded = { loaded: now, until: now + AGAIN_MS };
  now += 10;
  // The first time counts.
  profiles.take(code);
  assertEquals(profiles.stateOf('one'), loaded);
  now = loaded.until;
  assertEquals(profiles.take(code), null);
  assertEquals(profiles.stateOf('one'), loaded);
  now = loaded.until + REMEMBER_MS;
  assertEquals(profiles.stateOf('one'), null);
  // A new address was not loaded yet.
  profiles.take(profiles.add('one', 'B').code);
  profiles.add('one', 'C');
  assertEquals(profiles.stateOf('one')?.loaded, null);
  // Done ends the address only.
  const last = profiles.add('one', 'D').code;
  profiles.take(last);
  now += 10;
  profiles.end('one');
  assertEquals(profiles.take(last), null);
  assertEquals(profiles.stateOf('one'), { loaded: now - 10, until: now });
  profiles.end('two');
  assertEquals(profiles.stateOf('two'), null);
  profiles.dropDevice('one');
  assertEquals(profiles.stateOf('one'), null);
});

Deno.test('30 minutes of the link: what Home has not seen is not healthy', () => {
  const minute = 60_000;
  const now = 100 * minute + 30_000;
  const marks = (changes: Parameters<typeof minutesOf>[0]) =>
    minutesOf(changes, now).map((one) => one[0]).join('');
  assertEquals(marks([]), 'u'.repeat(30));
  assertEquals(minutesOf([], now)[0], 'unknown');
  const up = { at: 0, state: 'up' } as const;
  assertEquals(new Set(minutesOf([up], now)), new Set(['up']));
  const history = minutesOf([
    { at: 80 * minute + 1, state: 'up' },
    { at: 90 * minute + 5, state: 'down' },
    { at: 91 * minute + 5, state: 'up' },
    { at: now, state: 'down' },
  ], now);
  assertEquals(history.length, 30);
  assertEquals(history.slice(0, 10), Array(10).fill('unknown'));
  assertEquals(history.slice(10, 19), Array(9).fill('up'));
  assertEquals(history.slice(19, 21), ['down', 'down']);
  assertEquals(history.slice(21, 29), Array(8).fill('up'));
  assertEquals(history[29], 'down');
});

Deno.test('minutes in which the link waited for something at Home were not out of reach', () => {
  const minute = 60_000;
  const found = minutesOf([
    { at: 0, state: 'up' },
    { at: 20 * minute, state: 'unknown' },
    { at: 25 * minute, state: 'up' },
  ], 29 * minute);
  assertEquals(found.slice(0, 20), Array(20).fill('up'));
  assertEquals(found.slice(20, 25), Array(5).fill('unknown'));
  assertEquals(found.slice(25), Array(5).fill('up'));
});

Deno.test('the history of the link keeps what the pages show', () => {
  const minute = 60_000;
  const history = new LinkHistory();
  for (let i = 0; i < 200; i++) {
    history.note(i % 2 === 0 ? 'up' : 'down', i * minute);
    history.note(i % 2 === 0 ? 'up' : 'down', i * minute + 1);
  }
  const { changes } = history;
  assert(changes.length <= 33);
  assert(!minutesOf(changes, 199 * minute).includes('unknown'));
});

Deno.test('every error has a text, without anything about the request', () => {
  for (const code of Object.keys(ERROR_STATUS) as ErrorCode[]) {
    const refusal = new Refusal(code, { field: 'name', retryAt: 5 });
    assertEquals(refusal.status, ERROR_STATUS[code]);
    assertMatch(refusal.message, /^[A-Z][ -~]*\.$/);
    assertEquals(refusal.toFailure(), {
      error: code,
      message: refusal.message,
      field: 'name',
      retryAt: 5,
    });
  }
  assertEquals(Object.keys(new Refusal('internal').toFailure()), [
    'error',
    'message',
  ]);
});
