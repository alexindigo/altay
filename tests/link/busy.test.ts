// Apps that save again and again while Home is at the Facade. A visit does what was there when it began, and the rest
// belongs to the next one. On a clock that the test moves.
import { assert, assertEquals } from '@std/assert';
import { EVERY_MS, LINGER_MS, MOST_TURNS_AFTER } from '#altay/link/home.ts';
import { newId } from '#altay/crypto/ids.ts';
import { DISTANCE_MS } from '#altay/link/timing.ts';
import { LinkFailure } from '#altay/net/link-error.ts';
import type { PageLimits } from '#altay/store/link/limits.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import {
  addToHome,
  etagOf,
  event,
  heldIn,
  newEntry,
  newPhone,
  open,
  type TestNode,
} from '../store/setup.ts';
import { idle } from './idle.ts';
import { type Parts, withHome } from './with-home.ts';

/** Then the apps stop, so that a visit without an end fails here and does not go on for ever. */
const ENOUGH = 200;
/** Far more than a page. */
const WHOLE: PageLimits = { bytes: 1e6, items: 1000 };
const ONE: PageLimits = { bytes: 1e6, items: 1 };

type Busy = Parts & {
  /** One app saves something new there. Returns its position. */
  save: (node: TestNode) => Promise<string>;
  /** How many were saved so far. */
  saved: () => number;
  /** Until Home is not at the Facade any more. */
  visitEnds: () => Promise<void>;
  /** The positions of what this side has. Looks into the store, because a listing at Home asks the Facade first. */
  held: (node: TestNode) => string[];
};

/** Both nodes have one calendar and nothing to say to each other. */
async function withApps(
  work: (parts: Busy) => Promise<void>,
  { hasWake = false, limits = WHOLE } = {},
): Promise<void> {
  await withHome(
    async (parts) => {
      const { home, facade, link, time, calls, visits } = parts;
      time.now = home.clock.time;
      const entry = newEntry('work');
      const phone = await newPhone([entry]);
      await addToHome(home, [entry], [phone]);
      const calendar = (node: TestNode) => open(node, phone, 'work');
      let count = 0;
      const save = async (node: TestNode) => {
        const name = `${node.role}${String(++count).padStart(3, '0')}`;
        const etag = etagOf(
          await (await calendar(node)).put(name, event(name), {}),
        );
        return etag.slice(1, etag.indexOf('~'));
      };
      const visitEnds = async () => {
        for (let i = 1; i < 2000; i++) {
          await parts.arrive();
          await idle();
          if (!link.status.checking && i > 3) return;
          // Home stays for a moment after a signal.
          if (i % 200 === 0) time.advance(LINGER_MS);
        }
        throw new Error('the visit never ends');
      };
      const calm = async () => {
        for (let i = 0; i < 10; i++) {
          await visitEnds();
          time.advance(DISTANCE_MS);
        }
        await visitEnds();
      };
      link.start();
      await calm();
      // The first login there is something that Home has to hear.
      await calendar(facade);
      await calm();
      assert(link.status.inSync);
      calls();
      visits();
      await work({
        ...parts,
        save,
        saved: () => count,
        visitEnds,
        held: (node) =>
          node.store.look((db) =>
            heldIn(db, entry.id).filter(({ kind }) => kind === 'item')
              .map(({ rev }) => rev).sort()
          ),
      });
    },
    undefined,
    undefined,
    hasWake,
    null,
    limits,
  );
}

/** Both sides save something before each call. */
const saveAll = (parts: Busy) => async () => {
  if (parts.saved() >= ENOUGH) return;
  await parts.save(parts.home);
  await parts.save(parts.facade);
};

