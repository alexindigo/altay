// What Home does when the Facade refuses, disappears or answers nonsense, on a clock that the test moves.
import { assert, assertEquals } from '@std/assert';
import { DISTANCE_MS } from '#altay/link/timing.ts';
import { EVERY_MS, GATHER_MS, HomeLink, LINGER_MS } from '#altay/link/home.ts';
import { newId } from '#altay/crypto/ids.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { StorageFullError } from '#altay/store/store.ts';
import { USE_STEP_MS } from '#altay/store/last-use.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import {
  addToHome,
  lastSeen,
  login,
  manage,
  newPhone,
  type Phone,
} from '../store/setup.ts';
import { idle } from './idle.ts';
import { type Parts, rest, withHome } from './with-home.ts';

/** After a visit that has just ended, a change goes as soon as it may. */
const SOON_MS = Math.max(GATHER_MS, DISTANCE_MS);

Deno.test('a read that asks the Facade does not wait for a write at Home', async () => {
  await withHome(async ({ home, link, time }) => {
    link.start();
    await rest();
    assert(link.status.inSync);
    time.advance(DISTANCE_MS);
    const end = Promise.withResolvers<void>();
    const writing = home.store.write(() => end.promise);
    let hasCaughtUp = false;
    const reading = home.store.catchUps.now()
      .then((done) => hasCaughtUp = done);
    try {
      await rest();
      assertEquals(hasCaughtUp, true);
    } finally {
      end.resolve();
      await writing;
      await reading;
    }
  });
});

Deno.test('it is known when Home has tried for the first time', async () => {
  const isSettled = async (promise: Promise<void>) => {
    let settled = false;
    void promise.then(() => settled = true);
    await rest();
    return settled;
  };
  await withHome(async ({ link, failWith }) => {
    const answer = Promise.withResolvers<never>();
    failWith('hello', answer.promise);
    link.start();
    assertEquals(await isSettled(link.tried()), false);
    answer.reject(new LinkFailure('unreachable'));
    assertEquals(await isSettled(link.tried()), true);
  });
  for (const error of [null, new LinkFailure('unreachable')]) {
    await withHome(async ({ link, failWith }) => {
      failWith('hello', error);
      link.start();
      assertEquals(await isSettled(link.tried()), true);
      assertEquals(link.status.up, error === null);
    });
  }
  await withHome(async ({ link }) => {
    link.start();
    await link.close();
    assertEquals(await isSettled(link.tried()), true);
  });
});

Deno.test('a link that takes the place of another one goes on with what it knew, but not with its problem', async () => {
  await withHome(async ({ link, home, time, failWith }) => {
    link.start();
    await rest();
    failWith('changes', new LinkFailure('wrong_peer'));
    failWith('hello', new LinkFailure('wrong_peer'));
    time.advance(EVERY_MS);
    await rest();
    const { since, lastExchange, problem } = link.status;
    assert(lastExchange !== null);
    assertEquals(problem, 'wrong-server');
    await link.close();
    const next = new HomeLink({
      store: new LinkStore(home.store),
      transport: { visit: () => new Promise(() => {}) },
      past: { ...link.past, hadFalseMarks: true },
    });
    assertEquals(next.status.since, since);
    assertEquals(next.status.lastExchange, lastExchange);
    assertEquals(next.status.problem, 'false-marks');
    assertEquals(link.past.hadFalseMarks, false);
  });
});

Deno.test('Home connects, exchanges everything and says so', async () => {
  await withHome(async ({ link, calls }) => {
    link.start();
    await rest();
    const all = calls();
    assertEquals(all.slice(0, 4), ['hello', 'all', 'merge', 'resume']);
    const { up, inSync, problem, stopped } = link.status;
    assertEquals({ up, inSync, problem, stopped }, {
      up: true,
      inSync: true,
      problem: null,
      stopped: false,
    });
  });
});

