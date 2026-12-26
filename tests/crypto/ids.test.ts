import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import {
  formatPosition,
  isId,
  isMark,
  markOf,
  newId,
  parsePosition,
} from '#altay/crypto/ids.ts';

const RUN = 'aaaqeayeaudaocajbifqydiob4';

Deno.test('newId makes different valid IDs', () => {
  const ids = Array.from({ length: 100 }, newId);
  assertEquals(ids.every(isId), true);
  assertEquals(new Set(ids).size, 100);
});

Deno.test('isId accepts only the text of 16 bytes', () => {
  assertEquals(isId(RUN), true);
  const wrong = [
    '',
    RUN.slice(1),
    RUN + 'a',
    RUN.toUpperCase(),
    RUN.slice(0, 25) + 'b',
    RUN.slice(0, 25) + '1',
    RUN + '\n',
  ];
  assertEquals(wrong.filter(isId), []);
});

Deno.test('positions are read back as written', () => {
  assertEquals(formatPosition(RUN, 12), `${RUN}.12`);
  for (const seq of [0, 1, 10, Number.MAX_SAFE_INTEGER]) {
    assertEquals(parsePosition(formatPosition(RUN, seq)), { run: RUN, seq });
  }
});

Deno.test('formatPosition refuses what is not a position', () => {
  for (const seq of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assertThrows(() => formatPosition(RUN, seq), TypeError);
  }
  assertThrows(() => formatPosition('run', 1), TypeError);
});

Deno.test('parsePosition accepts one spelling only', () => {
  const wrong = [
    '',
    RUN,
    `${RUN}.`,
    `${RUN}.01`,
    `${RUN}.+1`,
    `${RUN}.1e3`,
    `${RUN}.-1`,
    `${RUN}.1\n`,
    `${RUN}.1.1`,
    `${RUN}-1`,
    `${RUN}.9007199254740992`,
    `${RUN.toUpperCase()}.1`,
  ];
  for (const text of wrong) assertEquals(parsePosition(text), null, text);
});

Deno.test('a mark is 12 base64url characters and depends on the whole position', async () => {
  const mark = await markOf(`${RUN}.1`);
  assertEquals(isMark(mark), true);
  assertEquals(mark === await markOf(`${RUN}.2`), false);
  await assertRejects(() => markOf('x'), TypeError);
});

Deno.test('isMark refuses other lengths and characters', () => {
  const wrong = [
    '',
    'abcdefghijk',
    'abcdefghijklm',
    'abcdefghijk+',
    'abcdefghijk,',
  ];
  assertEquals(wrong.filter(isMark), []);
  assertEquals(isMark('ab_-EFGHIJ09'), true);
});
