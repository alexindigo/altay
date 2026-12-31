// The wake signal on Home's side: it brings a visit forward, and nothing depends on it. On a clock that the test moves.
import { assert, assertEquals } from '@std/assert';
import { EVERY_MS, LINGER_MS, type LinkStatus } from '#altay/link/home.ts';
import { DISTANCE_MS } from '#altay/link/timing.ts';
import {
  AWAY_MS,
  LONGEST_PAUSE_MS,
  pauseAfter,
  WakeSignal,
  type WakeSignalOptions,
} from '#altay/link/wake-signal.ts';
import type { WakeEvents } from '#altay/net/link-client.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { newId } from '#altay/crypto/ids.ts';
import { type Parts, rest, withHome } from './with-home.ts';
import {
  addToHome,
  lastSeen,
  login,
  manage,
  newPhone,
} from '../store/setup.ts';
import { idle } from './idle.ts';
import { SimTime } from './network.ts';

const SILENT = new LinkFailure('unreachable', 'silent');

const withWake = (
  work: (parts: Parts) => Promise<void>,
  onStatus?: (status: LinkStatus) => void,
) => withHome(work, onStatus, undefined, true);

/** Time passes in small steps, as it does. */
async function pass({ time }: Parts, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= DISTANCE_MS) {
    time.advance(Math.min(left, DISTANCE_MS));
    await rest();
  }
}

/** Home has been there, listens, and has come once more. */
async function listening(parts: Parts): Promise<void> {
  const { link, network, visits } = parts;
  link.start();
  await rest();
  await pass(parts, 2 * DISTANCE_MS);
  assert(network.isListening);
  assertEquals(visits(), 2);
}

Deno.test('Home listens after its first visit, and then comes once by itself', async () => {
  await withWake(async (parts) => {
    const { link, network, visits, time } = parts;
    link.start();
    await rest();
    // Not directly after the visit.
    assertEquals([visits(), network.isListening], [1, false]);
    time.advance(DISTANCE_MS - 1);
    await rest();
    assertEquals(network.isListening, false);
    time.advance(1);
    await rest();
    assertEquals([visits(), network.isListening], [0, true]);
    // What happened there while nobody listened. Again not directly after the opening.
    assertEquals(link.status.next, time.now + DISTANCE_MS);
    time.advance(DISTANCE_MS);
    await rest();
    assertEquals(visits(), 1);
    assertEquals(link.status.next, time.now + EVERY_MS);
    await pass(parts, EVERY_MS - 1);
    assertEquals(visits(), 0);
    time.advance(1);
    await rest();
    assertEquals([visits(), network.isListening], [1, true]);
  });
});

Deno.test('a read at the Facade has its answer about a second later', async () => {
  await withWake(async (parts) => {
    await listening(parts);
    const { facade, arrive, visits, time, link } = parts;
    let answer: boolean | null = null;
    void facade.store.catchUps.now().then((isDone) => answer = isDone);
    await arrive();
    await rest();
    assertEquals(link.status.next, time.now + DISTANCE_MS);
    time.advance(DISTANCE_MS - 1);
    await rest();
    assertEquals([visits(), answer], [0, null]);
    time.advance(1);
    await rest();
    assertEquals([visits(), answer], [1, true]);

    // An app reads one calendar after the other. Home is still there for the next ones.
    for (let i = 0; i < 3; i++) {
      time.advance(LINGER_MS - 1);
      await rest();
      const next = facade.store.catchUps.now();
      await arrive();
      await rest();
      assertEquals(await next, true);
    }
    assertEquals([visits(), link.status.checking], [0, true]);
    time.advance(LINGER_MS);
    await rest();
    assertEquals([link.status.checking, link.status.next], [
      false,
      time.now + EVERY_MS,
    ]);
  });
});