Deno.test('the pauses grow while the Facade is away, and nobody waits for it', async () => {
  await withHome(async ({ home, link, time, calls, failWith }) => {
    failWith('hello', new LinkFailure('unreachable'));
    link.start();
    await rest();
    const tries = [calls().length];
    for (const ms of [4999, 1, 14_999, 1, 59_999, 1, EVERY_MS - 1, 1]) {
      time.advance(ms);
      await rest();
      tries.push(calls().length);
    }
    assertEquals(tries, [1, 0, 1, 0, 1, 0, 1, 0, 1]);
    assertEquals(await home.store.catchUps.now(), false);
    failWith('hello', null);
    time.advance(DISTANCE_MS);
    void link.checkNow();
    await rest();
    assertEquals(link.status.up, true);
  });
});

Deno.test('a refusal stops the link until the admin acts', async () => {
  const cases = [
    ['unauthorized', 'refused'],
    ['version_unsupported', 'version'],
    ['bad_request', 'failed'],
  ] as const;
  for (const [code, problem] of cases) {
    await withHome(async ({ link, time, calls, failWith }) => {
      failWith('hello', new LinkError(code));
      link.start();
      await rest();
      calls();
      time.advance(1e9);
      await rest();
      assertEquals(calls(), [], code);
      assertEquals([link.status.stopped, link.status.problem], [true, problem]);
      failWith('hello', new LinkFailure('unreachable'));
      time.advance(DISTANCE_MS);
      void link.checkNow();
      await rest();
      assertEquals([link.status.stopped, link.status.problem], [false, null]);
      failWith('hello', null);
      time.advance(DISTANCE_MS);
      void link.checkNow();
      await rest();
      assertEquals(link.status.up, true);
    });
  }
});

Deno.test('a full disk is tried again after a minute', async () => {
  const cases = [
    ['merge', new LinkError('storage_full'), 'facade-full'],
    ['all', new StorageFullError(), 'home-full'],
  ] as const;
  for (const [name, error, problem] of cases) {
    await withHome(async ({ link, time, calls, failWith }) => {
      failWith(name, error);
      link.start();
      await rest();
      calls();
      assertEquals([link.status.up, link.status.problem], [false, problem]);
      time.advance(59_999);
      await rest();
      assertEquals(calls(), []);
      failWith(name, null);
      time.advance(1);
      await rest();
      assertEquals([link.status.up, link.status.problem], [true, null]);
    });
  }
});

Deno.test('a Facade that ends every session is not asked without a pause', async () => {
  await withHome(async ({ link, calls, failWith }) => {
    failWith('all', new LinkError('hello_needed'));
    link.start();
    await rest();
    assertEquals(calls(), ['hello', 'all', 'hello', 'all']);
    assertEquals(link.status.problem, null);
  });
});

Deno.test('one direction that always fails is tried with growing pauses', async () => {
  const cases = [
    [new LinkError('internal'), 'failed'],
    [new LinkError('wrong_cut'), 'failed'],
    // The Facade names a position whose entries are gone: only `hello` can help.
    [new LinkError('wrong_cut', null), null],
  ] as const;
  for (const [error, problem] of cases) {
    await withHome(async ({ home, link, time, calls, failWith }) => {
      link.start();
      await rest();
      calls();
      failWith('push', error);
      await new LinkStore(home.store).giveUp([newId()]); // something to push
      await rest();
      let hellos = 0;
      for (let i = 0; i < 300; i++) {
        time.advance(1000);
        await idle();
        await idle();
        await idle();
        hellos += calls().filter((name) => name === 'hello').length;
      }
      assertEquals(hellos >= 3 && hellos < 9, true, `${hellos} in 5 minutes`);
      assertEquals(link.status.problem, problem);
      failWith('push', null);
      time.advance(DISTANCE_MS);
      void link.checkNow();
      await rest();
      assertEquals([link.status.inSync, link.status.problem], [true, null]);
    });
  }
});

