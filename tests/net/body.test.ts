import { assertEquals, assertRejects } from '@std/assert';
import type { IncomingMessage } from 'node:http';
import { happens } from './wait.ts';
import { BodyProblem, readBody, readWithin } from '#altay/net/body.ts';

Deno.test('a body may come in very many pieces', async () => {
  const pieces = 500_000;
  const message = {
    headers: {},
    complete: true,
    async *iterator() {
      for (let i = 0; i < pieces; i++) yield Uint8Array.of(i % 251);
    },
  } as unknown as IncomingMessage;
  const body = await readBody(message, pieces);
  assertEquals([body.length, body[0], body[pieces - 1]], [
    pieces,
    0,
    (pieces - 1) % 251,
  ]);
});

Deno.test('a body that never ends is cut together with its connection', async () => {
  const cut = Promise.withResolvers<void>();
  const message = {
    headers: {},
    complete: false,
    socket: { destroy: () => cut.resolve() },
    async *iterator() {
      yield Uint8Array.of(1);
      await cut.promise;
      throw new Error('aborted');
    },
  } as unknown as IncomingMessage;
  const error = await happens(
    'the end',
    assertRejects(() => readWithin(50, message, 100), BodyProblem),
  );
  assertEquals(error.reason, 'broken');
});

Deno.test('a body that came in time leaves its connection alone', async () => {
  let isCut = false;
  const message = {
    headers: {},
    complete: true,
    socket: { destroy: () => isCut = true },
    async *iterator() {
      yield new TextEncoder().encode('{"a":1}');
    },
  } as unknown as IncomingMessage;
  assertEquals(await readWithin(20, message, 100), { a: 1 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assertEquals(isCut, false);
});
