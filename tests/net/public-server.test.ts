import { assert, assertEquals, assertRejects } from '@std/assert';
import {
  type PublicHandler,
  requestUrl,
  startPublicServer,
} from '#altay/net/public-server.ts';
import { createAuthority } from './acme/fake-ca.ts';

const authority = await createAuthority();
const first = await authority.server({ ip: [127, 0, 0, 1] });
const second = await authority.server({ ip: [127, 0, 0, 1] });

type Server = Awaited<ReturnType<typeof startPublicServer>>;

async function withServer(
  handler: PublicHandler,
  run: (
    server: Server,
    get: (path: string, init?: RequestInit) => Promise<Response>,
    reports: unknown[],
  ) => Promise<void>,
  credential: typeof first | null = first,
) {
  const reports: unknown[] = [];
  const server = await startPublicServer({
    hostname: '127.0.0.1',
    port: 0,
    credential,
    handler,
    report: (error) => reports.push(error),
  });
  // Trusts only the fake root, so every answer also shows that the certificate is right.
  using client = Deno.createHttpClient({ caCerts: [authority.root] });
  const get = (path: string, init: RequestInit = {}) =>
    fetch(`https://127.0.0.1:${server.port}${path}`, { ...init, client });
  try {
    await run(server, get, reports);
  } finally {
    await server.close();
  }
}

/** The certificate that a new connection gets, by its serial number. */
async function serial(port: number): Promise<string> {
  const { connect } = await import('node:tls');
  return await new Promise((resolve, reject) => {
    const socket = connect({
      host: '127.0.0.1',
      port,
      ca: [authority.root],
      checkServerIdentity: () => undefined,
    });
    socket.once('secureConnect', () => {
      resolve(socket.getPeerCertificate().serialNumber);
      socket.destroy();
    });
    socket.once('error', reject);
  });
}

Deno.test('requests and answers of WebDAV pass unchanged', async () => {
  const seen: unknown[] = [];
  await withServer(async (request, { remoteAddress }) => {
    const url = new URL(request.url);
    seen.push([
      request.method,
      url.pathname + url.search,
      request.headers.get('depth'),
      await request.text(),
      remoteAddress,
    ]);
    const headers = new Headers({ dav: '1, 3', etag: '"a~b"' });
    headers.append('set-cookie', 'a=1');
    headers.append('set-cookie', 'b=2');
    return new Response('<x>\u00e9</x>', { status: 207, headers });
  }, async (_server, get) => {
    const answer = await get('/dav/a%20b/?c=d', {
      method: 'PROPFIND',
      headers: { depth: '1' },
      body: '<y/>',
    });
    assertEquals(answer.status, 207);
    assertEquals(answer.headers.get('etag'), '"a~b"');
    assertEquals(answer.headers.getSetCookie(), ['a=1', 'b=2']);
    assertEquals(await answer.text(), '<x>\u00e9</x>');
    assertEquals(seen, [
      ['PROPFIND', '/dav/a%20b/?c=d', '1', '<y/>', '127.0.0.1'],
    ]);
  });
});

Deno.test('large bodies pass in both directions, and HEAD has none', async () => {
  const large = new Uint8Array(6 << 20).map((_, i) => i % 251);
  await withServer(
    async (request) =>
      new Response(request.method === 'HEAD' ? 'x' : await request.bytes()),
    async (_server, get) => {
      const answer = await get('/', { method: 'PUT', body: large });
      assertEquals(await answer.bytes(), large);
      const head = await get('/', { method: 'HEAD' });
      assertEquals([head.status, await head.text()], [200, '']);
    },
  );
});

Deno.test('a handler that does not read the body can still answer', async () => {
  await withServer(
    () => new Response(null, { status: 401 }),
    async (_server, get) => {
      for (let i = 0; i < 3; i++) {
        const answer = await get('/', {
          method: 'PUT',
          body: new Uint8Array(100_000),
        });
        await answer.body?.cancel();
        assertEquals(answer.status, 401);
      }
    },
  );
});

Deno.test('a failing handler gives 500 without its reason', async () => {
  await withServer(() => {
    throw new Error('private detail');
  }, async (_server, get, reports) => {
    const answer = await get('/');
    assertEquals([answer.status, await answer.text()], [500, '']);
    assertEquals(reports.length, 1);
  });
});

Deno.test('the certificate is replaced without a restart', async () => {
  await withServer(() => new Response('ok'), async (server, get) => {
    const before = await serial(server.port);
    assertEquals(await (await get('/')).text(), 'ok');
    server.setCredential(second);
    const after = await serial(server.port);
    assert(before !== after);
    assertEquals(await (await get('/')).text(), 'ok');
  });
});

Deno.test('without a certificate connections fail until there is one', async () => {
  await withServer(() => new Response('ok'), async (server, get) => {
    await assertRejects(() => get('/'));
    server.setCredential(first);
    assertEquals(await (await get('/')).text(), 'ok');
  }, null);
});

Deno.test('close lets a running request finish', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await withServer(async () => {
    entered.resolve();
    await release.promise;
    return new Response('done');
  }, async (server, get) => {
    const answer = get('/');
    await entered.promise;
    const closed = server.close();
    release.resolve();
    assertEquals(await (await answer).text(), 'done');
    await closed;
  });
});

Deno.test('requestUrl takes a path and a plain host', () => {
  assertEquals(
    requestUrl('/a%2Fb?c', 'x.org:8443')?.href,
    'https://x.org:8443/a%2Fb?c',
  );
  assertEquals(requestUrl('//evil.org/a', 'x.org')?.host, 'x.org');
  assertEquals(requestUrl('/', '[::1]:1')?.host, '[::1]:1');
  for (
    const [target, host] of [
      ['*', 'x.org'],
      ['https://x.org/', 'x.org'],
      ['/', undefined],
      ['/', 'x.org/y'],
      ['/', 'u@x.org'],
      ['/', 'x.org:99999'],
      [undefined, 'x.org'],
    ]
  ) assertEquals(requestUrl(target, host), null);
});
