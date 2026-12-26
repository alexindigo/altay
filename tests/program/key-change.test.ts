import { assert, assertEquals } from '@std/assert';
import { Refusal } from '#altay/admin/refusal.ts';
import { AcmeProblem } from '#altay/net/acme/wire.ts';
import type { Credential } from '#altay/net/certificate.ts';
import type { PutTlsRequest } from '#altay/net/link-calls.ts';
import {
  atPairing,
  atUnpairing,
  KeyChange,
  withChain,
} from '#altay/program/key-change.ts';
import { createLog } from '#altay/program/log.ts';
import type { HomeCertificate } from '#altay/store/link/keep.ts';
import { idle } from '../link/idle.ts';
import { SimTime } from '../link/network.ts';
import { authority, NAME } from './setup.ts';

const MINUTE = 60_000;
const [one, two] = [
  await authority.server({ dns: NAME }),
  await authority.server({ dns: NAME }),
];
const wants = ({ key }: Credential): PutTlsRequest => ({
  name: NAME,
  key,
  mode: 'production',
});
const NOTHING: HomeCertificate = {
  wanted: null,
  served: null,
  revoke: [],
  exposed: [],
};
const paired: HomeCertificate = { ...NOTHING, wanted: wants(one), served: one };

Deno.test('the key of a Facade ends with its pairing, its certificate when the next one is there', () => {
  const alone = atUnpairing(paired, null);
  assertEquals(alone, { ...NOTHING, served: one });
  const again = atPairing(alone, wants(two));
  assertEquals(again, { ...NOTHING, wanted: wants(two), served: one });
  const done = { ...NOTHING, wanted: wants(two), served: two, revoke: [one] };
  assertEquals(withChain(again, two), done);
});

Deno.test('a renewed certificate does not end the one before, because both have one key', () => {
  const renewed = { cert: two.cert, key: one.key };
  assertEquals(withChain(paired, renewed), { ...paired, served: renewed });
  assertEquals(withChain({ ...NOTHING, wanted: wants(one) }, one), paired);
});

Deno.test('after a break-in the certificate ends at once, but only the one of that Facade', () => {
  const state = atUnpairing({ ...paired, exposed: ['a'] }, ['a', 'b']);
  const gone = { ...NOTHING, served: one, revoke: [one], exposed: ['a', 'b'] };
  assertEquals(state, gone);
  // Then the usual end of the old one changes nothing.
  assertEquals(withChain(state, two).revoke, [one]);
  // This Facade had no certificate yet. The phones at home still use the one from before.
  const early = { ...paired, wanted: wants(two) };
  const left = { ...NOTHING, served: one, exposed: ['a'] };
  assertEquals(atUnpairing(early, ['a']), left);
});

/** Home with a disk that can fail and an authority that can refuse, on a clock that the test moves. */
class World {
  readonly time = new SimTime(Date.now());
  readonly log: string[] = [];
  readonly replaced: string[] = [];
  readonly revoked: string[] = [];
  readonly signals: AbortSignal[] = [];
  readonly tried: string[] = [];
  isUnreadable = false;
  /** Collections that cannot get a new key. */
  readonly broken = new Set<string>();
  /** Thrown by the next steps, in their order. `null` lets one work. */
  problems: (Error | null)[] = [];

  constructor(public state: HomeCertificate) {}

  #step(): void {
    const problem = this.problems.shift();
    if (problem) throw problem;
  }

  start(): KeyChange {
    const made = new KeyChange({
      stored: {
        read: () => {
          if (this.isUnreadable) throw new Error('disk');
          return structuredClone(this.state);
        },
        change: (change) => {
          this.#step();
          this.state = structuredClone(change(this.state));
        },
      },
      replaceKey: (id) => {
        this.tried.push(id);
        if (this.broken.has(id)) throw new Error('broken');
        this.#step();
        this.replaced.push(id);
        return Promise.resolve();
      },
      revoke: ({ cert }, signal) => {
        this.signals.push(signal);
        this.#step();
        this.revoked.push(cert);
        return Promise.resolve();
      },
      log: createLog('info', (line) => this.log.push(line)),
      timing: this.time.timing,
    });
    made.start();
    return made;
  }

  async after(ms: number): Promise<void> {
    this.time.advance(ms);
    await idle();
  }
}

const todo = { ...NOTHING, served: one, revoke: [one], exposed: ['a', 'b'] };
const finished = { ...NOTHING, served: one };

