import { assertEquals, assertRejects } from '@std/assert';
import { OpenError, opening } from '#altay/crypto/errors.ts';

Deno.test('opening gives the result, or one error without the cause', async () => {
  assertEquals(await opening(() => Promise.resolve(1)), 1);
  const fail = () => {
    throw new RangeError('a detail');
  };
  for (const steps of [fail, () => Promise.reject(new Error('another'))]) {
    const error = await assertRejects(() => opening(steps), OpenError);
    assertEquals(error.message, 'cannot open');
    assertEquals(error.cause, undefined);
    assertEquals(error.stack?.includes('detail'), false);
  }
});
