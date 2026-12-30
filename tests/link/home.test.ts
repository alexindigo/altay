// What Home does when the Facade refuses, disappears or answers nonsense, on a clock that the test moves.
import { assert, assertEquals } from '@std/assert';
import type { State } from '#altay/contract/revision.ts';
import {
  HomeLink,
  type LinkStatus,
  type LinkTransport,
} from '#altay/link/home.ts';
import { newId } from '#altay/crypto/ids.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import { StoredPairing } from '#altay/store/link/keep.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { FacadeLink } from '#altay/link/facade.ts';
import { StorageFullError } from '#altay/store/store.ts';
import { TestNode } from '../store/setup.ts';
import { idle } from './idle.ts';
import { SimNetwork, SimTime } from './network.ts';

const PEER = { url: 'https://facade:1', pin: 'pin', node: 'a'.repeat(26) };

type Parts = {
  home: TestNode;
  facade: TestNode;
  link: HomeLink;
  time: SimTime;
  /** The names of the calls so far. Reading forgets them. */
  calls: () => string[];
  /** Makes the next calls of this name fail. */
  failWith: (name: string, error: unknown) => void;
  reports: unknown[];
  /** Also what was sent long after it was asked for. */
  arrive: () => Promise<void>;
};

async function withHome(
  work: (parts: Parts) => Promise<void>,
  onStatus?: (status: LinkStatus, link: HomeLink) => void,
): Promise<void> {
  await using home = new TestNode({ catchUpLimit: 1e9 });
  await using facade = new TestNode({ role: 'facade', catchUpLimit: 1e9 });
  const time = new SimTime(0);
  new StoredPairing(facade.store).write({
    secret: null,
    peer: { pin: 'pin', node: PEER.node },
  });
  const store = new LinkStore(home.store);
  await store.pair(PEER);
  const other = new FacadeLink(new LinkStore(facade.store), time.timing);
  const network = new SimNetwork({
    isInvalid: () => false,
    lieInHello: (answer) => answer,
    lieInAll: () => {},
    lieInChanges: () => {},
    note: () => {},
  });
  network.connectFacade(other.handlers);
  network.up = true;
  const inner = network.transport();
  const calls: string[] = [];
  const failures = new Map<string, unknown>();
  const arrive = async () => {
    while (network.queue.length > 0) {
      network.deliver(network.take(0)!);
      await idle();
    }
  };
  /** Everything arrives at once. */
  const deliver = <T>(name: string, send: () => Promise<T>): Promise<T> => {
    calls.push(name);
    const error = failures.get(name);
    if (error instanceof Promise) return error;
    if (error) return Promise.reject(error);
    const answer = send();
    void arrive();
    return answer;
  };
  const transport: LinkTransport = {
    hello: (state: State, signal) =>
      deliver('hello', () => inner.hello(state, signal)),
    call: (name, request, signal) =>
      deliver(name, () => inner.call(name, request, signal)),
  };
  const reports: unknown[] = [];
  const link: HomeLink = new HomeLink({
    onStatus: (status) => onStatus?.(status, link),
    store,
    transport,
    timing: time.timing,
    report: (error) => reports.push(error),
  });
  try {
    await work({
      home,
      facade,
      link,
      time,
      reports,
      arrive,
      calls: () => calls.splice(0),
      failWith: (name, error) =>
        error === null ? failures.delete(name) : failures.set(name, error),
    });
  } finally {
    network.abandon();
    await link.close();
    other.close();
  }
}

/** Enough for a whole exchange. */
async function rest(): Promise<void> {
  for (let i = 0; i < 30; i++) await idle();
}

