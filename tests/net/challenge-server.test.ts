import { assertEquals } from '@std/assert';
import {
  Challenges,
  startChallengeServer,
} from '#altay/net/challenge-server.ts';
import { CHALLENGE_PATH, TOKEN } from './acme/fake-ca.ts';
import { getOverHttp } from './acme/certificate-fixture.ts';

const PATH = CHALLENGE_PATH;
const ANSWER = { token: TOKEN, authorization: 'answer', until: 1000 };

Deno.test('only the open question is answered, for its name', async () => {
  let now = 0;
  const challenges = new Challenges(() => now);
  challenges.show('dav.example.org', ANSWER);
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
  now = ANSWER.until;
  assertEquals(await ask(base + PATH), [404, '']);
  now = 0;
  challenges.show('dav.example.org', null);
  assertEquals(await ask(base + PATH), [404, '']);
});

Deno.test('the server answers by the name in the request', async () => {
  const challenges = new Challenges(() => 0);
  const server = startChallengeServer({
    hostname: '127.0.0.1',
    port: 0,
    challenges,
  });
  try {
    challenges.show('dav.example.org', ANSWER);
    const get = (host: string) => getOverHttp(server.port, host, PATH);
    assertEquals(await get('dav.example.org'), { status: 200, text: 'answer' });
    assertEquals((await get('x.example.org')).status, 404);
  } finally {
    await server.close();
  }
});
