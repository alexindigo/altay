// Several values at once, but with the results of one after the other.
import { assertEquals, assertRejects } from '@std/assert';
import { ahead } from '#altay/store/ahead.ts';

const ROOM = { count: 3, bytes: 100 };

const soon = () => new Promise((resolve) => setTimeout(resolve));

/** Work that ends when the test says so. */
class Jobs {
  readonly begun: number[] = [];
  readonly #open = new Map<number, PromiseWithResolvers<string>>();

  readonly work = (value: number): Promise<string> => {
    this.begun.push(value);
    const job = Promise.withResolvers<string>();
    this.#open.set(value, job);
    return job.promise;
  };

  end(...values: number[]): void {
    for (const value of values) this.#open.get(value)!.resolve(`${value}`);
  }

  fail(value: number): void {
    this.#open.get(value)!.reject(new Error(`${value} failed`));
  }
}

Deno.test('results come in the order of the values, whatever ends first', async () => {
  const jobs = new Jobs();
  const results = ahead([1, 2, 3], () => 1, jobs.work, ROOM);
  const first = results.next();
  assertEquals(jobs.begun, [1, 2, 3]);
  jobs.end(3, 2, 1);
  assertEquals((await first).value, '1');
  assertEquals(await Array.fromAsync(results), ['2', '3']);
});

Deno.test('nothing gives nothing', async () => {
  const jobs = new Jobs();
  assertEquals(await Array.fromAsync(ahead([], () => 1, jobs.work)), []);
});

Deno.test('one more begins when a result was taken', async () => {
  const jobs = new Jobs();
  const results = ahead([1, 2, 3, 4, 5], () => 1, jobs.work, ROOM);
  const first = results.next();
  assertEquals(jobs.begun, [1, 2, 3]);
  jobs.end(1, 2);
  await first;
  assertEquals(jobs.begun, [1, 2, 3]);
  await results.next();
  assertEquals(jobs.begun, [1, 2, 3, 4]);
  await results.return(undefined);
});

Deno.test('large values are not under way together', async () => {
  const jobs = new Jobs();
  const sizes = [60, 60, 60, 500, 1];
  const results = ahead(
    [0, 1, 2, 3, 4],
    (value) => sizes[value],
    jobs.work,
    ROOM,
  );
  const begunAfter = async (...ended: number[]) => {
    const next = results.next();
    // The one that is asked for has begun, also when it is larger than the bound.
    while (!jobs.begun.includes(ended[0])) await soon();
    jobs.end(...ended);
    await next;
    return jobs.begun.length;
  };
  assertEquals(await begunAfter(0), 2);
  assertEquals(await begunAfter(1), 3);
  assertEquals(await begunAfter(2), 4);
  assertEquals(await begunAfter(3), 4);
  assertEquals(await begunAfter(4), 5);
  assertEquals((await results.next()).done, true);
});

Deno.test('an error comes in its turn, and a later one is not heard of', async () => {
  const jobs = new Jobs();
  const results = ahead([1, 2, 3], () => 1, jobs.work, ROOM);
  const first = results.next();
  jobs.fail(3);
  jobs.fail(2);
  jobs.end(1);
  assertEquals((await first).value, '1');
  await assertRejects(() => results.next(), Error, '2 failed');
  assertEquals((await results.next()).done, true);
});

Deno.test('who stops early leaves nothing that can fail', async () => {
  const jobs = new Jobs();
  for await (const _ of started(jobs)) break;
  jobs.fail(2);
  jobs.fail(3);
  // An error that nobody handles would end the test here.
  await soon();
  assertEquals(jobs.begun, [1, 2, 3]);
});

function started(jobs: Jobs): AsyncGenerator<string> {
  const results = ahead([1, 2, 3, 4], () => 1, (value) => {
    const result = jobs.work(value);
    if (value === 1) jobs.end(1);
    return result;
  }, ROOM);
  return results;
}

Deno.test('others get a turn between two results, also when all are ready', async () => {
  const seen: string[] = [];
  let running = true;
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    seen.push('other');
    if (running) channel.port2.postMessage(null);
  };
  channel.port2.postMessage(null);
  const ready = (value: number) => Promise.resolve(value);
  const one = { count: 1, bytes: 100 };
  for await (const value of ahead([1, 2, 3], () => 1, ready, one)) {
    seen.push(`${value}`);
  }
  running = false;
  channel.port1.close();
  channel.port2.close();
  const between = seen.slice(seen.indexOf('1'), seen.indexOf('3'));
  assertEquals(between.filter((one) => one !== 'other'), ['1', '2']);
  assertEquals(between.includes('other'), true);
});