Deno.test('while something waits to be pushed, Home does not say that all is in sync', async () => {
  const seen: boolean[] = [];
  await withHome(async ({ home, link, time, failWith }) => {
    link.start();
    await rest();
    assertEquals(link.status.inSync, true);
    const answer = Promise.withResolvers<never>(); // none yet
    failWith('push', answer.promise);
    seen.length = 0;
    await new LinkStore(home.store).giveUp([newId()]);
    time.advance(SOON_MS);
    await rest();
    const now = [link.status.inSync, seen.includes(true)];
    answer.reject(new LinkFailure('unreachable'));
    await rest();
    assertEquals(now, [false, false]);
  }, ({ inSync }) => seen.push(inSync));
});

Deno.test('a question of the Facade has its answer in the next visit, also when Home has nothing new', async () => {
  await withHome(async ({ facade, link, calls, time }) => {
    link.start();
    await rest();
    const { catchUps } = facade.store;
    const before = catchUps.asked;
    assertEquals(await catchUps.now(), false);
    calls();
    time.advance(EVERY_MS);
    await rest();
    assertEquals(calls(), ['changes', 'push']);
    assertEquals(catchUps.isSettled(before), true);
    time.advance(EVERY_MS);
    await rest();
    assertEquals(calls(), ['changes']);
  });
});

Deno.test('a retry from within the news about a stop is not lost', async () => {
  await withHome(async ({ link, time, failWith }) => {
    failWith('hello', new LinkError('unauthorized'));
    acting = () => {
      acting = null;
      failWith('hello', null);
      void link.checkNow();
    };
    link.start();
    await rest();
    time.advance(DISTANCE_MS);
    await rest();
    assertEquals([link.status.stopped, link.status.up], [false, true]);
  }, ({ stopped }) => {
    if (stopped) acting?.();
  });
});
let acting: (() => void) | null = null;

Deno.test('the link goes on when nobody can be told about it', async () => {
  const error = new Error('status');
  await withHome(async ({ link, reports }) => {
    link.start();
    await rest();
    assertEquals(link.status.inSync, true);
    assertEquals(reports.length > 0 && reports.every((e) => e === error), true);
  }, () => {
    throw error;
  });
});

Deno.test('false marks of a Facade are a problem until a full exchange without them', async () => {
  await withHome(async ({ home, facade, link, time, calls, failWith }) => {
    await facade.sql(
      "INSERT INTO cleared VALUES (?, ?, 'AAAAAAAAAAAA')",
      `${newId()}.7`,
      newId(),
    );
    link.start();
    await rest();
    const state = () => {
      const { up, inSync, stopped, problem } = link.status;
      return { up, inSync, stopped, problem };
    };
    /** Ends the session with a push that does not arrive. */
    const disconnect = async () => {
      failWith('push', new LinkFailure('unreachable'));
      await new LinkStore(home.store).giveUp([newId()]);
      time.advance(SOON_MS);
      await rest();
      assertEquals(link.status.up, false);
      failWith('push', null);
    };
    const works = { up: true, inSync: true, stopped: false };
    assertEquals(state(), { ...works, problem: 'false-marks' });
    await disconnect();
    assertEquals(link.status.problem, 'false-marks');
    time.advance(DISTANCE_MS);
    void link.checkNow();
    await rest();
    assertEquals(state(), { ...works, problem: 'false-marks' });

    await disconnect();
    await facade.sql('DELETE FROM cleared');
    await facade.sql('UPDATE node SET filled = 0');
    calls();
    time.advance(DISTANCE_MS);
    void link.checkNow();
    await rest();
    assertEquals(calls().includes('merge'), true);
    assertEquals(state(), { ...works, problem: null });
  });
});