for (const hasWake of [false, true]) {
  const mode = hasWake ? 'with the wake signal' : 'without the wake signal';
  Deno.test(`a visit ends while apps on both sides go on saving, ${mode}`, async () => {
    await withApps(async (parts) => {
      const { home, facade, link, time, visits, meanwhile, visitEnds } = parts;
      const before = [await parts.save(home), await parts.save(facade)];
      meanwhile.run = saveAll(parts);
      let isChecked = false;
      void link.checkNow().then(() => isChecked = true);
      // The signal has just passed, and then a visit begins a little later.
      for (let i = 0; i < 2 && !isChecked; i++) {
        time.advance(DISTANCE_MS);
        await visitEnds();
      }
      assert(parts.saved() < ENOUGH, 'the visit waited for the apps to stop');
      assertEquals([isChecked, visits()], [true, 1]);
      const { up, inSync, next, cause } = link.status;
      assertEquals([up, inSync, cause], [true, false, null]);
      // The rest belongs to the next one, which begins as soon as it may.
      assertEquals(next, time.now + DISTANCE_MS);
      meanwhile.run = null;
      for (const node of [home, facade]) {
        for (const rev of before) assert(parts.held(node).includes(rev));
      }

      for (let i = 0; i < 6; i++) {
        time.advance(DISTANCE_MS);
        await visitEnds();
      }
      assertEquals(link.status.inSync, true);
      const all = parts.held(home);
      assertEquals(all.length, parts.saved());
      assertEquals(parts.held(facade), all);
    }, { hasWake });
  });

  Deno.test(`taking and sending are done in turns, and what comes later is left, ${mode}`, async () => {
    await withApps(async (parts) => {
      const { home, facade, link, time, calls, meanwhile, visitEnds } = parts;
      const before: string[] = [];
      for (let i = 0; i < 4; i++) {
        before.push(await parts.save(home), await parts.save(facade));
      }
      calls();
      meanwhile.run = saveAll(parts);
      // It comes by itself, so nobody waits for its end.
      time.advance(EVERY_MS);
      await visitEnds();
      assert(parts.saved() < ENOUGH, 'the visit waited for the apps to stop');
      meanwhile.run = null;
      const made = calls();
      assertEquals(
        made.slice(0, 8),
        Array(4).fill(['changes', 'push']).flat(),
      );
      for (const node of [home, facade]) {
        for (const rev of before) assert(parts.held(node).includes(rev));
      }
      assertEquals(link.status.inSync, false);
    }, { hasWake, limits: ONE });
  });
}

Deno.test('a visit that is in the middle of many pages makes room for whoever asks, and they have an answer two pages later', async () => {
  await withApps(async (parts) => {
    const { home, facade, link, time, calls, meanwhile, visitEnds } = parts;
    for (let i = 0; i < 10; i++) {
      await parts.save(home);
      await parts.save(facade);
    }
    calls();
    const { lastExchange } = link.status;
    let made = 0;
    let isChecked = false;
    meanwhile.run = () => {
      if (++made === 3) void link.checkNow().then(() => isChecked = true);
      return Promise.resolve();
    };
    time.advance(EVERY_MS);
    await visitEnds();
    // The turn is made to its end.
    assertEquals(calls(), ['changes', 'push', 'changes', 'push']);
    assertEquals([isChecked, link.status.up], [false, true]);
    // Not everything that was there has crossed, and nothing says so.
    assertEquals([link.status.inSync, link.status.lastExchange], [
      false,
      lastExchange,
    ]);
    time.advance(DISTANCE_MS);
    await visitEnds();
    assertEquals(calls(), ['changes', 'push', 'changes', 'push']);
    assertEquals([isChecked, link.status.up], [true, true]);

    // And it goes on by itself, with nobody waiting, up to the end.
    time.advance(DISTANCE_MS);
    await visitEnds();
    assertEquals([link.status.inSync, link.status.lastExchange], [
      true,
      time.now,
    ]);
    assertEquals(parts.held(home), parts.held(facade));
    assertEquals(link.status.next, time.now + EVERY_MS);
  }, { limits: ONE });
});

Deno.test('the first visit to an address is a short one, because somebody can wait for its answer', async () => {
  await withHome(async ({ home, link, calls, meanwhile, visits }) => {
    const store = new LinkStore(home.store);
    let saved = 0;
    meanwhile.run = async () => {
      if (saved++ < ENOUGH) await store.giveUp([newId()]);
    };
    let isTried = false;
    void link.tried().then(() => isTried = true);
    link.start();
    for (let i = 0; i < 400 && !isTried; i++) await idle();
    assertEquals([isTried, visits(), link.status.up], [true, 1, true]);
    const made = calls();
    // That is already everything that was there.
    assertEquals(made.slice(made.lastIndexOf('resume') + 1), [
      'changes',
      'push',
    ]);
  });
});

