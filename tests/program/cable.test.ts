import { assertEquals, assertRejects } from '@std/assert';
import { Cable } from './cable.ts';

Deno.test('a cable carries everything until it is cut, and again when it is mended', async () => {
  const server = Deno.serve(
    { hostname: '127.0.0.1', port: 0, onListen: () => {} },
    async (request) => new Response(`got ${await request.text()}`),
  );
  using cable = new Cable();
  cable.target = server.addr.port;
  const ask = async (body: string) => {
    // A new connection each time.
    using client = Deno.createHttpClient({ poolMaxIdlePerHost: 0 });
    const url = `http://127.0.0.1:${cable.port}`;
    return await (await fetch(url, { method: 'POST', body, client })).text();
  };
  assertEquals(await ask('one'), 'got one');
  cable.cut();
  await assertRejects(() => ask('two'));
  cable.mend();
  assertEquals(await ask('three'), 'got three');
  cable.cut();
  await server.shutdown();
});
