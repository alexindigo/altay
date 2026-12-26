import { assertEquals, assertThrows } from '@std/assert';
import {
  formatEtag,
  isReplaces,
  MAX_REPLACES,
  parseEtag,
} from '#altay/crypto/etag.ts';

const REV = 'aaaqeayeaudaocajbifqydiob4.12';
const A = 'ab_-EFGHIJ09';
const B = 'zzzzzzzzzzzz';

Deno.test('an ETag holds the revision and its marks in order', () => {
  assertEquals(formatEtag({ rev: REV, replaces: [A, B] }), `"${REV}~${A}${B}"`);
  assertEquals(formatEtag({ rev: REV, replaces: [] }), `"${REV}~"`);
});

Deno.test('parseEtag reads what formatEtag writes', () => {
  for (const replaces of [[], [A], [B, A], Array(MAX_REPLACES).fill(A)]) {
    const etag = formatEtag({ rev: REV, replaces });
    assertEquals(parseEtag(etag), { rev: REV, replaces });
  }
});

Deno.test('the longest ETag stays within the size the design names', () => {
  const rev = `aaaqeayeaudaocajbifqydiob4.${Number.MAX_SAFE_INTEGER}`;
  const etag = formatEtag({ rev, replaces: Array(MAX_REPLACES).fill(A) });
  assertEquals(etag.length <= 1250, true);
});

Deno.test('parseEtag refuses everything else', () => {
  const wrong = [
    '',
    '*',
    REV,
    `${REV}~`,
    `"${REV}"`,
    `W/"${REV}~"`,
    `"${REV}~${A}`,
    `"${REV}~${A.slice(1)}"`,
    `"${REV}~${A}~${B}"`,
    `"${REV}~${A},${B}"`,
    `"${REV}~abcdefghijk+"`,
    `"${REV}~" `,
    `"${REV}~"\n`,
    `"x.1~${A}"`,
    `"~${A}"`,
    `"${REV}~${A.repeat(MAX_REPLACES + 1)}"`,
  ];
  for (const text of wrong) assertEquals(parseEtag(text), null, text);
});

Deno.test('formatEtag refuses a malformed revision', () => {
  assertThrows(() => formatEtag({ rev: 'x', replaces: [] }), TypeError);
  assertThrows(() => formatEtag({ rev: REV, replaces: ['x'] }), TypeError);
});

Deno.test('isReplaces allows at most 100 well-formed marks', () => {
  assertEquals(isReplaces([]), true);
  assertEquals(isReplaces(Array(MAX_REPLACES).fill(A)), true);
  assertEquals(isReplaces(Array(MAX_REPLACES + 1).fill(A)), false);
  assertEquals(isReplaces([A, 'x']), false);
});
