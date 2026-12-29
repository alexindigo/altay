import { assertEquals } from '@std/assert';
import { MAX_WRONG, Standing, TURNS_PER_WRONG } from '#altay/login/standing.ts';

Deno.test('each wrong password puts an address back, up to a limit, and a right one brings it to the front', () => {
  const standing = new Standing();
  assertEquals(standing.delay('192.0.2.1'), 0);
  standing.note('192.0.2.1', false);
  assertEquals(standing.delay('192.0.2.1'), TURNS_PER_WRONG);
  for (let i = 0; i < 20; i++) standing.note('192.0.2.1', false);
  assertEquals(standing.delay('192.0.2.1'), MAX_WRONG * TURNS_PER_WRONG);
  assertEquals(standing.delay('192.0.2.2'), 0);
  standing.note('192.0.2.1', true);
  assertEquals(standing.delay('192.0.2.1'), -Infinity);
  standing.note('192.0.2.1', false);
  assertEquals(standing.delay('192.0.2.1'), TURNS_PER_WRONG);
});

Deno.test('one IPv6 network is one address, and an IPv4 address is the same in both spellings', () => {
  const standing = new Standing();
  standing.note('2001:db8:1:2::3', false);
  standing.note('::ffff:192.0.2.1', false);
  const late = ['2001:db8:1:ffff::1', '2001:0db8:0001::', '192.0.2.1'];
  for (const address of late) {
    assertEquals(standing.delay(address), TURNS_PER_WRONG, address);
  }
  assertEquals(standing.delay('2001:db8:2::1'), 0);
});

Deno.test('the work of Home for the admin goes first', () => {
  const standing = new Standing();
  standing.note(null, false);
  assertEquals(standing.delay(null), -Infinity);
});

Deno.test('only so many addresses are known, and the longest unused is forgotten', () => {
  const standing = new Standing(2);
  for (const address of ['a', 'b', 'a', 'c']) standing.note(address, false);
  assertEquals(standing.delay('b'), 0);
  assertEquals(standing.delay('a'), 2 * TURNS_PER_WRONG);
  assertEquals(standing.delay('c'), TURNS_PER_WRONG);
});