Deno.test('the first use of a device at the Facade is known at Home a second later, and later ones ring nothing', async () => {
  await withWake(async (parts) => {
    const { home, facade, arrive, visits, time } = parts;
    time.now = home.clock.time;
    const phone = await newPhone([]);
    await addToHome(home, [], [phone]);
    await manage(home, phone);
    await listening(parts);
    await pass(parts, 10 * DISTANCE_MS);
    visits();
    await login(facade, phone);
    await arrive();
    time.advance(DISTANCE_MS - 1);
    await rest();
    assertEquals([visits(), lastSeen(home, phone)?.known], [0, null]);
    time.advance(1);
    await rest();
    assertEquals([visits(), lastSeen(home, phone)?.known], [
      1,
      facade.clock.time,
    ]);
    const first = facade.clock.time;
    for (const node of [home, facade]) node.clock.tick(EVERY_MS);
    await login(facade, phone);
    await arrive();
    await pass(parts, 10 * DISTANCE_MS);
    assertEquals([visits(), lastSeen(home, phone)?.known], [0, first]);
    await pass(parts, EVERY_MS);
    assertEquals([visits(), lastSeen(home, phone)?.known], [
      1,
      first + EVERY_MS,
    ]);
  });
});

Deno.test('a signal that comes twice, late or never changes nothing but the time', async () => {
  await withWake(async (parts) => {
    await listening(parts);
    const { facade, network, visits, link, arrive } = parts;
    const ask = async () => {
      const before = facade.store.catchUps.asked;
      void facade.store.catchUps.now();
      await rest();
      return () => facade.store.catchUps.isSettled(before);
    };
    let isAnswered = await ask();
    network.queue.push(network.queue[0]);
    await arrive();
    await pass(parts, 5 * DISTANCE_MS);
    assertEquals([visits(), isAnswered()], [1, true]);

    isAnswered = await ask();
    network.queue.length = 0;
    await pass(parts, EVERY_MS - 10 * DISTANCE_MS);
    assertEquals([visits(), isAnswered()], [0, false]);
    await pass(parts, 10 * DISTANCE_MS);
    assertEquals([visits(), isAnswered()], [1, true]);

    // One that arrives after its connection has ended.
    await ask();
    const [late] = network.queue.splice(0);
    network.abandon();
    network.deliver(late);
    await rest();
    assertEquals(link.status.next! > parts.time.now + DISTANCE_MS, true);
  });
});

Deno.test('a visit does not begin directly after a sign of life, but no sign holds it up for long', async () => {
  await withWake(async (parts) => {
    await listening(parts);
    const { time, link, network, visits } = parts;
    await pass(parts, 10 * DISTANCE_MS);
    network.sign();
    void link.checkNow();
    time.advance(DISTANCE_MS - 1);
    await rest();
    assertEquals(visits(), 0);
    time.advance(1);
    await rest();
    assertEquals(visits(), 1);

    await pass(parts, 10 * DISTANCE_MS);
    // A Facade that somebody controls can send as much as it likes.
    network.sign();
    void link.checkNow();
    let waited = 0;
    while (visits() === 0) {
      assert(waited <= 2 * DISTANCE_MS, 'the visit never begins');
      time.advance(100);
      waited += 100;
      network.sign();
      await rest();
    }
  });
});

Deno.test('on a line that loses connections beside another one the signal gives way, and nobody hears of it', async () => {
  const causes: unknown[] = [];
  await withWake(async (parts) => {
    const { link, network, news, time, home, isLost } = parts;
    isLost.beside = true;
    link.start();
    await rest();
    const store = new LinkStore(home.store);
    /** How often a visit was lost in this time. */
    const lost = async (ms: number) => {
      const before = isLost.count;
      await pass(parts, ms);
      return isLost.count - before;
    };
    // The visit after the opening finds out, so that no real change has to.
    assertEquals(await lost(4 * DISTANCE_MS), 1);
    assertEquals(network.isListening, false);
    assertEquals([link.status.up, link.status.inSync], [true, true]);
    // A change goes at once, over a line that has nothing else on it.
    await store.giveUp([newId()]);
    assertEquals(await lost(AWAY_MS[0] - 5 * DISTANCE_MS), 0);
    assertEquals([link.status.inSync, network.isListening], [true, false]);
    assertEquals(news, ['open', 'closed']);

    assertEquals(await lost(10 * DISTANCE_MS), 1);
    assertEquals(news, ['open', 'closed', 'open', 'closed', 'away']);
    // Now it stays away for an hour, and then tries it once more.
    assertEquals(await lost(AWAY_MS[1] - 10 * DISTANCE_MS), 0);
    assertEquals(network.isListening, false);
    assertEquals(await lost(20 * DISTANCE_MS), 1);
    assertEquals(news.filter((one) => one === 'away').length, 1);
    assertEquals(await lost(AWAY_MS[1] - 20 * DISTANCE_MS), 0);

    // The line is good again.
    isLost.beside = false;
    assertEquals(await lost(40 * DISTANCE_MS), 0);
    assert(network.isListening);
    isLost.beside = true;
    void link.checkNow();
    assertEquals(await lost(5 * DISTANCE_MS), 1);
    // It is forgiven, so this is the first time again.
    assertEquals(await lost(AWAY_MS[0]), 1);
    assert(time.now > 2 * AWAY_MS[1]);
  }, ({ cause }) => causes.push(cause));
  assertEquals(causes.filter((cause) => cause !== null), []);
});

