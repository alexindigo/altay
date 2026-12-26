import { assertEquals, assertThrows } from '@std/assert';
import { MAX_SEED, seedAt, wholeNumber } from './random.ts';

Deno.test('a setting that is no whole number stops the test', () => {
  assertEquals(wholeNumber('COUNT', undefined, 300, 1, 9e9), 300);
  assertEquals(wholeNumber('COUNT', '20000', 300, 1, 9e9), 20000);
  assertEquals(wholeNumber('SEED', '0', 5, 0, 9e9), 0);
  for (
    const wrong of ['', 'oops', '0', '-3', '1.5', 'Infinity', '9'.repeat(20)]
  ) {
    assertThrows(
      () => wholeNumber('COUNT', wrong, 300, 1, 9e9),
      Error,
      'COUNT',
    );
  }
});

Deno.test('every history has a seed of its own, which can be given again', () => {
  const seeds = [0, 1, 2].map((index) => seedAt(MAX_SEED, index));
  assertEquals(seeds, [MAX_SEED, 0, 1]);
  for (const seed of seeds) {
    const again = wholeNumber('SEED', String(seed), 5, 0, MAX_SEED);
    assertEquals(again, seed);
  }
  for (const wrong of [MAX_SEED + 1, Number.MAX_SAFE_INTEGER]) {
    const read = () => wholeNumber('SEED', String(wrong), 5, 0, MAX_SEED);
    assertThrows(read, Error, 'SEED');
  }
});