Deno.test('hello alone does not make the link up again after a failure', async () => {
  const seen: { up: boolean; at: number }[] = [];
  let now = () => 0;
  await withHome(async ({ link, time, calls, failWith }) => {
    now = () => time.now;
    link.start();
    await rest();
    const error = new LinkFailure('unreachable', 'silent');
    failWith('changes', error);
    time.advance(EVERY_MS);
    await rest();
    const from = time.now;
    calls();
    for (let i = 0; i < 7; i++) {
      time.advance(EVERY_MS);
      await rest();
    }
    assertEquals(calls().filter((name) => name === 'hello').length, 7);
    assertEquals([link.status.up, link.status.since], [false, from]);
    assertEquals(link.status.cause, {
      call: 'changes',
      waited: 0,
      end: error.message,
    });
    failWith('changes', null);
    time.advance(EVERY_MS);
    await rest();
    assertEquals([link.status.up, link.status.cause], [true, null]);
    const changes = seen.filter((one, i) => one.up !== seen[i - 1]?.up);
    assertEquals(changes, [
      { up: false, at: 0 },
      { up: true, at: 0 },
      { up: false, at: from },
      { up: true, at: time.now },
    ]);
  }, ({ up }) => seen.push({ up, at: now() }));
});

Deno.test('the status says which call failed, how long it waited and how it ended', async () => {
  const cases = [
    ['hello', new LinkFailure('unreachable', 'no_answer'), 'hello'],
    ['hello', new LinkError('internal'), 'hello'],
    // On the way, before any call.
    ['visit', new LinkFailure('unreachable', 'silent'), 'connect'],
    ['visit', new LinkFailure('wrong_peer'), 'connect'],
  ] as const;
  for (const [name, error, call] of cases) {
    await withHome(async ({ link, time, failWith }) => {
      const answer = Promise.withResolvers<never>();
      failWith(name, answer.promise);
      link.start();
      await rest();
      assertEquals(link.status.cause, null);
      time.advance(12_000);
      answer.reject(error);
      await rest();
      const expected = { call, waited: 12_000, end: error.message };
      assertEquals(link.status.cause, expected);
    });
  }
  // No call failed, but something at Home.
  await withHome(async ({ home, link }) => {
    await home.sql(
      `CREATE TRIGGER no BEFORE UPDATE ON node BEGIN SELECT RAISE(ABORT, 'secret'); END`,
    );
    link.start();
    await rest();
    assertEquals(link.status.cause, {
      call: null,
      waited: 0,
      end: 'something failed at Home itself',
    });
  });
});

Deno.test('Home checks in every 5 minutes, and between two visits there is nothing', async () => {
  await withHome(async ({ link, time, visits, calls }) => {
    link.start();
    await rest();
    assertEquals(visits(), 1);
    calls();
    for (let i = 0; i < 3; i++) {
      const { next, checking, up, inSync } = link.status;
      assertEquals({ next, checking, up, inSync }, {
        next: time.now + EVERY_MS,
        checking: false,
        up: true,
        inSync: true,
      });
      time.advance(EVERY_MS - 1);
      await rest();
      assertEquals(visits(), 0);
      time.advance(1);
      await rest();
      // The session is still there, so it does not say hello again.
      assertEquals([visits(), calls()], [1, ['changes']]);
      assertEquals(link.status.lastExchange, time.now);
    }
  });
});

Deno.test('what changes at Home within a second goes in one visit, and soon', async () => {
  await withHome(async ({ home, link, time, calls, visits }) => {
    link.start();
    await rest();
    visits();
    calls();
    const store = new LinkStore(home.store);
    await store.giveUp([newId()]);
    const { waitingSince, inSync, next } = link.status;
    assertEquals([waitingSince, inSync, next], [0, false, SOON_MS]);
    time.advance(SOON_MS - 1);
    await store.giveUp([newId()]);
    await rest();
    assertEquals(visits(), 0);
    time.advance(1);
    await rest();
    assertEquals(calls(), ['changes', 'push']);
    assertEquals([link.status.waitingSince, link.status.inSync], [null, true]);
  });
});

