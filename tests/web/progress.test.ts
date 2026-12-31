import { assert, assertEquals, assertStrictEquals } from '@std/assert';
import type { DeviceKind } from '#altay/admin/types.ts';
import {
  type Progress,
  progressOf,
  progressWords,
  unseenWords,
  WAITING,
} from '../../web/src/client/progress.ts';

const until = 900;
const seen = (lastSeen: number | null, loaded: number | null) => ({
  lastSeen,
  profile: { loaded, until },
});

Deno.test('a setup goes from waiting to loaded to connected, and the first sign-in stays', () => {
  const nothing = progressOf(null);
  assertStrictEquals(nothing, WAITING);
  assertStrictEquals(progressOf(seen(null, null), nothing), WAITING);
  const loaded = progressOf(seen(null, 5), nothing);
  assertEquals(loaded, { step: 'loaded', at: 5 });
  // Nothing is said twice, so it has to be the same.
  assertStrictEquals(progressOf(seen(null, 5), loaded), loaded);
  assertStrictEquals(progressOf(null, loaded), loaded);
  // A new address was not loaded yet.
  assertStrictEquals(progressOf(seen(null, null), loaded), WAITING);
  const connected = progressOf(seen(7, 5), loaded);
  assertEquals(connected, { step: 'connected', at: 7, byProfile: true });
  assertStrictEquals(progressOf(seen(99, 5), connected), connected);
});

Deno.test('who types the password is not told that nothing is left to do', () => {
  const byHand = progressOf({ lastSeen: 7, profile: null });
  assertEquals(byHand, { step: 'connected', at: 7, byProfile: false });
  assertEquals(progressOf(seen(7, null)), byHand);
  // They loaded the profile first, and then chose to type.
  assertEquals(progressOf(seen(7, 5), WAITING, true), byHand);
});

const time = (at: number) => `T${at}`;
const kinds: DeviceKind[] = ['iphone', 'mac', 'davx5', 'thunderbird'];
const say = (progress: Progress, kind: DeviceKind, hasAway: boolean) =>
  progressWords(progress, { kind, name: "Jun's phone", hasAway, time });

Deno.test('the steps in words', () => {
  assertEquals(say({ step: 'loaded', at: 5 }, 'iphone', false), {
    title: 'Profile loaded',
    text:
      'At T5. Now install it in Settings on the iPhone. This page shows when the iPhone has signed in.',
  });
  const done = { step: 'connected', at: 7, byProfile: true } as const;
  assertEquals(say(done, 'iphone', true), {
    title: 'Connected',
    text: "Jun's phone signed in at T7. There is nothing more to do here.",
  });
  assertEquals(
    say({ ...done, byProfile: false }, 'davx5', true).text,
    "Jun's phone signed in at T7. Choose Done when everything has arrived.",
  );
});

Deno.test('with a public server every page says what it does not show', () => {
  for (const kind of kinds) {
    assert(!say(WAITING, kind, false).text.includes('public server'));
    assert(
      say(WAITING, kind, true).text.includes(
        'but not when it did so at the public server',
      ),
    );
    assert(
      unseenWords({ kind, hasAway: true, profile: null }, time).text.includes(
        'Home does not hear of that',
      ),
    );
  }
});

Deno.test('a device that was never seen: only who had a profile gets a new one', () => {
  const textOf = (kind: DeviceKind) =>
    unseenWords({ kind, hasAway: false, profile: null }, time).text;
  assertEquals(
    kinds.filter((kind) => textOf(kind).includes('profile')),
    ['iphone', 'mac'],
  );
  assertEquals(
    unseenWords(
      { kind: 'mac', hasAway: false, profile: { loaded: 5, until } },
      time,
    ),
    {
      title: 'The profile was loaded',
      text:
        'At T5. If it is not installed yet, do that in System Settings on the Mac. This page shows when the Mac has signed in.',
    },
  );
});