Deno.test('what is to do is done once, also when it comes later', async () => {
  const world = new World(NOTHING);
  await using change = world.start();
  await idle();
  world.state = todo;
  await world.after(0);
  assertEquals(world.state, todo);
  change.wake();
  await idle();
  assertEquals(world.state, finished);
  change.wake();
  await world.after(1000 * MINUTE);
  assertEquals([world.replaced, world.revoked], [['a', 'b'], [one.cert]]);
  assertEquals(world.log.length, 1);
  assert(!world.log.join().includes(one.key.split('\n')[1]));
});

Deno.test('a stop at any step is made up for by the next start', async () => {
  // Two for each: the work itself, and noting it.
  for (let stop = 0; stop < 6; stop++) {
    const world = new World(todo);
    world.problems = [
      ...Array.from({ length: stop }, () => null),
      ...Array.from({ length: 10 }, () => new Error('stopped')),
    ];
    const stopped = world.start();
    await idle();
    await stopped[Symbol.asyncDispose]();
    assert(world.state.revoke.length + world.state.exposed.length > 0);
    assertEquals(world.state.served, one);
    world.problems = [];
    await using _ = world.start();
    await idle();
    assertEquals(world.state, finished, `after ${stop} steps`);
    assertEquals([...new Set(world.replaced)], ['a', 'b']);
    assertEquals([...new Set(world.revoked)], [one.cert]);
  }
});

Deno.test('a failure is tried again, later and later, and holds up nothing else', async () => {
  const world = new World({ ...todo, exposed: [] });
  const problem = new AcmeProblem('serverInternal', 500);
  world.problems = [problem, problem];
  await using _ = world.start();
  await idle();
  await world.after(MINUTE - 1);
  assertEquals(world.signals.length, 1);
  await world.after(1);
  assertEquals(world.signals.length, 2);
  await world.after(MINUTE);
  assertEquals([world.signals.length, world.revoked], [2, []]);
  await world.after(9 * MINUTE);
  assertEquals([world.signals.length, world.state], [3, finished]);

  // A full disk is no reason to leave the certificate valid, and the authority says when to come back.
  const other = new World({ ...todo, exposed: ['a'] });
  other.problems = [
    new Error('full'),
    new AcmeProblem('rateLimited', 429, '7200'),
  ];
  await using _other = other.start();
  await idle();
  assertEquals(other.signals.length, 1);
  await other.after(MINUTE);
  assertEquals([other.replaced, other.revoked], [['a'], []]);
  await other.after(118 * MINUTE);
  assertEquals(other.signals.length, 1);
  await other.after(MINUTE);
  assertEquals([other.replaced, other.revoked], [['a'], [one.cert]]);
});

Deno.test('one collection that fails keeps no other one from its new key', async () => {
  const world = new World({ ...todo, exposed: ['a', 'b', 'c'] });
  world.broken.add('a');
  const change = world.start();
  await idle();
  assertEquals([world.replaced, world.revoked], [['b', 'c'], [one.cert]]);
  assertEquals(world.state, { ...finished, exposed: ['a'] });
  // Something new does not wait for it, and does not call it sooner.
  world.state.exposed.push('d');
  change.wake();
  await idle();
  assertEquals(world.replaced, ['b', 'c', 'd']);
  assertEquals(world.tried.filter((id) => id === 'a').length, 1);
  await world.after(MINUTE);
  assertEquals(world.tried.filter((id) => id === 'a').length, 2);
  await change[Symbol.asyncDispose]();
  assertEquals(world.state.exposed, ['a']);
  // A restart does not wait.
  world.broken.clear();
  await using _ = world.start();
  await idle();
  assertEquals(world.state, finished);
});

Deno.test('a disk that cannot be read for a moment does not end the work', async () => {
  const world = new World(todo);
  world.isUnreadable = true;
  await using _ = world.start();
  await idle();
  world.isUnreadable = false;
  await world.after(MINUTE);
  assertEquals(world.state, finished);
  assertEquals(world.log.length, 2);
});

Deno.test('a clock that is set back does not hold up a retry', async () => {
  const world = new World({ ...NOTHING, exposed: ['a'] });
  world.problems = [new Error('full')];
  await using change = world.start();
  await idle();
  world.time.now -= 365 * 24 * 60 * MINUTE;
  change.wake();
  await idle();
  assertEquals(world.replaced, ['a']);
});

Deno.test('what is gone needs nothing: a removed calendar, a certificate that has ended', async () => {
  const world = new World(todo);
  world.problems = [new Refusal('not_found')];
  world.time.now += 20_000 * 24 * 60 * MINUTE;
  await using _ = world.start();
  await idle();
  assertEquals(world.state, finished);
  assertEquals([world.replaced, world.revoked, world.log], [['b'], [], []]);
});