Deno.test('a read that asks the Facade does not wait for a write at Home', async () => {
  await withHome(async ({ home, link }) => {
    link.start();
    await rest();
    assert(link.status.inSync);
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
  await withHome(async ({ link, home, time, arrive, failWith }) => {
    link.start();
    await rest();
    failWith('changes', new LinkFailure('wrong_peer'));
    failWith('hello', new LinkFailure('wrong_peer'));
    time.advance(30_000); // The end of the long poll.
    await rest();
    await arrive();
    await rest();
    const { since, lastExchange, problem } = link.status;
    assert(lastExchange !== null);
    assertEquals(problem, 'wrong-server');
    await link.close();
    const next = new HomeLink({
      store: new LinkStore(home.store),
      transport: {
        hello: () => new Promise(() => {}),
        call: () => new Promise(() => {}),
      },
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
    for (const ms of [999, 1, 1999, 1, 3999, 1]) {
      time.advance(ms);
      await rest();
      tries.push(calls().length);
    }
    assertEquals(tries, [1, 0, 1, 0, 1, 0, 1]);
    assertEquals(await home.store.catchUps.now(), false);
    failWith('hello', null);
    link.retry();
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
      link.retry();
      await rest();
      assertEquals([link.status.stopped, link.status.problem], [false, null]);
      failWith('hello', null);
      link.retry();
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
      assertEquals(hellos > 3 && hellos < 15, true, `${hellos} in 5 minutes`);
      assertEquals(link.status.problem, problem);
      failWith('push', null);
      link.retry();
      await rest();
      assertEquals([link.status.inSync, link.status.problem], [true, null]);
    });
  }
});

Deno.test('while something waits to be pushed, Home does not say that all is in sync', async () => {
  const seen: boolean[] = [];
  await withHome(async ({ home, link, failWith }) => {
    link.start();
    await rest();
    assertEquals(link.status.inSync, true);
    const answer = Promise.withResolvers<never>(); // none yet
    failWith('push', answer.promise);
    seen.length = 0;
    await new LinkStore(home.store).giveUp([newId()]);
    const now = [link.status.inSync, [...seen]];
    answer.reject(new LinkFailure('unreachable'));
    await rest();
    assertEquals(now, [false, [false]]);
  }, ({ inSync }) => seen.push(inSync));
});

Deno.test('while the Facade waits for an answer, Home does not say that all is in sync', async () => {
  const seen: boolean[] = [];
  await withHome(async ({ facade, link, failWith, arrive }) => {
    link.start();
    await rest();
    assertEquals(link.status.inSync, true);
    const answer = Promise.withResolvers<never>(); // none yet
    failWith('push', answer.promise);
    seen.length = 0;
    const asking = facade.store.catchUps.now();
    await idle();
    await arrive();
    await rest();
    const now = [link.status.inSync, seen.includes(true)];
    answer.reject(new LinkFailure('unreachable'));
    await rest();
    failWith('push', null);
    link.retry();
    await rest();
    await arrive();
    await asking;
    assertEquals(now, [false, false]);
  }, ({ inSync }) => seen.push(inSync));
});

Deno.test('a retry from within the news about a stop is not lost', async () => {
  await withHome(async ({ link, failWith }) => {
    failWith('hello', new LinkError('unauthorized'));
    acting = () => {
      acting = null;
      failWith('hello', null);
      link.retry();
    };
    link.start();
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
  await withHome(async ({ home, facade, link, calls, failWith }) => {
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
      await rest();
      assertEquals(link.status.up, false);
      failWith('push', null);
    };
    const works = { up: true, inSync: true, stopped: false };
    assertEquals(state(), { ...works, problem: 'false-marks' });
    await disconnect();
    assertEquals(link.status.problem, 'false-marks');
    link.retry();
    await rest();
    assertEquals(state(), { ...works, problem: 'false-marks' });

    await disconnect();
    await facade.sql('DELETE FROM cleared');
    await facade.sql('UPDATE node SET filled = 0');
    calls();
    link.retry();
    await rest();
    assertEquals(calls().includes('merge'), true);
    assertEquals(state(), { ...works, problem: null });
  });
});

Deno.test('hello alone does not make the link up again after a failure', async () => {
  const seen: { up: boolean; at: number }[] = [];
  let now = () => 0;
  await withHome(async ({ link, time, arrive, calls, failWith }) => {
    now = () => time.now;
    link.start();
    await rest();
    const error = new LinkFailure('unreachable', 'silent');
    failWith('changes', error);
    time.advance(30_000); // The end of the long poll.
    await rest();
    await arrive();
    await rest();
    const from = time.now;
    calls();
    for (let i = 0; i < 7; i++) {
      time.advance(60_000);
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
    time.advance(60_000);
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
    new LinkFailure('unreachable', 'no_answer'),
    new LinkFailure('wrong_peer'),
    new LinkError('internal'),
  ];
  for (const error of cases) {
    await withHome(async ({ link, time, failWith }) => {
      const answer = Promise.withResolvers<never>();
      failWith('hello', answer.promise);
      link.start();
      await rest();
      assertEquals(link.status.cause, null);
      time.advance(12_000);
      answer.reject(error);
      await rest();
      assertEquals(link.status.cause, {
        call: 'hello',
        waited: 12_000,
        end: error.message,
      });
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
