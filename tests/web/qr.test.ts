// What can be said without a reader. That another program reads the codes is in `browser/qr.browser.ts`.
import { assert, assertEquals, assertThrows } from '@std/assert';
import { encodeQr, qrPath, TooLongError } from '../../web/src/client/qr.ts';

Deno.test('a code has the smallest size that has room', () => {
  const sizeOf = (length: number) => encodeQr('a'.repeat(length)).length;
  // Table 7 of the standard: bytes at level M.
  const most = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287];
  most.forEach((length, index) => {
    assertEquals(sizeOf(length), 21 + 4 * index);
    if (index > 0) assertEquals(sizeOf(most[index - 1] + 1), 21 + 4 * index);
  });
  assertThrows(() => sizeOf(288), TooLongError);
});

Deno.test('the three large squares and the lines between them are where a camera looks', () => {
  for (const length of [1, 40, 120, 287]) {
    const code = encodeQr('x'.repeat(length));
    const far = code.length - 7;
    for (const [top, left] of [[0, 0], [0, far], [far, 0]]) {
      const square = code.slice(top, top + 7).map((row) =>
        row.slice(left, left + 7).map((isDark) => isDark ? '#' : '.').join('')
      );
      assertEquals(square, [
        '#######',
        '#.....#',
        '#.###.#',
        '#.###.#',
        '#.###.#',
        '#.....#',
        '#######',
      ]);
    }
    for (let at = 8; at < code.length - 8; at++) {
      assertEquals([code[6][at], code[at][6]], [at % 2 === 0, at % 2 === 0]);
    }
    assert(code[code.length - 8][8]);
  }
});

Deno.test('the path has one square for each dark place, inside the quiet zone', () => {
  assertEquals(
    qrPath([[true, false], [false, true]], 4),
    'M4 4h1v1h-1zM5 5h1v1h-1z',
  );
});
