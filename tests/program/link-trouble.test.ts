import { assertEquals } from '@std/assert';
import { downSince } from '#altay/program/link-trouble.ts';

const MINUTE = 60_000;
const cause = { call: 'connect', waited: 0, end: '' } as const;
const failing = { cause, since: 1000, stopped: false, waitingSince: null };

Deno.test('a public server is out of reach after 10 minutes, or when something waits for more than one', () => {
  const cases = [
    [{ ...failing, cause: null }, 1000 + 60 * MINUTE, null],
    [failing, 1000 + 10 * MINUTE - 1, null],
    [failing, 1000 + 10 * MINUTE, 1000],
    [{ ...failing, waitingSince: 2000 }, 2000 + MINUTE, null],
    [{ ...failing, waitingSince: 2000 }, 2001 + MINUTE, 1000],
    // It waited already when the first try failed.
    [{ ...failing, waitingSince: 0 }, 1 + MINUTE, 1000],
    // Nothing goes on without the admin.
    [{ ...failing, stopped: true }, 1000, 1000],
  ] as const;
  for (const [status, now, since] of cases) {
    assertEquals(downSince(status, now), since);
  }
  // Whoever asked for it gets an answer.
  assertEquals(downSince(failing, 1000, true), 1000);
  assertEquals(downSince({ ...failing, cause: null }, 1000, true), null);
});
