import { assertEquals } from '@std/assert';
import type { IncomingMessage } from 'node:http';
import { readBody } from '#altay/net/body.ts';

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
