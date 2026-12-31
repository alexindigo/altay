import { assertEquals, assertStrictEquals } from '@std/assert';
import { ApiError } from '../../web/src/client/api.ts';
import { createResource, PATIENCE } from '../../web/src/client/resource.ts';
import { createSession } from '../../web/src/client/session.ts';
import { createSetup, stepOfProblem } from '../../web/src/client/setup.ts';
import { createStore, keepSame } from '../../web/src/client/state.ts';
import { createTask } from '../../web/src/client/task.ts';
import type { Api, Problem } from '../../web/src/client/api.ts';

const problem = (code: Problem['code'], field: Problem['field'] = null) => ({
  code,
  message: code,
  field,
  retryAt: null,
});

Deno.test('a store tells its listeners about changes only', () => {
  const store = createStore(1);
  const heard: number[] = [];
  const stop = store.subscribe((value) => heard.push(value));
  store.set(1);
  store.set(2);
  stop();
  store.set(3);
  assertEquals(heard, [2]);
  assertEquals(store.get(), 3);
});

Deno.test('what has not changed stays the same object', () => {
  const before = { a: { x: 1 }, list: [{ id: 1 }, { id: 2 }] };
  assertStrictEquals(keepSame(before, structuredClone(before)), before);
  const after = keepSame(before, { a: { x: 1 }, list: [{ id: 1 }, { id: 3 }] });
  assertStrictEquals(after.a, before.a);
  assertStrictEquals(after.list[0], before.list[0]);
  assertEquals(after.list, [{ id: 1 }, { id: 3 }]);
  assertEquals(Array.isArray(after.list), true);
});

Deno.test('keepSame sees added, removed and undefined parts', () => {
  assertEquals(keepSame({ a: 1 }, { a: 1, b: 2 } as object), { a: 1, b: 2 });
  assertEquals(keepSame({ a: 1, b: 2 }, { a: 1 }), { a: 1 });
  assertEquals(Object.keys(keepSame({ a: 1 }, { b: undefined })), ['b']);
  assertEquals(keepSame([1, 2], [1]), [1]);
  assertEquals<unknown>(keepSame([], {}), {});
  assertEquals(keepSame({ a: 1 }, null), null);
});

Deno.test('a late answer does not replace a newer one', async () => {
  const answers: PromiseWithResolvers<string>[] = [];
  const resource = createResource(() => {
    const answer = Promise.withResolvers<string>();
    answers.push(answer);
    return answer.promise;
  });
  const loads = [resource.load(), resource.load()];
  answers[1].resolve('new');
  answers[0].resolve('old');
  await Promise.all(loads);
  assertEquals(resource.store.get().data, 'new');
  const third = resource.load();
  resource.accept('changed');
  answers[2].resolve('before the change');
  await third;
  assertEquals(resource.store.get().data, 'changed');
});

Deno.test('what was read stays while Home does not answer, but not when it is gone', async () => {
  let next: () => Promise<string> = () => Promise.resolve('data');
  const resource = createResource(() => next());
  await resource.load();
  next = () => Promise.reject(new ApiError(problem('offline')));
  await resource.load();
  assertEquals(resource.store.get().data, 'data');
  assertEquals(resource.store.get().problem?.code, 'offline');
  next = () => Promise.reject(new ApiError(problem('not_found')));
  await resource.load();
  assertEquals(resource.store.get().data, null);
});

Deno.test('a task runs once at a time and keeps what came of it', async () => {
  const task = createTask();
  const answer = Promise.withResolvers<string>();
  const first = task.run(() => answer.promise);
  assertEquals(task.store.get().busy, true);
  task.clear();
  assertEquals(task.store.get().busy, true);
  assertEquals(await task.run(() => Promise.resolve('second')), false);
  answer.resolve('Saved');
  assertEquals(await first, true);
  assertEquals(task.store.get(), { busy: false, problem: null, done: 'Saved' });
  assertEquals(
    await task.run(() => Promise.reject(new ApiError(problem('changed')))),
    false,
  );
  assertEquals(task.store.get().problem?.code, 'changed');
  task.clear();
  assertEquals(task.store.get().problem, null);
});

