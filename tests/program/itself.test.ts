import { assertEquals } from '@std/assert';
import { Itself } from '#altay/program/itself.ts';
import { startPlainServer } from '#altay/program/plain-server.ts';
import { FACADE_AT, FACADE_NAME, HOME_AT, HomeDns, NAME } from './network.ts';

Deno.test('Home finds out whether an address leads to itself', async () => {
  const itself = new Itself(new HomeDns().lookup);
  assertEquals(await itself.isAt(HOME_AT), false); // It does not listen yet.
  const answer = () => new Response('ok');
  const report = () => {};
  await using home = await startPlainServer({
    hostname: HOME_AT,
    port: 0,
    handler: itself.watching(answer),
    report,
  });
  itself.port = home.port;
  assertEquals(await itself.isAt(HOME_AT), true);
  assertEquals(await itself.isAt(NAME), true);
  // Nobody is there, or a server that answers the same.
  assertEquals(await itself.isAt(FACADE_AT), false);
  await using _other = await startPlainServer({
    hostname: FACADE_AT,
    port: home.port,
    handler: answer,
    report,
  });
  assertEquals(await itself.isAt(FACADE_AT), false);
  assertEquals(await itself.isAt(FACADE_NAME), false);
});
