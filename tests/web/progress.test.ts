import { assertEquals, assertStrictEquals } from '@std/assert';
import type { DeviceKind, Link } from '#altay/admin/types.ts';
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
const links: Link['state'][] = ['none', 'up', 'down'];
const say = (progress: Progress, kind: DeviceKind, link: Link['state']) =>
  progressWords(progress, { kind, name: "Jun's phone", link, time });

Deno.test('the steps in words', () => {
  assertEquals(say({ step: 'loaded', at: 5 }, 'iphone', 'up'), {
    title: 'Profile loaded',
    text:
      'At T5. Now install it in Settings on the iPhone. This page shows when the iPhone has signed in.',
  });
  const done = { step: 'connected', at: 7, byProfile: true } as const;
  assertEquals(say(done, 'iphone', 'up'), {
    title: 'Connected',
    text: "Jun's phone signed in at T7. There is nothing more to do here.",
  });
  assertEquals(
    say({ ...done, byProfile: false }, 'davx5', 'down').text,
    "Jun's phone signed in at T7. Choose Done when everything has arrived.",
  );
});

Deno.test('only while Home and the public server do not sync, a sign-in there is not known', () => {
  for (const kind of kinds) {
    for (const link of links) {
      const profile = { loaded: 5, until };
      const texts = [
        say(WAITING, kind, link).text,
        say({ step: 'loaded', at: 5 }, kind, link).text,
        unseenWords({ kind, link, profile }, time).text,
        unseenWords({ kind, link, profile: null }, time).text,
      ];
      assertEquals(
        texts.map((text) =>
          text.includes('does not sync with the public server')
        ),
        Array(4).fill(link === 'down'),
      );
      const { title } = unseenWords({ kind, link, profile: null }, time);
      assertEquals(title === 'Not connected yet', link !== 'down');
    }
  }
});

Deno.test('a device that was never seen: only who had a profile gets a new one', () => {
  const textOf = (kind: DeviceKind) =>
    unseenWords({ kind, link: 'up', profile: null }, time).text;
  assertEquals(
    kinds.filter((kind) => textOf(kind).includes('profile')),
    ['iphone', 'mac'],
  );
  assertEquals(
    unseenWords(
      { kind: 'mac', link: 'none', profile: { loaded: 5, until } },
      time,
    ),
    {
      title: 'The profile was loaded',
      text:
        'At T5. If it is not installed yet, do that in System Settings on the Mac. This page shows when the Mac has signed in.',
    },
  );
});
