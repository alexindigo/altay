import { assertEquals } from '@std/assert';
import { settled, within } from '#altay/net/settled.ts';

Deno.test('settled waits for all work, also later work, but not for ever', async () => {
  const work = new Set<Promise<void>>();
  const done: string[] = [];
  const add = (name: string, before: Promise<unknown>, next?: () => void) => {
    const one: Promise<void> = before.then(() => {
      done.push(name);
      next?.();
      work.delete(one);
    });
    work.add(one);
  };
  add('first', Promise.resolve(), () => add('second', Promise.resolve()));
  await settled(work, 60_000);
  assertEquals(done, ['first', 'second']);
  add('never', new Promise(() => {}));
  await settled(work, 10);
  assertEquals(done.length, 2);
  await settled(new Set(), 60_000);
});

Deno.test('one piece of work is waited for until it is done, but not for ever', async () => {
  await within(Promise.resolve(), 1e9);
  let isOver = false;
  const never = new Promise<void>(() => {});
  await within(never, 20).then(() => isOver = true);
  assertEquals(isOver, true);
});
