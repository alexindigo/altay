import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import {
  ApiError,
  buildUrl,
  createApi,
  mistake,
  problemOf,
} from '../../web/src/client/api.ts';

function answering(answer: () => Response | Promise<Response>) {
  const sent: [string, RequestInit][] = [];
  let ended = 0;
  const api = createApi({
    fetch: (url, init) => {
      sent.push([url, init]);
      return Promise.resolve().then(answer);
    },
    now: () => 1000,
    signedOut: () => ended++,
  });
  return { api, sent, ended: () => ended };
}

Deno.test('every part of an address is escaped', () => {
  assertEquals(
    buildUrl('PUT /collections/:id/shares/:person', ['a/b', '..?']),
    [
      'PUT',
      '/collections/a%2Fb/shares/..%3F',
    ],
  );
  assertEquals(
    buildUrl('GET /history', [], { cursor: 'a&b' })[1],
    '/history?cursor=a%26b',
  );
  assertThrows(() => buildUrl('GET /people/:person', ['']), TypeError);
});

Deno.test('a call sends JSON and gives the answer', async () => {
  const { api, sent } = answering(() => Response.json([]));
  assertEquals(await api.call('GET /people'), []);
  assertEquals(sent[0][0], 'api/v1/people');
  assertEquals(sent[0][1].body, undefined);
  await api.call('POST /setup/code', { body: { code: 'x' } });
  assertEquals(sent[1][1].body, '{"code":"x"}');
});

Deno.test('no content is null', async () => {
  const { api } = answering(() => new Response(null, { status: 204 }));
  assertEquals(await api.call('DELETE /session'), null);
});

Deno.test('a failure keeps its code, field and time', async () => {
  const { api, ended } = answering(() =>
    Response.json({
      error: 'paused',
      message: 'Wait',
      field: 'password',
      retryAt: 5,
    }, { status: 429 })
  );
  const error = await assertRejects(() => api.call('GET /people'), ApiError);
  assertEquals(error.problem, {
    code: 'paused',
    message: 'Wait',
    field: 'password',
    retryAt: 5,
  });
  assertEquals(ended(), 0);
});

Deno.test('the end of the session is told', async () => {
  const { api, ended } = answering(() =>
    Response.json({ error: 'signed_out', message: 'x' }, { status: 401 })
  );
  await assertRejects(() => api.call('GET /people'), ApiError);
  assertEquals(ended(), 1);
});

Deno.test('no answer, and an answer of something else, have words', async () => {
  const none = answering(() => Promise.reject(new TypeError('secret detail')));
  const offline = await assertRejects(
    () => none.api.call('GET /people'),
    ApiError,
  );
  assertEquals(offline.problem.code, 'offline');
  for (
    const other of [
      () => new Response('<html>', { status: 502 }),
      () => new Response('<html>'),
      () => Response.json({ detail: 'x' }, { status: 500 }),
    ]
  ) {
    const { api } = answering(other);
    const error = await assertRejects(() => api.call('GET /people'), ApiError);
    assertEquals(error.problem.code, 'unknown');
  }
});

Deno.test('the clock is that of Home', async () => {
  const { api } = answering(() =>
    Response.json([], { headers: { Date: new Date(61_000).toUTCString() } })
  );
  assertEquals(api.now(), 1000);
  await api.call('GET /people');
  assertEquals(api.now(), 61_000);
});

Deno.test('problems of any kind', () => {
  assertEquals(problemOf(new Error('internal words')).code, 'unknown');
  assertEquals(mistake('next', 'Differs').problem.field, 'next');
});

Deno.test('a late answer to an earlier session does not end the new one', async () => {
  const late = Promise.withResolvers<Response>();
  let ended = 0;
  const api = createApi({
    fetch: (url) =>
      url.endsWith('/session')
        ? Promise.resolve(Response.json({ state: 'signed-in' }))
        : late.promise,
    now: () => 0,
    signedOut: () => ended++,
  });
  const old = api.call('GET /people');
  await api.call('POST /session', { body: { username: 'a', password: 'b' } });
  late.resolve(
    Response.json({ error: 'signed_out', message: 'x' }, { status: 401 }),
  );
  await assertRejects(() => old, ApiError);
  assertEquals(ended, 0);
});
