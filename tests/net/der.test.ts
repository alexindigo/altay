import { assertEquals } from '@std/assert';
import { encodeHex } from '@std/encoding/hex';
import {
  bits,
  concat,
  generalizedTime,
  integer,
  join,
  octets,
  oid,
  readElement,
  sequence,
  set,
  tagged,
  tlv,
  TRUE,
  utcTime,
  utf8,
} from '#altay/net/der.ts';

const hex = (bytes: Uint8Array) => encodeHex(bytes);

Deno.test('concat joins in order', () => {
  assertEquals(
    concat(Uint8Array.of(1), new Uint8Array(), Uint8Array.of(2, 3)),
    Uint8Array.of(1, 2, 3),
  );
});

Deno.test('join takes a list of any length', () => {
  const list = Array.from({ length: 500_000 }, () => Uint8Array.of(7));
  assertEquals(join(list).length, list.length);
  assertEquals(join([]).length, 0);
});

Deno.test('tlv uses the shortest length', () => {
  assertEquals(hex(tlv(4, new Uint8Array(127)).subarray(0, 3)), '047f00');
  assertEquals(hex(tlv(4, new Uint8Array(128)).subarray(0, 4)), '04818000');
  assertEquals(hex(tlv(4, new Uint8Array(256)).subarray(0, 5)), '0482010000');
});

Deno.test('integers have no needless zeros and are never negative', () => {
  assertEquals(hex(integer(Uint8Array.of(0))), '020100');
  assertEquals(hex(integer(Uint8Array.of(0, 0, 127))), '02017f');
  assertEquals(hex(integer(Uint8Array.of(128))), '02020080');
});

Deno.test('oid, against known encodings', () => {
  assertEquals(hex(oid('1.2.840.10045.4.3.2')), '06082a8648ce3d040302');
  assertEquals(hex(oid('2.5.29.17')), '0603551d11');
});

Deno.test('the other types have their tags', () => {
  assertEquals(hex(sequence(TRUE)), '30030101ff');
  assertEquals(hex(set(TRUE)), '31030101ff');
  assertEquals(hex(octets(Uint8Array.of(7))), '040107');
  assertEquals(hex(bits(Uint8Array.of(7))), '03020007');
  assertEquals(hex(utf8('a')), '0c0161');
  assertEquals(hex(tagged(3, TRUE)), 'a3030101ff');
  assertEquals(hex(utcTime('2')), '170132');
  assertEquals(hex(generalizedTime('2')), '180132');
});

Deno.test('readElement reads what tlv writes, and refuses cut bytes', () => {
  for (const size of [0, 127, 128, 70_000]) {
    const bytes = tlv(4, new Uint8Array(size));
    const element = readElement(concat(Uint8Array.of(9), bytes), 1);
    assertEquals(
      [element?.tag, element?.content.length, element?.end],
      [4, size, bytes.length + 1],
    );
    assertEquals(readElement(bytes.subarray(0, -1)), null);
  }
  assertEquals(readElement(new Uint8Array()), null);
  assertEquals(readElement(Uint8Array.of(4, 0x80)), null);
  assertEquals(readElement(Uint8Array.of(4, 0x85, 0, 0, 0, 0, 0)), null);
});
