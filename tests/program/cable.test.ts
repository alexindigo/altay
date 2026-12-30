import { assertEquals, assertRejects } from '@std/assert';
import { Cable } from './cable.ts';
import { until } from './household.ts';

Deno.test('a cable carries everything until it is cut, and again when it is mended', async () => {
  const server = Deno.serve(
    { hostname: '127.0.0.1', port: 0, onListen: () => {} },
    async (request) => new Response(`got ${await request.text()}`),
  );
  using cable = new Cable();
  cable.target = { hostname: '127.0.0.1', port: server.addr.port };
  const ask = async (body: string, at = '127.0.0.1') => {
    // A new connection each time.
    using client = Deno.createHttpClient({ poolMaxIdlePerHost: 0 });
    const url = `http://${at}:${cable.port}`;
    return await (await fetch(url, { method: 'POST', body, client })).text();
  };
  assertEquals(await ask('one'), 'got one');
  cable.cut();
  await assertRejects(() => ask('two'));
  cable.mend();
  assertEquals(await ask('three'), 'got three');
  cable.move('127.0.0.2');
  await assertRejects(() => ask('four'));
  assertEquals(await ask('five', '127.0.0.2'), 'got five');
  cable.cut();
  await server.shutdown();
});

Deno.test('a connection that was lost is gone when Home closes it, and the next one is good', async () => {
  using echo = Deno.listen({ hostname: '127.0.0.1', port: 0 });
  void (async () => {
    for await (const one of echo) {
      void one.readable.pipeTo(one.writable).catch(() => {});
    }
  })();
  using cable = new Cable();
  cable.target.port = echo.addr.port;
  cable.losesWithin = 1;
  const at = { hostname: '127.0.0.1', port: cable.port };
  const first = await Deno.connect(at);
  await first.write(new Uint8Array([1]));
  await first.read(new Uint8Array(1));
  const lost = await Deno.connect(at);
  await lost.write(new Uint8Array(1000));
  const answer = lost.read(new Uint8Array(1)).catch(() => null);
  await until(() => Promise.resolve(cable.lost === 1), 'the loss');
  first.close();
  await until(() => Promise.resolve(cable.open === 1), 'the end of the first');
  lost.close();
  assertEquals(await answer, null);
  await until(
    () => Promise.resolve(cable.open === 0),
    'the end of the lost one',
  );
  using next = await Deno.connect(at);
  await next.write(new Uint8Array([7]));
  const heard = new Uint8Array(1);
  await next.read(heard);
  assertEquals([heard[0], cable.lost], [7, 1]);
});
