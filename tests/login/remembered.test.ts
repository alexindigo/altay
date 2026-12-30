import { assertEquals, assertRejects } from '@std/assert';
import { importSealingKey } from '#altay/crypto/keys.ts';
import {
  MAX_RIGHT,
  MAX_WRONG,
  Remembered,
  type Slot,
  UNUSED_MS,
} from '#altay/login/remembered.ts';
import { counting } from '../crypto/sample.ts';

const KEY = await importSealingKey(counting(0, 32));
const RESULT = counting(9, 32);
const slot = (name: string): Slot => ({ name, key: KEY });

Deno.test('a result comes back with its key, and with no other one', async () => {
  const memory = new Remembered(() => 0);
  assertEquals(memory.find(slot('a')), null);
  await memory.keep(slot('a'), RESULT);
  assertEquals(await memory.find(slot('a')), RESULT);
  const other = await importSealingKey(counting(1, 32));
  await assertRejects(() => memory.find({ name: 'a', key: other })!);
});

Deno.test('wrong passwords do not push out right ones, and both have a bound', async () => {
  const memory = new Remembered(() => 0);
  await memory.keep(slot('phone'), RESULT);
  memory.settle(slot('phone'), true);
  for (let i = 0; i <= MAX_WRONG; i++) {
    await memory.keep(slot(`wrong ${i}`), RESULT);
  }
  assertEquals(memory.size, { right: 1, wrong: MAX_WRONG });
  assertEquals(memory.find(slot('wrong 0')), null);
  assertEquals(await memory.find(slot('phone')), RESULT);
  for (let i = 1; i <= MAX_RIGHT + 1; i++) {
    memory.settle(slot(`wrong ${i}`), true);
  }
  assertEquals(memory.size.right, MAX_RIGHT);
  assertEquals(memory.find(slot('phone')), null);
});

Deno.test('what nobody uses for a day is forgotten', async () => {
  let now = 0;
  const memory = new Remembered(() => now);
  for (const name of ['a', 'b']) {
    await memory.keep(slot(name), RESULT);
    memory.settle(slot(name), true);
  }
  now = UNUSED_MS - 1;
  memory.settle(slot('a'), true);
  now = UNUSED_MS;
  assertEquals(memory.find(slot('b')), null);
  assertEquals(await memory.find(slot('a')), RESULT);
  // A clock that was wrong and is set back.
  now = 5;
  assertEquals(await memory.find(slot('a')), RESULT);
  now = 5 + UNUSED_MS;
  assertEquals(memory.find(slot('a')), null);
});

Deno.test('a clock that is set back keeps nothing for longer, wherever it stands in the list', async () => {
  let now = 0;
  const memory = new Remembered(() => now);
  await memory.keep(slot('a'), RESULT);
  memory.settle(slot('a'), true);
  now = UNUSED_MS / 2;
  await memory.keep(slot('b'), RESULT);
  memory.settle(slot('b'), true);
  now = 0;
  assertEquals(await memory.find(slot('a')), RESULT);
  now = UNUSED_MS;
  assertEquals(memory.find(slot('b')), null);
  // Also when the first sign of it is a new entry.
  await memory.keep(slot('c'), RESULT);
  now = 0;
  await memory.keep(slot('d'), RESULT);
  now = UNUSED_MS;
  assertEquals(memory.find(slot('c')), null);
});