Deno.test('a full exchange ends too while apps go on saving, and nothing of it is missing', async () => {
  await withApps(async (parts) => {
    const { home, facade, link, time, calls, meanwhile, network, visitEnds } =
      parts;
    for (let i = 0; i < 4; i++) await parts.save(facade);
    network.forceFull = true;
    network.endSession();
    meanwhile.run = saveAll(parts);
    void link.checkNow();
    time.advance(DISTANCE_MS);
    await visitEnds();
    assert(parts.saved() < ENOUGH, 'the visit waited for the apps to stop');
    assert(calls().filter((name) => name === 'all').length > 4);
    assertEquals([link.status.up, link.status.inSync], [true, false]);
    meanwhile.run = null;
    for (let i = 0; i < 3; i++) {
      time.advance(DISTANCE_MS);
      await visitEnds();
    }
    assertEquals(link.status.inSync, true);
    assertEquals(parts.held(home).length, parts.saved());
    assertEquals(parts.held(facade), parts.held(home));
  }, { limits: ONE });
});

Deno.test('Home does not stay for ever where an app saves once a second', async () => {
  await withApps(async (parts) => {
    const { home, facade, link, time, arrive } = parts;
    await parts.save(facade);
    await arrive();
    time.advance(DISTANCE_MS);
    await idle();
    let seconds = 0;
    for (; seconds < ENOUGH; seconds++) {
      for (let i = 0; i < 20; i++) await idle();
      if (!link.status.checking) break;
      time.advance(LINGER_MS - 1);
      await parts.save(facade);
      await arrive();
    }
    assert(seconds <= MOST_TURNS_AFTER + 1, `${seconds} times`);
    time.advance(DISTANCE_MS);
    await parts.visitEnds();
    time.advance(DISTANCE_MS + LINGER_MS);
    await parts.visitEnds();
    assertEquals(parts.held(home), parts.held(facade));
  }, { hasWake: true });
});

Deno.test('whoever asks while Home only stays for more reads does not wait for that', async () => {
  await withApps(async ({ home, link, time, visits, visitEnds }) => {
    void home.store.catchUps.now();
    for (let i = 0; i < 20; i++) await idle();
    assertEquals([visits(), link.status.checking], [1, true]);
    void link.checkNow();
    const { now } = time;
    await visitEnds();
    assertEquals(time.now, now);
    assertEquals(link.status.next, time.now + DISTANCE_MS);
    time.advance(DISTANCE_MS);
    await visitEnds();
    assertEquals([visits(), link.status.next], [1, time.now + EVERY_MS]);
  });
});

Deno.test('what waits at Home is never older than the last visit that sent something', async () => {
  await withApps(async (parts) => {
    const { home, link, time, meanwhile, visitEnds, failWith } = parts;
    meanwhile.run = async () => {
      if (parts.saved() < ENOUGH) await parts.save(home);
    };
    await parts.save(home);
    for (let i = 0; i < 5; i++) {
      time.advance(DISTANCE_MS);
      const begun = time.now;
      await visitEnds();
      assertEquals(link.status.waitingSince, begun);
    }
    assert(parts.saved() < ENOUGH, 'the visit waited for the apps to stop');
    const { waitingSince } = link.status;
    failWith('visit', new LinkFailure('unreachable'));
    time.advance(DISTANCE_MS);
    await visitEnds();
    assertEquals(link.status.waitingSince, waitingSince);
  });
});

Deno.test('what was saved while a visit was still connecting does not seem newer than it is', async () => {
  await withApps(async (parts) => {
    const { home, link, time, connecting, visitEnds } = parts;
    await parts.save(home);
    void link.checkNow();
    let savedAt = 0;
    connecting.run = async () => {
      connecting.run = null;
      time.advance(5);
      savedAt = time.now;
      await parts.save(home);
      time.advance(5);
    };
    time.advance(DISTANCE_MS);
    const begun = time.now;
    await visitEnds();
    // The first one has crossed, and the second one waits.
    assertEquals(parts.held(parts.facade).length, 1);
    assert(savedAt > begun);
    assertEquals(link.status.waitingSince, begun);
  }, { limits: ONE });
});