Deno.test('whoever asks for a visit gets one that begins after they asked, and never a second one beside another', async () => {
  await withHome(async ({ link, time, visits, failWith }) => {
    link.start();
    await rest();
    visits();
    time.advance(DISTANCE_MS);
    const slow = Promise.withResolvers<never>();
    failWith('visit', slow.promise);
    let first = false, second = false;
    void link.checkNow().then(() => first = true);
    await rest();
    void link.checkNow().then(() => second = true);
    await rest();
    assertEquals([visits(), first, second], [1, false, false]);
    failWith('visit', null);
    slow.reject(new LinkFailure('unreachable'));
    await rest();
    // Not directly after the one before.
    assertEquals([visits(), first, second], [0, true, false]);
    time.advance(DISTANCE_MS);
    await rest();
    assertEquals([visits(), first, second], [1, true, true]);
    assertEquals(link.status.up, true);
  });
});

Deno.test('a read makes Home check in at once, also one that comes during a visit', async () => {
  await withHome(async ({ home, link, time, calls, failWith }) => {
    link.start();
    await rest();
    calls();
    time.advance(DISTANCE_MS);
    assertEquals(await home.store.catchUps.now(), true);
    await rest();
    assertEquals(calls(), ['changes']);
    time.advance(DISTANCE_MS);
    const slow = Promise.withResolvers<never>();
    failWith('changes', slow.promise);
    const first = home.store.catchUps.now();
    await rest();
    const second = home.store.catchUps.now();
    failWith('changes', null);
    slow.reject(new LinkError('hello_needed'));
    assertEquals([await first, await second], [true, true]);
    // The same visit goes on: one connection.
    assertEquals(calls().slice(0, 3), ['changes', 'hello', 'changes']);
  });
});

Deno.test('reads one after the other are answered in one visit, which ends when no more come', async () => {
  await withHome(async ({ home, link, time, visits, calls }) => {
    link.start();
    await rest();
    visits();
    calls();
    time.advance(DISTANCE_MS);
    for (let i = 0; i < 6; i++) {
      assertEquals(await home.store.catchUps.now(), true);
      time.advance(LINGER_MS - 1);
      await rest();
      assertEquals(link.status.checking, true);
    }
    assertEquals([visits(), calls()], [1, Array(6).fill('changes')]);
    time.advance(1);
    await rest();
    assertEquals([link.status.checking, calls()], [false, []]);
    // Nobody waits for more after a visit that no read has asked for.
    time.advance(DISTANCE_MS);
    void link.checkNow();
    await rest();
    assertEquals([visits(), link.status.checking], [1, false]);
  });
});

Deno.test('while the Facade is out of reach no read waits, but it makes Home try again soon', async () => {
  await withHome(async ({ home, link, time, visits, failWith }) => {
    link.start();
    await rest();
    failWith('visit', new LinkFailure('unreachable'));
    for (let i = 0; i < 5; i++) {
      time.advance(EVERY_MS);
      await rest();
    }
    visits();
    failWith('visit', null);
    assertEquals(await home.store.catchUps.now(), false);
    assertEquals(visits(), 0);
    time.advance(5000);
    await rest();
    assertEquals(visits(), 1);
    time.advance(DISTANCE_MS);
    assertEquals(await home.store.catchUps.now(), true);
  });
});

Deno.test('what the errand needs brings the next visit forward, and its failure is one of the visit', async () => {
  let answer: () => Promise<number | null> = () => Promise.resolve(2000);
  await withHome(
    async ({ link, time, visits }) => {
      link.start();
      await rest();
      assertEquals(link.status.next, time.now + 2000);
      visits();
      time.advance(2000);
      answer = () => Promise.resolve(null);
      await rest();
      assertEquals([visits(), link.status.next], [1, time.now + EVERY_MS]);
      answer = () => Promise.reject(new LinkFailure('unreachable'));
      time.advance(EVERY_MS);
      await rest();
      assertEquals([link.status.up, link.status.next], [
        false,
        time.now + 5000,
      ]);
    },
    undefined,
    () => answer(),
  );
});

Deno.test('while the clock of the Facade is wrong, Home looks at it again every hour', async () => {
  // The Facade of these tests has the real time, and Home begins at 0.
  await withHome(async ({ link, time, calls }) => {
    link.start();
    await rest();
    calls();
    const hellos: number[] = [];
    for (let i = 1; i <= 26; i++) {
      time.advance(EVERY_MS);
      await rest();
      if (calls().includes('hello')) hellos.push(i);
    }
    assertEquals(hellos, [13, 26]);
  });
});

