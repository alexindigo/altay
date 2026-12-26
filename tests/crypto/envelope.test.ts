import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import { type Bytes, fromBase64, toBase64 } from '#altay/crypto/bytes.ts';
import {
  pad,
  seal,
  sealedLength,
  sealWithNonce,
  unpad,
  unseal,
} from '#altay/crypto/envelope.ts';
import { TooLargeError } from '#altay/crypto/errors.ts';
import { importSealingKey } from '#altay/crypto/keys.ts';
import { counting } from './sample.ts';

const LIMITS = { header: 1000, body: 2000 };
const key = await importSealingKey(counting(0, 32));
const associated = counting(0, 9);

const partsOf = (header: number, body: number) => ({
  header: new Uint8Array(header).fill(1),
  body: new Uint8Array(body).fill(2),
});

Deno.test('padding goes to the next multiple of 512 and no further', () => {
  const sizes = [[0, 0, 512], [2, 502, 512], [2, 503, 1024], [512, 504, 1024]];
  for (const [header, body, length] of sizes) {
    const parts = partsOf(header, body);
    const plaintext = pad(parts, LIMITS);
    assertEquals(plaintext.length, length);
    assertEquals(unpad(plaintext, LIMITS), parts);
  }
});

Deno.test('the lengths are big-endian and stand before their part', () => {
  const plaintext = pad(partsOf(258, 3), LIMITS);
  assertEquals([...plaintext.slice(0, 5)], [0, 0, 1, 2, 1]);
  assertEquals([...plaintext.slice(261, 271)], [1, 0, 0, 0, 3, 2, 2, 2, 0, 0]);
});

Deno.test('the limits are exact', () => {
  assertEquals(pad(partsOf(1000, 2000), LIMITS).length, 3072);
  assertThrows(() => pad(partsOf(1001, 0), LIMITS), TooLargeError);
  assertThrows(() => pad(partsOf(0, 2001), LIMITS), TooLargeError);
});

Deno.test('unpad refuses what pad cannot have made', () => {
  const changed = (change: (bytes: Bytes) => void): Bytes => {
    const plaintext = pad(partsOf(10, 10), LIMITS);
    change(plaintext);
    return plaintext;
  };
  const good = changed(() => {});
  const wrong = [
    new Uint8Array(0),
    good.slice(0, 511),
    new Uint8Array([...good, ...new Uint8Array(512)]),
    changed((bytes) => bytes[511] = 1),
    changed((bytes) => bytes[28] = 1),
    changed((bytes) => bytes[0] = 0xff),
    changed((bytes) => bytes[14] = 0xff),
    changed((bytes) => bytes[16] = 2),
  ];
  for (const plaintext of wrong) assertThrows(() => unpad(plaintext, LIMITS));
  const large = pad(partsOf(900, 1900), LIMITS);
  assertThrows(() => unpad(large, { header: 899, body: 1900 }));
  assertThrows(() => unpad(large, { header: 900, body: 1899 }));
});

Deno.test('unpad reads a view that does not start at its buffer', () => {
  const plaintext = pad(partsOf(3, 4), LIMITS);
  const shifted = new Uint8Array(plaintext.length + 5);
  shifted.set(plaintext, 5);
  assertEquals(unpad(shifted.subarray(5), LIMITS), partsOf(3, 4));
});

Deno.test('a seal is version, nonce, ciphertext and tag', async () => {
  const nonce = counting(40, 12);
  const plaintext = pad(partsOf(1, 1), LIMITS);
  const bytes = fromBase64(
    await sealWithNonce(key, nonce, associated, plaintext),
  );
  assertEquals(bytes.length, 1 + 12 + 512 + 16);
  assertEquals(bytes[0], 1);
  assertEquals(bytes.slice(1, 13), nonce);
  await assertRejects(
    () => sealWithNonce(key, counting(0, 16), associated, plaintext),
    TypeError,
  );
});

Deno.test('every seal has a new nonce and opens again', async () => {
  const plaintext = pad(partsOf(1, 1), LIMITS);
  const one = await seal(key, associated, plaintext);
  const two = await seal(key, associated, plaintext);
  assertEquals(one.slice(0, 16) === two.slice(0, 16), false);
  assertEquals(await unseal(key, associated, one, LIMITS), plaintext);
  assertEquals(await unseal(key, associated, two, LIMITS), plaintext);
});

Deno.test('unseal refuses a change in any part', async () => {
  const sealed = await seal(key, associated, pad(partsOf(1, 1), LIMITS));
  const bytes = fromBase64(sealed);
  for (const at of [0, 1, 12, 13, 300, bytes.length - 16, bytes.length - 1]) {
    const changed = bytes.slice();
    changed[at] ^= 1;
    await assertRejects(() =>
      unseal(key, associated, toBase64(changed), LIMITS)
    );
  }
  for (const length of [0, 1, 13, 28, bytes.length - 1]) {
    const short = toBase64(bytes.slice(0, length));
    await assertRejects(() => unseal(key, associated, short, LIMITS));
  }
  await assertRejects(() => unseal(key, counting(1, 9), sealed, LIMITS));
  const other = await importSealingKey(counting(1, 32));
  await assertRejects(() => unseal(other, associated, sealed, LIMITS));
});

Deno.test('unseal refuses a text above the limits before decoding it', async () => {
  const longest = await seal(key, associated, pad(partsOf(1000, 2000), LIMITS));
  assertEquals(longest.length, sealedLength(LIMITS));
  await unseal(key, associated, longest, LIMITS);
  const smaller = { header: 1000, body: 1000 };
  const error = await assertRejects(
    () => unseal(key, associated, longest, smaller),
    TypeError,
  );
  assertEquals(error.message, 'too long');
});