Deno.test('the session follows what Home says', async () => {
  const signedIn = {
    state: 'signed-in' as const,
    person: { id: 'a', name: 'A', username: 'a', role: 'admin' as const },
    version: '1.0.0',
  };
  const calls: string[] = [];
  const call = ((route: string) => {
    calls.push(route);
    return Promise.resolve(route === 'DELETE /session' ? null : signedIn);
  }) as unknown as Api['call'];
  const session = createSession(() => call);
  assertEquals(session.store.get().state, 'starting');
  await session.start();
  session.rename('B');
  const now = session.store.get();
  assertEquals(now.state === 'signed-in' && now.person.name, 'B');
  await session.signOut();
  assertEquals(session.store.get().state, 'signed-out');
  session.rename('C');
  session.ended();
  assertEquals(session.store.get().state, 'signed-out');
  await session.signIn('a', 'b');
  assertEquals(session.store.get().state, 'signed-in');
  assertEquals(calls, ['GET /session', 'DELETE /session', 'POST /session']);
});

Deno.test('a start without an answer says so', async () => {
  const session = createSession(() =>
    (() => Promise.reject(new ApiError(problem('offline')))) as Api['call']
  );
  await session.start();
  assertEquals(session.store.get().state, 'unavailable');
  session.begin({
    state: 'signed-in',
    person: { id: 'a', name: 'A', username: 'a', role: 'admin' },
    version: '1',
    installation: null,
  });
  assertEquals(session.store.get().state, 'signed-in');
});

Deno.test('the setup goes step by step and forgets its secrets', () => {
  const setup = createSetup();
  assertEquals(setup.reachable('calendar'), 'code');
  setup.setCode('c');
  assertEquals(setup.reachable('calendar'), 'person');
  assertEquals(setup.reachable('code'), 'code');
  setup.setPerson({ name: 'A', username: 'a', password: 'p' });
  assertEquals(setup.reachable('person'), 'person');
  assertEquals(setup.reachable('calendar'), 'calendar');
  assertEquals(setup.request({ name: 'Home', color: '#226cd3' }).code, 'c');
  setup.clear();
  assertEquals(setup.person(), null);
  assertEquals(setup.reachable('calendar'), 'code');
});

Deno.test('a refusal at the end is told once, at its step', () => {
  const setup = createSetup();
  setup.setProblem(problem('username_taken', 'username'));
  const taken = setup.takeProblem();
  assertEquals(taken?.field, 'username');
  assertEquals(createTask(taken).store.get().problem, taken);
  assertEquals(setup.takeProblem(), null);
});

Deno.test('a mistake leads to its step', () => {
  assertEquals(stepOfProblem(problem('bad_code')), 'code');
  assertEquals(stepOfProblem(problem('invalid', 'username')), 'person');
  assertEquals(stepOfProblem(problem('invalid', 'color')), 'calendar');
  assertEquals(stepOfProblem(problem('offline')), 'calendar');
});

Deno.test('an answer that takes longer than the next question still counts', async () => {
  const answers: PromiseWithResolvers<string>[] = [];
  const resource = createResource(() => {
    const answer = Promise.withResolvers<string>();
    answers.push(answer);
    return answer.promise;
  });
  const { store } = resource;
  const loads = [resource.load(), resource.load(), resource.load()];
  answers[0].resolve('first');
  await loads[0];
  assertEquals(store.get().data, 'first');
  answers[2].resolve('third');
  await loads[2];
  answers[1].reject(new Error('late'));
  await loads[1];
  assertEquals(store.get(), { data: 'third', problem: null });
  // After a change, what was asked before it is about the time before.
  const before = resource.load();
  resource.expire();
  answers[3].resolve('before');
  await before;
  assertEquals(store.get().data, 'third');
});

Deno.test('a poll does not pile up behind a slow answer, and does not wait for a dead one', async () => {
  let now = 0;
  const answers: PromiseWithResolvers<string>[] = [];
  const resource = createResource(() => {
    const answer = Promise.withResolvers<string>();
    answers.push(answer);
    return answer.promise;
  }, () => now);
  const first = resource.load();
  now = PATIENCE - 1;
  void resource.poll();
  assertEquals(answers.length, 1);
  now = PATIENCE;
  const second = resource.poll();
  assertEquals(answers.length, 2);
  answers[1].resolve('second');
  await second;
  answers[0].resolve('first');
  await first;
  assertEquals(resource.store.get().data, 'second');
  void resource.poll();
  assertEquals(answers.length, 3);
});