Deno.test('a visit that somebody asks for during another one does not begin directly after it', async () => {
  await withHome(async ({ link, time, visits, failWith }) => {
    link.start();
    await rest();
    time.advance(DISTANCE_MS);
    const slow = Promise.withResolvers<never>();
    failWith('changes', slow.promise);
    void link.checkNow();
    await rest();
    time.advance(10 * DISTANCE_MS);
    void link.checkNow();
    failWith('changes', null);
    // The visit begins again at `hello`, and is a good one.
    slow.reject(new LinkError('hello_needed'));
    visits();
    await rest();
    assertEquals([visits(), link.status.up], [0, true]);
    assertEquals(link.status.next, time.now + DISTANCE_MS);
    time.advance(DISTANCE_MS);
    await rest();
    assertEquals(visits(), 1);
  });
});

Deno.test('a clock that is put back or forward does not change when Home checks in', async () => {
  for (const jump of [-3_600_000, 3_600_000]) {
    await withHome(async ({ home, link, time, visits }) => {
      link.start();
      await rest();
      visits();
      time.jump(jump);
      time.advance(DISTANCE_MS);
      void link.checkNow();
      await rest();
      assertEquals(visits(), 1);
      time.jump(jump);
      await new LinkStore(home.store).giveUp([newId()]);
      time.advance(SOON_MS);
      await rest();
      assertEquals(visits(), 1);
      // What people see is the time of the clock.
      assertEquals(link.status.next, time.now + EVERY_MS);
      assertEquals(link.status.lastExchange, time.now);
      time.jump(jump);
      assertEquals(link.status.next, time.now + EVERY_MS);
      time.advance(EVERY_MS - 1);
      await rest();
      assertEquals(visits(), 0);
      time.advance(1);
      await rest();
      assertEquals(visits(), 1);
    });
  }
});

Deno.test('when Home begins another run between two visits, the next one begins with hello', async () => {
  await withHome(async ({ home, link, time, calls }) => {
    link.start();
    await rest();
    calls();
    await home.store.write(() => Promise.resolve(home.store.beginRun()));
    time.advance(EVERY_MS);
    await rest();
    assertEquals(calls()[0], 'hello');
    assertEquals([link.status.up, link.status.inSync], [true, true]);
    time.advance(EVERY_MS);
    await rest();
    assertEquals(calls(), ['changes']);
  });
});

Deno.test('a push that the Facade refuses again and again is the call that failed', async () => {
  await withHome(async ({ home, link, time, failWith }) => {
    link.start();
    await rest();
    const answer = Promise.withResolvers<never>();
    failWith('push', answer.promise);
    await new LinkStore(home.store).giveUp([newId()]);
    time.advance(SOON_MS);
    await rest();
    time.advance(7000);
    answer.reject(new LinkError('wrong_cut'));
    await rest();
    const { call, waited, end } = link.status.cause!;
    assertEquals([call, waited], ['push', 7000]);
    assertEquals(end, new LinkFailure('bad_answer').message);
  });
});

/** A phone that comes to the Facade with the first visit, and was never used. All clocks say the same from now on. */
async function newDevice({ home, time }: Parts): Promise<Phone> {
  time.now = home.clock.time;
  const phone = await newPhone([]);
  await addToHome(home, [], [phone]);
  await manage(home, phone);
  return phone;
}

