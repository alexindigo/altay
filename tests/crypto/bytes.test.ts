import { assertEquals, assertThrows } from '@std/assert';
import {
  type Bytes,
  fromBase32,
  fromBase64,
  fromUtf8,
  joinBytes,
  randomBytes,
  sha256,
  toBase32,
  toBase64,
  toUtf8,
} from '#altay/crypto/bytes.ts';

const bytes = (...values: number[]): Bytes => new Uint8Array(values);

Deno.test('UTF-8 keeps every character, also a byte order mark and CRLF', () => {
  const text = '\uFEFFBEGIN\r\n\u00e9 \u{1F382}\0end';
  assertEquals(fromUtf8(toUtf8(text)), text);
  assertEquals([...toUtf8('\uFEFF')], [0xef, 0xbb, 0xbf]);
});

Deno.test('UTF-8 refuses what it cannot hold exactly', () => {
  assertThrows(() => toUtf8('a\ud800b'), TypeError);
  assertThrows(() => fromUtf8(bytes(0xff)), TypeError);
  assertThrows(() => fromUtf8(bytes(0xc0, 0x80)), TypeError);
});

Deno.test('base64 has one spelling', () => {
  assertEquals(toBase64(bytes(0xfb, 0xff)), '+/8=');
  assertEquals(fromBase64('+/8='), bytes(0xfb, 0xff));
  assertEquals(fromBase64(''), bytes());
  for (const wrong of ['+/8', '-_8=', '+/9=', ' +/8=', '+/8=\n', '%%%%']) {
    const error = assertThrows(() => fromBase64(wrong), TypeError);
    assertEquals(error.message, 'not standard base64');
  }
});

Deno.test('base32 is lowercase, without padding, with one spelling', () => {
  assertEquals(toBase32(toUtf8('foobar')), 'mzxw6ytboi');
  assertEquals(fromBase32('mzxw6ytboi'), toUtf8('foobar'));
  for (const wrong of ['MZXW6YTBOI', 'mzxw6ytboj', 'mzxw6===', 'm', 'mz1w']) {
    const error = assertThrows(() => fromBase32(wrong), TypeError);
    assertEquals(error.message, 'not lowercase base32');
  }
});

Deno.test('joinBytes keeps the order', () => {
  assertEquals(joinBytes(bytes(1, 2), bytes(), bytes(3)), bytes(1, 2, 3));
  assertEquals(joinBytes(), bytes());
});

Deno.test('randomBytes gives the asked length and new values', () => {
  assertEquals(randomBytes(20).length, 20);
  assertEquals(toBase32(randomBytes(16)) === toBase32(randomBytes(16)), false);
});

Deno.test('sha256 agrees with FIPS 180-2', async () => {
  assertEquals(
    toBase64(await sha256(toUtf8('abc'))),
    'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=',
  );
});
