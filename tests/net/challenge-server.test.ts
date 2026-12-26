import { assertEquals } from '@std/assert';
import {
  Challenges,
  startChallengeServer,
} from '#altay/net/challenge-server.ts';
import { CHALLENGE_PATH, TOKEN } from './acme/fake-ca.ts';
import { getOverHttp } from './acme/certificate-fixture.ts';

const PATH = CHALLENGE_PATH;

Deno.test('only the open question is answered, for its name', async () => {
  const challenges = new Challenges();
  const hide = challenges.show('dav.example.org', TOKEN, 'answer');
  const ask = async (url: string, method = 'GET') => {
    const response = challenges.answer(new Request(url, { method }));
    return [response.status, await response.text()];
  };
  const base = 'http://dav.example.org';
  assertEquals(await ask(base + PATH), [200, 'answer']);
  assertEquals(await ask(`${base}:80${PATH}`), [200, 'answer']);
  assertEquals(await ask('http://x.example.org' + PATH), [404, '']);
  assertEquals(await ask(base + PATH, 'POST'), [404, '']);
  assertEquals(await ask(base + PATH + '?a'), [404, '']);
  assertEquals(await ask(base + PATH + 'x'), [404, '']);
  assertEquals(await ask(base + '/'), [404, '']);
  hide();
  assertEquals(await ask(base + PATH), [404, '']);
});

Deno.test('an old question does not close a newer one', () => {
  const challenges = new Challenges();
  const hide = challenges.show('a.org', TOKEN, 'old');
  challenges.show('a.org', TOKEN, 'new');
  hide();
  assertEquals(
    challenges.answer(new Request('http://a.org' + PATH)).status,
    200,
  );
});

Deno.test('the server answers by the name in the request', async () => {
  const challenges = new Challenges();
  const server = startChallengeServer({
    hostname: '127.0.0.1',
    port: 0,
    challenges,
  });
  try {
    challenges.show('dav.example.org', TOKEN, 'answer');
    const get = (host: string) => getOverHttp(server.port, host, PATH);
    assertEquals(await get('dav.example.org'), { status: 200, text: 'answer' });
    assertEquals((await get('x.example.org')).status, 404);
  } finally {
    await server.close();
  }
});
