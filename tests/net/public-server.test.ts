import { assert, assertEquals, assertRejects } from '@std/assert';
import { request } from 'node:https';
import { connect } from 'node:tls';
import {
  type PublicHandler,
  requestUrl,
  startPublicServer,
} from '#altay/net/public-server.ts';
import { createAuthority } from './acme/fake-ca.ts';
import { happens } from './wait.ts';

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
  options: { finishMs?: number; perAddress?: number } = {},
) {
  const reports: unknown[] = [];
  const server = await startPublicServer({
    hostname: '127.0.0.1',
    port: 0,
    credential,
    handler,
    ...options,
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

Deno.test('an answer is cancelled when the app left before it began', async () => {
  const entered = Promise.withResolvers<void>();
  const left = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  await withServer(async (request) => {
    request.signal.addEventListener('abort', () => left.resolve());
    entered.resolve();
    await left.promise;
    // Never sends anything by itself.
    return new Response(
      new ReadableStream({ cancel: () => cancelled.resolve() }),
    );
  }, async (_server, get) => {
    const stop = new AbortController();
    const answer = get('/', { signal: stop.signal }).catch(() => {});
    await entered.promise;
    stop.abort();
    await answer;
    await happens('cancel', cancelled.promise);
  });
});

Deno.test('close does not wait for ever for a handler that hangs', async () => {
  const entered = Promise.withResolvers<void>();
  await withServer(
    () => {
      entered.resolve();
      return new Promise<Response>(() => {});
    },
    async (server, get) => {
      const answer = get('/').then(() => 'answer', () => 'cut');
      await entered.promise;
      await happens('close', server.close());
      assertEquals(await answer, 'cut');
    },
    first,
    { finishMs: 50 },
  );
});

Deno.test('close ends a request whose body does not come, and its handler', async () => {
  const entered = Promise.withResolvers<void>();
  let ended = false;
  await withServer(
    async (request) => {
      entered.resolve();
      try {
        return new Response(await request.text());
      } finally {
        // Something to do after the cut, for which the store must still be open.
        await new Promise((resolve) => setTimeout(resolve, 100));
        ended = true;
      }
    },
    async (server) => {
      const socket = connect({
        host: '127.0.0.1',
        port: server.port,
        rejectUnauthorized: false,
      });
      socket.on('error', () => {});
      socket.once('secureConnect', () =>
        socket.write(
          'PUT / HTTP/1.1\r\nHost: x\r\nContent-Length: 9\r\n\r\nabc',
        ));
      await entered.promise;
      await happens('close', server.close());
      assert(ended);
      socket.destroy();
    },
    first,
    { finishMs: 50 },
  );
});

/** Passes bytes between app and server, but no answer while the gate is shut. */
function gateway(port: number) {
  const listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
  const gate = { opened: Promise.resolve(), open: () => {} };
  const back = async (from: Deno.Conn, to: Deno.Conn) => {
    const buffer = new Uint8Array(65_536);
    for (;;) {
      await gate.opened;
      const size = await from.read(buffer).catch(() => null);
      if (size === null) break;
      for (let at = 0; at < size;) {
        at += await to.write(buffer.subarray(at, size));
      }
    }
    to.close();
  };
  void (async () => {
    for await (const app of listener) {
      const server = await Deno.connect({ hostname: '127.0.0.1', port });
      app.readable.pipeTo(server.writable).catch(() => {});
      back(server, app).catch(() => {});
    }
  })();
  return {
    port: (listener.addr as Deno.NetAddr).port,
    shut: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      gate.opened = promise;
      gate.open = resolve;
    },
    open: () => gate.open(),
    close: () => listener.close(),
  };
}

const PIECE = 4096;

/**
 * Sends `most` pieces to an app that reads nothing at first. Then closes the server, or gives up if the
 * answer never ends. Returns how many pieces the server could send meanwhile, and what the app got.
 */
async function answerSlowApp(most: number) {
  let sent = 0;
  let result = '';
  let shut = () => {};
  await withServer(() => {
    shut();
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (sent === most) return controller.close();
          sent++;
          controller.enqueue(new Uint8Array(PIECE));
        },
      }, { highWaterMark: 0 }),
    );
  }, async (server) => {
    const way = gateway(server.port);
    shut = way.shut;
    let received = 0;
    const ended = Promise.withResolvers<string>();
    const call = request({
      host: '127.0.0.1',
      port: way.port,
      rejectUnauthorized: false,
      agent: false,
    }, (answer) => {
      answer.on('data', (data) => received += data.length);
      answer.on('end', () => ended.resolve(`whole ${received / PIECE}`));
      answer.on('close', () => ended.resolve('cut'));
      answer.on('error', () => ended.resolve('cut'));
    });
    call.on('error', () => ended.resolve('cut'));
    call.end();
    // Until every buffer on the way is full, or everything is sent.
    for (let before = -1; before !== sent || !sent;) {
      before = sent;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (most === Infinity) call.destroy();
    const closed = server.close();
    // Time for `close` to cut the connection, if it does not wait for the answer to leave.
    await new Promise((resolve) => setTimeout(resolve, 200));
    way.open();
    result = await happens('end', ended.promise);
    await happens('close', closed);
    way.close();
  });
  return { sent, result };
}

Deno.test('close waits until an answer has left, also to a slow app', async () => {
  // How much fits on the way. An answer that ends just before is still in the buffers of the server.
  const { sent: full } = await answerSlowApp(Infinity);
  for (const most of [full - 1, full - 2, full - 3]) {
    assertEquals(await answerSlowApp(most), {
      sent: most,
      result: `whole ${most}`,
    });
  }
});

for (const method of ['HEAD', 'DELETE']) {
  Deno.test(`close sends the answer to ${method}`, async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await withServer(async () => {
      entered.resolve();
      await release.promise;
      if (method === 'DELETE') throw new Error('fails');
      return new Response('x');
    }, async (server, get) => {
      const answer = get('/', { method });
      await entered.promise;
      const closed = server.close();
      release.resolve();
      assertEquals((await answer).status, method === 'DELETE' ? 500 : 200);
      await happens('close', closed);
    });
  });
}

Deno.test('one address cannot hold more connections than its share', async () => {
  await withServer(
    () => new Response('ok'),
    async (server, get) => {
      const open = () =>
        Deno.connect({ hostname: '127.0.0.1', port: server.port });
      const held = [await open(), await open(), await open()];
      // Without the limit this would work, because the held ones are only silent.
      await assertRejects(() => get('/'));
      // The others stay, and a place that becomes free can be used.
      let ended = 0;
      const waits = held.map((one) =>
        one.read(new Uint8Array(1)).catch(() => null).then(() => ended++)
      );
      await assertRejects(() => get('/'));
      assertEquals(ended, 0);
      held[0].close();
      let answer = '';
      for (let tries = 0; !answer && tries < 100; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        answer = await get('/').then((one) => one.text(), () => '');
      }
      assertEquals(answer, 'ok');
      held[1].close();
      held[2].close();
      await Promise.all(waits);
    },
    first,
    { perAddress: 3 },
  );
});

Deno.test('a family behind one address has room', async () => {
  await withServer(() => new Response('ok'), async (server) => {
    const sockets = await Promise.all(
      Array.from(
        { length: 60 },
        () =>
          new Promise<ReturnType<typeof connect>>((resolve, reject) => {
            const socket = connect({
              host: '127.0.0.1',
              port: server.port,
              rejectUnauthorized: false,
            });
            socket.once('secureConnect', () => resolve(socket));
            socket.once('error', reject);
          }),
      ),
    );
    for (const socket of sockets) socket.destroy();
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
