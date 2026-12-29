import { assert, assertEquals, assertRejects } from '@std/assert';
import { Standing, TURNS_PER_WRONG } from '#altay/login/standing.ts';
import { BusyError, Turns, type TurnsOptions } from '#altay/login/turns.ts';

/** Work that ends when the test says so, and the order in which it began. */
class Desk {
  readonly turns: Turns;
  readonly began: string[] = [];
  #end: (() => void)[] = [];

  constructor(options: Partial<TurnsOptions> = {}) {
    this.turns = new Turns({ atOnce: 1, delay: () => 0, ...options });
  }

  /** `who` is also the name. Resolves with `BusyError` or nothing. */
  come(who: string, address: string | null = who): Promise<unknown> {
    return this.turns.take({ name: who, address }, () => {
      this.began.push(who);
      const { promise, resolve } = Promise.withResolvers<void>();
      this.#end.push(resolve);
      return promise;
    }).catch((error) => error);
  }

  /** Ends the oldest work that is running. */
  async next(times = 1): Promise<void> {
    for (let i = 0; i < times; i++) {
      this.#end.shift()?.();
      await settle();
    }
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test('only so many run at once, and the others in the order in which they came', async () => {
  const desk = new Desk({ atOnce: 2 });
  const all = ['a', 'b', 'c', 'd'].map((who) => desk.come(who));
  assertEquals(desk.began, ['a', 'b']);
  await desk.next();
  assertEquals(desk.began, ['a', 'b', 'c']);
  await desk.next(3);
  assertEquals(desk.began, ['a', 'b', 'c', 'd']);
  assertEquals(await Promise.all(all), Array(4).fill(undefined));
  assertEquals(desk.turns.waiting, 0);
});

Deno.test('work that fails gives its turn to the next one', async () => {
  const turns = new Turns({ atOnce: 1, delay: () => 0 });
  const place = { name: null, address: 'a' };
  const fails = turns.take(place, () => Promise.reject(new Error('no')));
  const works = turns.take(place, () => Promise.resolve('yes'));
  await assertRejects(() => fails, Error, 'no');
  assertEquals(await works, 'yes');
  assertEquals(await turns.take(place, () => Promise.resolve('too')), 'too');
});

Deno.test('one address with many wrong passwords is overtaken, and a right one goes first', async () => {
  const standing = new Standing();
  const desk = new Desk({ delay: (address) => standing.delay(address) });
  standing.note('home', true);
  for (let i = 0; i < 5; i++) void desk.come(`bad ${i}`, 'stranger');
  // The first one is found to be wrong, while the others wait already.
  standing.note('stranger', false);
  void desk.come('phone', 'new');
  void desk.come('tablet', 'home');
  await desk.next(3);
  assertEquals(desk.began.slice(0, 4), ['bad 0', 'tablet', 'phone', 'bad 1']);
  await desk.next(10);
});

Deno.test('new strangers that go on coming never get in front of a phone', async () => {
  const standing = new Standing();
  const desk = new Desk({ delay: (address) => standing.delay(address) });
  let stranger = 0;
  const strangers = (count: number) => {
    for (let i = 0; i < count; i++) void desk.come(`s${stranger++}`);
  };
  strangers(50);
  void desk.come('phone');
  let turns = 0;
  while (!desk.began.includes('phone')) {
    strangers(3);
    await desk.next();
    turns++;
  }
  assertEquals(turns, 50);
  await desk.next(1000);
});

Deno.test('after a typing mistake it is a bounded number of turns too', async () => {
  const standing = new Standing();
  const desk = new Desk({ delay: (address) => standing.delay(address) });
  standing.note('phone', false);
  void desk.come('first');
  void desk.come('phone');
  let turns = 0;
  while (!desk.began.includes('phone')) {
    void desk.come(`s${turns}`);
    await desk.next();
    turns++;
  }
  assertEquals(turns <= TURNS_PER_WRONG + 2, true, String(turns));
  await desk.next(1000);
});

Deno.test('when too many wait, the last in the order is refused and not the newest', async () => {
  const standing = new Standing();
  const delay = (address: string | null) => standing.delay(address);
  const desk = new Desk({ delay, most: 2 });
  standing.note('stranger', false);
  void desk.come('first');
  const early = desk.come('bad 1', 'stranger');
  const late = desk.come('bad 2', 'stranger');
  const phone = desk.come('phone');
  assert(await late instanceof BusyError);
  assertEquals(desk.turns.waiting, 2);
  const next = desk.come('another');
  assert(await early instanceof BusyError);
  await desk.next(3);
  assertEquals(desk.began, ['first', 'phone', 'another']);
  assertEquals(await Promise.all([phone, next]), [undefined, undefined]);
});

Deno.test('who had to go comes back to the same place', async () => {
  const desk = new Desk({ patience: 20 });
  void desk.come('first');
  assert(await desk.come('phone') instanceof BusyError);
  assertEquals(desk.turns.waiting, 0);
  // Turns go by, and others arrive before the phone comes again.
  const patient = [desk.come('a'), desk.come('b'), desk.come('c')];
  await desk.next();
  const again = desk.come('phone');
  await desk.next(4);
  assertEquals(desk.began, ['first', 'a', 'phone', 'b', 'c']);
  await Promise.all([...patient, again]);
});
