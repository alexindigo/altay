import { assertEquals } from '@std/assert';
import { LinkHistory, minutesOf } from '#altay/admin/link-minutes.ts';
import {
  Asked,
  downSince,
  isUnanswered,
  standsStill,
  Standstill,
} from '#altay/program/link-trouble.ts';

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

Deno.test('the link stands still only when the Facade has answered', () => {
  const status = (call: 'connect' | 'changes' | null) => ({
    cause: { ...cause, call },
  });
  for (const problem of ['home-full', 'facade-full', 'version'] as const) {
    assertEquals(standsStill({ ...status('changes'), problem }), true);
  }
  for (const problem of [null, 'no-address', 'wrong-server'] as const) {
    assertEquals(standsStill({ ...status('changes'), problem }), false);
  }
  // This one stays known, also when nobody answers any more, and when all is well.
  const problem = 'false-marks';
  assertEquals(standsStill({ ...status('connect'), problem }), false);
  assertEquals(standsStill({ cause: null, problem }), false);
  assertEquals(isUnanswered({ ...status('connect'), problem }), true);
  assertEquals(isUnanswered({ ...status('connect'), problem: null }), true);
  assertEquals(isUnanswered({ ...status('changes'), problem }), false);
  assertEquals(isUnanswered({ cause: null, problem }), false);
  for (const problem of ['no-address', 'wrong-server'] as const) {
    assertEquals(isUnanswered({ ...status('connect'), problem }), false);
  }
});

Deno.test('a standstill after an outage leaves the outage in the last 30 minutes, and the other way round', () => {
  const history = new LinkHistory();
  const standstill = new Standstill();
  history.note('up', 0);
  // Nobody answers from minute 5. The Facade answers in minute 10, and Home has no space.
  const since = 5 * MINUTE;
  const note = (isStanding: boolean, minute: number) => {
    standstill.note(isStanding, minute * MINUTE);
    history.note(isStanding ? 'unknown' : 'down', standstill.from(since));
  };
  for (const minute of [5, 7]) note(false, minute);
  for (const minute of [10, 11, 14]) note(true, minute);
  for (const minute of [20, 22]) note(false, minute);
  assertEquals(
    minutesOf(history.changes, 29 * MINUTE).map((one) => one[0]).join(''),
    `${'u'.repeat(5)}${'d'.repeat(5)}${'u'.repeat(10)}${'d'.repeat(10)}`,
  );
  assertEquals(history.changes.map(({ at }) => at / MINUTE), [0, 5, 10, 20]);
});
