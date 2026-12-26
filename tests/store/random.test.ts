import { assertEquals, assertThrows } from '@std/assert';
import { wholeNumber } from './random.ts';

Deno.test('a setting that is no whole number stops the test', () => {
  assertEquals(wholeNumber('COUNT', undefined, 300, 1), 300);
  assertEquals(wholeNumber('COUNT', '20000', 300, 1), 20000);
  assertEquals(wholeNumber('SEED', '0', 5, 0), 0);
  for (
    const wrong of ['', 'oops', '0', '-3', '1.5', 'Infinity', '9'.repeat(20)]
  ) {
    assertThrows(() => wholeNumber('COUNT', wrong, 300, 1), Error, 'COUNT');
  }
});