Deno.test('whoever waits for a visit that is lost beside the signal gets the one after it', async () => {
  await withWake(async (parts) => {
    await listening(parts);
    const { link, home, time, isLost } = parts;
    await pass(parts, 5 * DISTANCE_MS);
    isLost.beside = true;
    let isChecked = false;
    void link.checkNow().then(() => isChecked = true);
    const read = home.store.catchUps.now();
    await rest();
    assertEquals([isLost.count, isChecked, link.status.checking], [
      1,
      false,
      true,
    ]);
    time.advance(DISTANCE_MS);
    await rest();
    assertEquals(await read, true);
    await pass(parts, 2 * DISTANCE_MS);
    assertEquals([isLost.count, isChecked], [1, true]);
  });
});

Deno.test('a public server that is gone is one failure as before, and nobody listens until it is back', async () => {
  await withWake(async (parts) => {
    await listening(parts);
    const { link, network, failWith, visits, time } = parts;
    failWith('visit', SILENT);
    void link.checkNow();
    await pass(parts, 2 * DISTANCE_MS);
    // With the signal, and at once without it.
    assertEquals(visits(), 2);
    const { cause, up, next } = link.status;
    assertEquals([cause?.end, up, network.isListening], [
      SILENT.message,
      false,
      false,
    ]);
    assert(next! - time.now > 3 * DISTANCE_MS);
    await pass(parts, 10 * 60_000);
    assertEquals(network.isListening, false);
    failWith('visit', null);
    void link.checkNow();
    await pass(parts, 3 * DISTANCE_MS);
    assertEquals([link.status.up, network.isListening], [true, true]);
  });
});

Deno.test('a visit that the Facade refuses says nothing about the signal', async () => {
  await withWake(async (parts) => {
    await listening(parts);
    const { link, network, failWith, visits } = parts;
    failWith('changes', new LinkError('storage_full'));
    void link.checkNow();
    await pass(parts, 2 * DISTANCE_MS);
    assertEquals([visits(), network.isListening], [1, true]);
    assertEquals(link.status.problem, 'facade-full');
  });
});

Deno.test('without the setting there is no connection between two visits', async () => {
  await withHome(async (parts) => {
    const { link, network, visits } = parts;
    link.start();
    await rest();
    await pass(parts, EVERY_MS - 1);
    assertEquals([visits(), network.isListening], [1, false]);
  });
});

Deno.test('the pauses between two lines that do not last grow up to a minute', () => {
  assertEquals([0, 1, 2, 3, 6, 7, 8, 1e6].map(pauseAfter), [
    1000,
    1000,
    2000,
    4000,
    32_000,
    60_000,
    60_000,
    60_000,
  ]);
});

/** A signal of its own, whose lines the test opens and ends. */
async function withSignal(
  work: (parts: {
    signal: WakeSignal;
    time: SimTime;
    /** The present line. */
    line: () => { on: WakeEvents; end: (error: unknown) => void };
    /** How many were begun. */
    begun: () => number;
    pass: (ms: number) => Promise<void>;
  }) => Promise<void>,
  watching: Pick<WakeSignalOptions, 'onNews' | 'report'> = {},
): Promise<void> {
  const time = new SimTime(0);
  const lines: { on: WakeEvents; end: (error: unknown) => void }[] = [];
  const signal = new WakeSignal({
    transport: {
      wake: (on, stop) =>
        new Promise((_, end) => {
          lines.push({ on, end });
          stop.addEventListener('abort', () => end(SILENT), { once: true });
        }),
    },
    timing: time.timing,
    on: { opened: () => {}, passed: () => {}, woken: () => {} },
    ...watching,
  });
  try {
    await work({
      signal,
      time,
      line: () => lines.at(-1)!,
      begun: () => lines.length,
      pass: async (ms) => {
        time.advance(ms);
        await idle();
      },
    });
  } finally {
    await signal.close();
  }
}