Deno.test('Home hears with each visit who uses the Facade, and it changes nothing else', async () => {
  await withHome(async (parts) => {
    const { home, facade, link, time, calls, network, arrive } = parts;
    const phone = await newDevice(parts);
    const store = new LinkStore(home.store);
    const known = () => lastSeen(home, phone)?.known;
    const visit = async () => {
      time.advance(EVERY_MS);
      await rest();
    };
    link.start();
    await rest();
    const begin = facade.clock.time;
    await login(facade, phone);
    const [head, processed] = [store.head(), store.processed()];
    await visit();
    assertEquals(lastSeen(home, phone), { known: begin, onDisk: begin });

    facade.clock.tick(EVERY_MS);
    home.clock.tick(EVERY_MS);
    await login(facade, phone);
    assertEquals(known(), begin);
    calls();
    // The answer is lost. The next visit says it again.
    void link.checkNow();
    await idle();
    while (network.queue.some(({ to }) => to === 'facade')) {
      network.deliver(network.take(0)!);
      await idle();
    }
    network.queue.length = 0;
    network.abandon();
    await rest();
    await visit();
    await arrive();
    assertEquals(known(), begin + EVERY_MS);
    // It is only in memory, and needs no call of its own.
    assertEquals(lastSeen(home, phone)?.onDisk, begin);
    calls();
    facade.clock.tick(USE_STEP_MS);
    home.clock.tick(USE_STEP_MS);
    await login(facade, phone);
    await visit();
    assertEquals(known(), begin + EVERY_MS + USE_STEP_MS);
    assertEquals(calls(), ['changes']);
    assertEquals([store.head(), store.processed()], [head, processed]);
    assertEquals(link.status.up, true);
  });
});

Deno.test('a clock of the Facade that is wrong does not make the times wrong', async () => {
  for (const wrong of [-3, 3, 50 * USE_STEP_MS, -50 * USE_STEP_MS]) {
    // From the start, or long after the last hello, when Home does not know of it.
    for (const isLater of [false, true]) {
      await withHome(async (parts) => {
        const { home, facade, link, time } = parts;
        const phone = await newDevice(parts);
        const begin = home.clock.time;
        if (!isLater) facade.clock.time += wrong;
        link.start();
        await rest();
        assertEquals(link.status.clockDifference, isLater ? 0 : wrong);
        if (isLater) facade.clock.time += wrong;
        await login(facade, phone);
        time.advance(EVERY_MS);
        for (const node of [home, facade]) node.clock.tick(EVERY_MS);
        await rest();
        const at = lastSeen(home, phone)!.known!;
        assert(Math.abs(at - begin) <= USE_STEP_MS, `${wrong}`);
        assertEquals(at % USE_STEP_MS, 0);
      });
    }
  }
});

Deno.test('a Home that was restored, and one that has lost its memory, hear of all uses again', async () => {
  await withHome(async (parts) => {
    const { home, facade, link, time, failWith } = parts;
    const phone = await newDevice(parts);
    link.start();
    await rest();
    await login(facade, phone);
    time.advance(EVERY_MS);
    await rest();
    const { known } = lastSeen(home, phone)!;
    assert(known !== null);
    // As in a backup from before the phone was used.
    await home.sql('UPDATE device_details SET seen = NULL');
    assertEquals(lastSeen(home, phone)?.known, null);
    failWith('visit', new LinkFailure('unreachable'));
    time.advance(EVERY_MS);
    await rest();
    failWith('visit', null);
    time.advance(EVERY_MS);
    await rest();
    assertEquals(lastSeen(home, phone), { known, onDisk: known });
  });
});

Deno.test('while the disk of Home is full, a first use at the Facade is no failure, and is noted later', async () => {
  let isFull = false;
  const reserve: Reserve = {
    refill: () => !isFull,
    release: () => false,
    hasRoom: () => !isFull,
  };
  await withHome(
    async (parts) => {
      const { home, facade, link, time, reports } = parts;
      const phone = await newDevice(parts);
      link.start();
      await rest();
      await login(facade, phone);
      isFull = true;
      time.advance(EVERY_MS);
      await rest();
      assertEquals([link.status.up, lastSeen(home, phone)?.known], [
        true,
        null,
      ]);
      isFull = false;
      time.advance(EVERY_MS);
      await rest();
      assert(lastSeen(home, phone)?.known != null);
      assertEquals(reports, []);
    },
    undefined,
    undefined,
    false,
    reserve,
  );
});
