import { assertEquals } from '@std/assert';
import { Asked, downSince } from '#altay/program/link-trouble.ts';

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

Deno.test('a good visit from before the question does not answer it', async () => {
  const asked = new Asked();
  assertEquals(asked.isOpen, false);
  const mine = Promise.withResolvers<void>();
  let isUp = true;
  const answer = asked.until(() => mine.promise, () => isUp);
  // The visit that was going on ends, and all is well.
  asked.noteGood();
  assertEquals(asked.isOpen, true);
  // The one that was asked for fails, which is worth a word until the next good one.
  isUp = false;
  mine.resolve();
  await answer;
  assertEquals(asked.isOpen, true);
  asked.noteGood();
  assertEquals(asked.isOpen, false);

  isUp = true;
  const [one, two] = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ];
  const first = asked.until(() => one.promise, () => isUp);
  const second = asked.until(() => two.promise, () => isUp);
  one.resolve();
  await first;
  assertEquals(asked.isOpen, true);
  two.resolve();
  await second;
  assertEquals(asked.isOpen, false);
  // Somebody has entered another address, and the first visit there is the answer.
  assertEquals(new Asked(true).isOpen, true);
});