Deno.test('a line that breaks is made again, sooner when the one before has lasted', async () => {
  await withSignal(async ({ signal, line, begun, pass }) => {
    await pass(LONGEST_PAUSE_MS);
    assertEquals(begun(), 0, 'no visit was good yet');
    signal.allow();
    await pass(DISTANCE_MS);
    assertEquals([begun(), signal.isBeside], [1, true]);
    for (const [i, pause] of [1000, 2000, 4000].entries()) {
      line().on.opened();
      line().end(SILENT);
      await idle();
      assertEquals(signal.isBeside, false);
      await pass(pause - 1);
      assertEquals(begun(), i + 1);
      await pass(1);
      assertEquals(begun(), i + 2);
    }
    line().on.opened();
    await pass(LONGEST_PAUSE_MS);
    line().end(SILENT);
    await idle();
    await pass(1000);
    assertEquals(begun(), 5);
  });
});

Deno.test('while a visit goes on nothing new begins, and what is there stays', async () => {
  await withSignal(async ({ signal, line, begun, pass }) => {
    signal.allow();
    await pass(DISTANCE_MS);
    line().on.opened();
    signal.hold();
    assertEquals(signal.isBeside, true);
    line().end(SILENT);
    await idle();
    await pass(10 * LONGEST_PAUSE_MS);
    assertEquals(begun(), 1);
    signal.allow();
    await pass(DISTANCE_MS - 1);
    assertEquals(begun(), 1);
    await pass(1);
    assertEquals(begun(), 2);
  });
});

Deno.test('a Facade that refuses the signal is not asked again for an hour', async () => {
  await withSignal(async ({ signal, line, begun, pass }) => {
    signal.allow();
    await pass(DISTANCE_MS);
    line().end(new LinkError('bad_request'));
    await idle();
    await pass(AWAY_MS[1] - 1);
    assertEquals(begun(), 1);
    await pass(1);
    assertEquals(begun(), 2);
  });
});

Deno.test('only a visit that began beside the signal shows that the line carries both', async () => {
  await withSignal(async ({ signal, line, begun, pass }) => {
    const lose = async () => {
      await signal.giveWay();
      signal.stayAway();
    };
    signal.allow();
    await pass(DISTANCE_MS);
    line().on.opened();
    await lose();
    await pass(AWAY_MS[0]);
    assertEquals(begun(), 2);
    // The visit begins while the connection is still being made.
    signal.hold();
    line().on.opened();
    signal.noteGood();
    signal.allow();
    await lose();
    await pass(AWAY_MS[1] - 1);
    assertEquals(begun(), 2);
    await pass(1);
    assertEquals(begun(), 3);
    line().on.opened();
    signal.hold();
    signal.noteGood();
    signal.allow();
    await lose();
    await pass(AWAY_MS[0]);
    assertEquals(begun(), 4);
  });
});

Deno.test('whoever watches the signal cannot stop it', async () => {
  const told: string[] = [];
  const reports: unknown[] = [];
  const failure = new Error('the log is full');
  await withSignal(async ({ signal, line, begun, pass }) => {
    signal.allow();
    await pass(DISTANCE_MS);
    line().on.opened();
    line().end(SILENT);
    await idle();
    await pass(1000);
    assertEquals([begun(), signal.isBeside], [2, true]);
    line().on.opened();
    await signal.giveWay();
    for (const _ of AWAY_MS) signal.stayAway();
    await pass(AWAY_MS[1]);
    assertEquals([begun(), signal.isBeside], [3, true]);
  }, {
    onNews: ({ state }) => {
      told.push(state);
      throw failure;
    },
    report: (error) => reports.push(error),
  });
  assertEquals(told, ['open', 'closed', 'open', 'closed', 'away']);
  assertEquals(reports, told.map(() => failure));
});
