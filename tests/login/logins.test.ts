import { assert, assertEquals } from '@std/assert';
import { deviceKeys, phraseKey } from '#altay/crypto/keys.ts';
import { newPhrase } from '#altay/crypto/password.ts';
import type { Cost } from '#altay/crypto/scrypt.ts';
import { type Attempt, COSTS, Logins } from '#altay/login/logins.ts';
import { Remembered } from '#altay/login/remembered.ts';
import { BusyError } from '#altay/login/turns.ts';
import { counting } from '../crypto/sample.ts';

const QUICK: Cost = { N: 2, r: 1, p: 1 };
/** Long enough that others arrive meanwhile. */
const SLOW: Cost = { N: 2 ** 14, r: 8, p: 1 };
const SALT = counting(3, 32);
const PHRASE = 'walnut-candle-oyster-velvet';

const attempt = (more: Partial<Attempt> = {}): Attempt => ({
  phrase: PHRASE,
  username: 'zoe',
  salt: SALT,
  address: '192.0.2.1',
  ...more,
});

/** Counts the slow derivations: reading a cost is the first thing each of them does. */
function counted(phrase: Cost) {
  let slow = 0;
  const costs = {
    memory: QUICK,
    get phrase() {
      slow++;
      return phrase;
    },
  };
  return { logins: new Logins(() => 0, costs), slow: () => slow };
}

Deno.test('the real costs are at least what OWASP recommends', () => {
  const { N, r, p } = COSTS.phrase;
  assertEquals([N, r, p], [65536, 8, 2]);
  assert(COSTS.memory.N >= 2048 && COSTS.memory.r >= 8);
});

Deno.test('the keys are those of the API, the first time and from the memory', async () => {
  const { logins, slow } = counted(QUICK);
  const keys = await deviceKeys(await phraseKey(attempt(), SALT, QUICK));
  for (let i = 0; i < 3; i++) {
    const { settle, ...found } = await logins.open(attempt());
    assertEquals(found, keys);
    settle(true);
  }
  assertEquals(slow(), 1);
});

Deno.test('another username, salt or word gives other keys', async () => {
  const { logins } = counted(QUICK);
  const all = [
    attempt(),
    attempt({ username: 'zo' }),
    attempt({ salt: counting(4, 32) }),
    attempt({ phrase: 'walnut-candle-oyster-able' }),
  ];
  const found = await Promise.all(all.map((one) => logins.open(one)));
  assertEquals(new Set(found.map(({ verifier }) => verifier)).size, 4);
});

Deno.test('the same wrong password is derived once, also when it comes many times at once', async () => {
  const { logins, slow } = counted(SLOW);
  const first = await Promise.all(
    Array.from({ length: 12 }, () => logins.open(attempt())),
  );
  for (const { settle } of first) settle(false);
  (await logins.open(attempt())).settle(false);
  assertEquals(slow(), 1);
});

Deno.test('a remembered password does not wait for the slow ones of strangers', async () => {
  const { logins } = counted(SLOW);
  (await logins.open(attempt())).settle(true);
  let over = 0;
  const strangers = Array.from({ length: 20 }, async (_, i) => {
    const address = `198.51.100.${i}`;
    (await logins.open(attempt({ phrase: newPhrase(), address })))
      .settle(false);
    over++;
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const before = over;
  (await logins.open(attempt())).settle(true);
  // At most the one that was running, and one that began before this was asked.
  assert(over - before <= 2, `${over - before} strangers were first`);
  await Promise.all(strangers);
});

Deno.test('the memory of one process is of no use to another one, also with the right password', async () => {
  const memory = new Remembered(() => 0);
  let slow = 0;
  const costs = {
    memory: QUICK,
    get phrase() {
      slow++;
      return QUICK;
    },
  };
  const first = new Logins(() => 0, costs, memory);
  (await first.open(attempt())).settle(true);
  (await first.open(attempt())).settle(true);
  assertEquals(slow, 1);
  const second = new Logins(() => 0, costs, memory);
  (await second.open(attempt())).settle(true);
  assertEquals(slow, 2);
  assertEquals(memory.size, { right: 2, wrong: 0 });
});

Deno.test('BusyError tells apps when to come again', () => {
  assertEquals(new BusyError().retryAfter, 20);
});
