import {
  assert,
  assertEquals,
  assertInstanceOf,
  assertRejects,
} from '@std/assert';
import type { ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:tls';
import {
  createLinkCredential,
  pinOfCertificate,
} from '#altay/net/certificate.ts';
import { MAX_BODY_BYTES, MAX_ENROLL_BYTES } from '#altay/net/link-calls.ts';
import {
  answerDeadline,
  callDeadline,
  Connection,
  connectPinned,
  enroll,
  type Exchange,
  LinkClient,
  timeToSend,
} from '#altay/net/link-client.ts';
import { placeOf, urlOf } from '#altay/net/link-address.ts';
import {
  type LinkEnding,
  LinkError,
  LinkFailure,
} from '#altay/net/link-error.ts';
import {
  linkTarget,
  queryInput,
  startLinkServer,
  STRANGERS_PER_ADDRESS,
} from '#altay/net/link-server.ts';
import { Pairing } from '#altay/net/pairing.ts';
import type { LinkPeer } from '#altay/net/pairing-code.ts';
import { HomeDns, NAME } from '../program/network.ts';
import {
  defaults,
  emptyState,
  FACADE,
  type Fixture,
  HOME,
  MemoryPairingStore,
  OneByOne,
  raw,
  RUN,
  withLink,
} from './link-fixture.ts';
import { Cable } from '../program/cable.ts';
import { happens } from './wait.ts';

async function refused(work: Promise<unknown>): Promise<string> {
  const error = await assertRejects(() => work);
  assert(
    error instanceof LinkError || error instanceof LinkFailure,
    String(error),
  );
  return error instanceof LinkError ? error.code : error.reason;
}

const paths: [string, string][] = [
  ['POST', 'hello'],
  ['POST', 'changes'],
  ['POST', 'push'],
  ['GET', 'all'],
  ['POST', 'merge'],
  ['POST', 'resume'],
  ['GET', 'tls'],
  ['PUT', 'tls'],
  ['GET', 'enroll'],
  ['POST', 'enroll?again'],
  ['POST', 'enroll/'],
  ['POST', 'other'],
];

function codeOf({ peer, pairing }: Fixture) {
  return { ...peer, secret: pairing.createSecret() };
}

Deno.test('pairing, then a session, over real connections', async () => {
  const seen: unknown[] = [];
  await withLink({
    handlers: {
      hello: (state) => {
        seen.push(state);
        return { filled: true, ...emptyState() };
      },
      changes: (request) => {
        seen.push(request);
        return {
          entries: [{ at: `${RUN}.1`, type: 'started' }],
          through: `${RUN}.1`,
          head: `${RUN}.1`,
          ask: 4,
          time: 70_000,
          seen: [{ device: HOME, time: 60_000 }],
          seenTo: 3,
        };
      },
      all: (request) => {
        seen.push(request);
        return {
          devices: [],
          removed: { devices: [HOME], collections: [], cleared: [] },
          revisions: [],
          refused: [],
          next: null,
        };
      },
    },
  }, async (link) => {
    const result = await enroll(codeOf(link), link.home, HOME);
    assertEquals(result, { node: FACADE, peer: link.peer });
    const client = link.client();
    const hello = await client.hello(emptyState());
    assertEquals([hello.protocol, hello.filled], [1, true]);
    const page = await client.call('changes', {
      after: null,
      rejected: [`${RUN}.7`],
      seenTo: 2,
    });
    assertEquals(page.entries, [{ at: `${RUN}.1`, type: 'started' }]);
    assertEquals([page.ask, page.seen, page.seenTo], [
      4,
      [{ device: HOME, time: 60_000 }],
      3,
    ]);
    const all = await client.call('all', { cursor: 'a b&c'.replace(' ', '+') });
    assertEquals(all.removed.devices, [HOME]);
    assertEquals(await client.call('getTls', {}), {
      state: 'none',
      name: null,
      chain: null,
      keyPin: null,
      notAfter: null,
      error: null,
      nextTry: null,
    });
    assertEquals(seen, [
      emptyState(),
      { after: null, rejected: [`${RUN}.7`], seenTo: 2 },
      { cursor: 'a+b&c' },
    ]);
  });
});

Deno.test('an unknown client reaches enroll and nothing else', async () => {
  let calls = 0;
  const count = () => {
    calls++;
    throw new Error('must not be called');
  };
  const handlers = {
    hello: count,
    changes: count,
    push: count,
    all: count,
    merge: count,
    resume: count,
    getTls: count,
    putTls: count,
  };
  const stranger = await createLinkCredential();
  for (const paired of [false, true]) {
    await withLink({ handlers, paired }, async ({ peer }) => {
      for (const [method, path] of paths) {
        const answer = await raw(peer, stranger, {
          method,
          path: '/link/v1/' + path,
        });
        assertEquals([path, answer.status, answer.error], [
          path,
          401,
          'unauthorized',
        ]);
      }
    });
  }
  assertEquals(calls, 0);
});

Deno.test('a client without a certificate gets nothing, also not enroll', async () => {
  await withLink({}, async (link) => {
    const secret = link.pairing.createSecret();
    const answer = await raw(link.peer, {}, {
      path: '/link/v1/enroll',
      body: JSON.stringify({ secret, node: HOME, protocols: [1] }),
    });
    assertEquals(answer.status, 401);
    assertEquals(link.store.state.peer, null);
    assertEquals(link.store.state.secret?.wrong, 0);
  });
});

Deno.test('a stranger is refused before the body of its request arrives', async () => {
  await withLink({ paired: true }, async ({ peer }) => {
    const stranger = await createLinkCredential();
    // The announced body never comes. An answer shows that nobody waited for it.
    for (const [path, status] of [['hello', 401], ['enroll', 409]] as const) {
      const socket = await connectPinned(
        peer,
        stranger,
        AbortSignal.timeout(10_000),
      );
      socket.write(
        `POST /link/v1/${path} HTTP/1.1\r\nHost: x\r\nContent-Length: 50\r\n\r\n`,
      );
      const first = await new Promise((resolve, reject) => {
        socket.once('data', (data) => resolve(String(data).slice(9, 12)));
        socket.once('close', () => reject(new Error('closed')));
      });
      assertEquals(first, String(status));
      socket.destroy();
    }
  });
});

Deno.test('Home sends nothing to a Facade with another key', async () => {
  await withLink({}, async (link) => {
    const secret = link.pairing.createSecret();
    const other = pinOfCertificate((await createLinkCredential()).cert);
    const code = { url: link.peer.url, pin: other, secret };
    assertEquals(await refused(enroll(code, link.home, HOME)), 'wrong_peer');
    assertEquals(
      await refused(
        new OneByOne(
          new LinkClient({ ...link.peer, pin: other }, link.home),
        ).hello(
          emptyState(),
        ),
      ),
      'wrong_peer',
    );
    assertEquals(link.store.state.peer, null);
    assertEquals(link.store.state.secret?.wrong, 0);
  });
});

Deno.test('TLS 1.2 is refused', async () => {
  await withLink({ paired: true }, async ({ peer, home }) => {
    const result = await new Promise((resolve) => {
      const socket = connect({
        host: '127.0.0.1',
        port: Number(new URL(peer.url).port),
        ...home,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
      });
      socket.once('secureConnect', () => {
        resolve('connected');
        socket.destroy();
      });
      socket.once('error', () => resolve('refused'));
    });
    assertEquals(result, 'refused');
  });
});

Deno.test('the first hello ends the use of the secret', async () => {
  await withLink({}, async (link) => {
    const code = codeOf(link);
    await enroll(code, link.home, HOME);
    // The answer was lost: the same call again.
    assertEquals((await enroll(code, link.home, HOME)).node, FACADE);
    const stranger = await createLinkCredential();
    assertEquals(await refused(enroll(code, stranger, HOME)), 'paired');
    await link.client().hello(emptyState());
    assertEquals(link.store.state.secret, null);
    assertEquals(await refused(enroll(code, link.home, HOME)), 'paired');
  });
});

Deno.test('a call without the present session changes nothing', async () => {
  let pushes = 0;
  await withLink({
    paired: true,
    handlers: { push: () => (pushes++, { processed: null }) },
  }, async ({ client, peer, home, server }) => {
    const page = {
      after: null,
      entries: [],
      through: null,
      head: null,
      answers: 0,
    };
    const [older, newer] = [client(), client()];
    assertEquals(await refused(older.call('push', page)), 'hello_needed');
    await older.hello(emptyState());
    await older.call('push', page);
    await newer.hello(emptyState());
    assertEquals(await refused(older.call('push', page)), 'hello_needed');
    await newer.call('push', page);
    const body = JSON.stringify(page);
    for (const headers of [{}, { 'altay-session': '' }]) {
      const answer = await raw(peer, home, {
        path: '/link/v1/push',
        headers: headers as Record<string, string>,
        body,
      });
      assertEquals([answer.status, answer.error], [409, 'hello_needed']);
    }
    server.endSession();
    assertEquals(await refused(newer.call('push', page)), 'hello_needed');
    assertEquals(pushes, 2);
  });
});

Deno.test('hello ends a call that is still waiting', async () => {
  const waiting = Promise.withResolvers<void>();
  let after: boolean | undefined;
  await withLink({
    paired: true,
    handlers: {
      changes: async (_request, call) => {
        waiting.resolve();
        await new Promise<void>((resolve) =>
          call.signal.addEventListener('abort', () => resolve())
        );
        after = call.current();
        return {
          entries: [],
          through: null,
          head: null,
          ask: 0,
          time: 1,
          seen: [],
          seenTo: 0,
        };
      },
    },
  }, async ({ client }) => {
    const [older, newer] = [client(), client()];
    await older.hello(emptyState());
    const call = refused(
      older.call('changes', { after: null, rejected: [], seenTo: 0 }),
    );
    await waiting.promise;
    await newer.hello(emptyState());
    assertEquals(await call, 'hello_needed');
    assertEquals(after, false);
  });
});

Deno.test('of two hellos at once only the later one counts', async () => {
  const first = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let hellos = 0;
  await withLink({
    paired: true,
    handlers: {
      hello: async () => {
        if (hellos++ === 0) {
          first.resolve();
          await release.promise;
        }
        return { filled: true, ...emptyState() };
      },
    },
  }, async ({ client }) => {
    const [older, newer] = [client(), client()];
    const early = refused(older.hello(emptyState()));
    await first.promise;
    await newer.hello(emptyState());
    release.resolve();
    assertEquals(await early, 'hello_needed');
    await newer.call('getTls', {});
  });
});

Deno.test('an answer is not given to a Home that was unpaired meanwhile', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await withLink({
    paired: true,
    handlers: {
      all: async () => {
        entered.resolve();
        await release.promise;
        return {
          devices: [],
          removed: { devices: [], collections: [], cleared: [] },
          revisions: [],
          refused: [],
          next: null,
        };
      },
    },
  }, async ({ client, pairing }) => {
    const home = client();
    await home.hello(emptyState());
    const call = refused(home.call('all', { cursor: null }));
    await entered.promise;
    pairing.unpair();
    release.resolve();
    assertEquals(await call, 'unauthorized');
    assertEquals(await refused(home.hello(emptyState())), 'unauthorized');
  });
});

/** A Facade that answers in an order of the test's choice. */
async function withScript(
  answer: (path: string) => Promise<[status: number, body: unknown]>,
  run: (client: OneByOne) => Promise<void>,
) {
  const facade = await createLinkCredential();
  const server = createServer(
    { ...facade, minVersion: 'TLSv1.3' },
    async (request, response) => {
      const [status, body] = await answer(request.url!.slice(9));
      response.writeHead(status).end(JSON.stringify(body));
    },
  );
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve())
  );
  const { port } = server.address() as AddressInfo;
  const peer = {
    url: `https://127.0.0.1:${port}`,
    pin: pinOfCertificate(facade.cert),
  };
  try {
    const own = await createLinkCredential();
    await run(new OneByOne(new LinkClient(peer, own)));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const helloAnswer = (session: string) => ({
  protocol: 1,
  session: session.repeat(26),
  filled: true,
  ...emptyState(),
});

Deno.test('a late answer to an older hello does not replace the session', async () => {
  const arrived = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  let hellos = 0;
  await withScript(async (path) => {
    if (path !== 'hello') {
      return [200, { processed: null }];
    }
    if (hellos++ > 0) return [200, helloAnswer('b')];
    arrived.resolve();
    await late.promise;
    return [200, helloAnswer('a')];
  }, async (client) => {
    const older = refused(client.hello(emptyState()));
    await arrived.promise;
    const { session } = await client.hello(emptyState());
    const call = client.call('push', {
      after: null,
      entries: [],
      through: null,
      head: null,
      answers: 0,
    });
    late.resolve();
    assertEquals(await older, 'hello_needed');
    assertEquals(session, 'b'.repeat(26));
    // The session of the newer one is still in use.
    assertEquals(await call, { processed: null });
  });
});

Deno.test('a refusal from an ended session does not count either', async () => {
  const arrived = Promise.withResolvers<void>();
  const again = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  let hellos = 0;
  await withScript(async (path) => {
    if (path === 'hello') {
      if (++hellos === 2) again.resolve();
      return [200, helloAnswer('a')];
    }
    arrived.resolve();
    await late.promise;
    return [409, { error: 'wrong_cut', processed: `${RUN}.3` }];
  }, async (client) => {
    await client.hello(emptyState());
    const call = refused(client.call('getTls', {}));
    await arrived.promise;
    const next = client.hello(emptyState());
    await again.promise;
    late.resolve();
    assertEquals(await call, 'hello_needed');
    await next;
  });
});

Deno.test('without an address nothing is sent', async () => {
  await withLink({ paired: true }, async ({ peer, home }) => {
    const client = new OneByOne(new LinkClient({ ...peer, url: null }, home));
    assertEquals(await refused(client.hello(emptyState())), 'no_address');
  });
});

Deno.test('the address can be a name, and `lookup` says where it leads', async () => {
  await withLink({}, async ({ peer, pairing, home, store }) => {
    const { port } = placeOf(peer.url);
    const dns = new HomeDns();
    const code = { ...peer, secret: pairing.createSecret() };
    const at = (address: string) => ({
      ...code,
      url: urlOf({ address, port }),
    });
    const nowhere = enroll(at('no.example.org'), home, HOME, dns.lookup);
    assertEquals(await refused(nowhere), 'unreachable');
    await enroll(at(NAME), home, HOME, dns.lookup);
    assertEquals(store.state.peer?.node, HOME);
    assertEquals(dns.asked, ['no.example.org', NAME]);
  });
});

Deno.test('the link works over IPv6', async () => {
  const facade = await createLinkCredential();
  const home = await createLinkCredential();
  const pairing = new Pairing(new MemoryPairingStore(), FACADE);
  const server = await startLinkServer({
    hostname: '::1',
    port: 0,
    credential: facade,
    pairing,
    handlers: defaults,
    listen: () => () => {},
  });
  try {
    const url = urlOf({ address: '::1', port: server.port });
    const pin = pinOfCertificate(facade.cert);
    const secret = pairing.createSecret();
    const { peer } = await enroll({ url, pin, secret }, home, HOME);
    await new OneByOne(new LinkClient(peer, home)).hello(emptyState());
  } finally {
    await server.close();
  }
});

Deno.test('an answer that is none does not leave the call waiting', async () => {
  const facade = await createLinkCredential();
  const server = createServer({ ...facade, minVersion: 'TLSv1.3' });
  server.on('request', (request) =>
    request.socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n' +
        'Upgrade: websocket\r\n\r\n',
    ));
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve())
  );
  const { port } = server.address() as AddressInfo;
  const peer = {
    url: `https://127.0.0.1:${port}`,
    pin: pinOfCertificate(facade.cert),
  };
  const own = await createLinkCredential();
  const client = new OneByOne(new LinkClient(peer, own));
  const stop = new AbortController();
  const call = refused(client.hello(emptyState(), stop.signal));
  setTimeout(() => stop.abort(), 500);
  try {
    assertEquals(await happens('the end of the call', call), 'unreachable');
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

for (const ending of ['hello', 'unpair'] as const) {
  Deno.test(`a handler that fails after ${ending} is not heard`, async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const failures = [
      new LinkError('wrong_cut', `${RUN}.3`),
      new Error('disk'),
    ];
    let calls = 0;
    await withLink({
      paired: true,
      handlers: {
        changes: async () => {
          const error = failures[calls++];
          if (calls === failures.length) entered.resolve();
          await release.promise;
          throw error;
        },
      },
    }, async ({ client, pairing, peer, home, reports }) => {
      const { session } = await client().hello(emptyState());
      const work = failures.map(() =>
        raw(peer, home, {
          path: '/link/v1/changes',
          headers: { 'altay-session': session },
          body: '{"after":null,"rejected":[],"seenTo":0}',
        })
      );
      await entered.promise;
      if (ending === 'hello') await client().hello(emptyState());
      else pairing.unpair();
      release.resolve();
      const code = ending === 'hello' ? 'hello_needed' : 'unauthorized';
      for (const answer of await Promise.all(work)) {
        assertEquals([answer.error, 'processed' in answer], [code, false]);
      }
      // Only Home does not hear of it. The disk is still broken.
      assertEquals(reports, [['changes', failures[1]]]);
    });
  });
}

/**
 * Connects with a key that is not paired and stays silent. The server's own time for that is longer than
 * `happens` waits, so only the limit can end it.
 */
async function silent(peer: LinkPeer) {
  const socket = await connectPinned(
    peer,
    await createLinkCredential(),
    AbortSignal.timeout(10_000),
  );
  const state = { open: true };
  socket.on('error', () => {});
  const ended = new Promise<void>((resolve) =>
    socket.once('close', () => {
      state.open = false;
      resolve();
    })
  );
  return { state, ended, close: () => socket.destroy() };
}

Deno.test('strangers who hold connections do not keep Home out', async () => {
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await withLink({
    paired: true,
    handlers: {
      changes: async () => {
        waiting.resolve();
        await release.promise;
        return {
          entries: [],
          through: null,
          head: null,
          ask: 0,
          time: 1,
          seen: [],
          seenTo: 0,
        };
      },
    },
  }, async ({ client, peer }) => {
    const home = client();
    await home.hello(emptyState());
    const call = home.call('changes', { after: null, rejected: [], seenTo: 0 });
    await waiting.promise;
    const strangers = [];
    for (let i = 0; i < STRANGERS_PER_ADDRESS * 3; i++) {
      strangers.push(await silent(peer));
    }
    // The oldest ones have to go.
    await happens(
      'the end of the oldest',
      Promise.all(
        strangers.slice(0, -STRANGERS_PER_ADDRESS).map(({ ended }) => ended),
      ),
    );
    assertEquals(
      strangers.filter(({ state }) => state.open).length,
      STRANGERS_PER_ADDRESS,
    );
    // Home is older than all of them, but it is no stranger. And it can still connect.
    await home.call('getTls', {});
    release.resolve();
    assertEquals((await call).ask, 0);
    for (const one of strangers) one.close();
    await Promise.all(strangers.map(({ ended }) => ended));
  });
});

Deno.test('refusals keep their code, and unexpected failures say nothing', async () => {
  await withLink({
    paired: true,
    handlers: {
      push: () => {
        throw new LinkError('wrong_cut', `${RUN}.3`);
      },
      merge: () => {
        throw new LinkError('storage_full');
      },
      resume: () => {
        throw new Error('private detail');
      },
    },
  }, async ({ client, peer, home, reports }) => {
    const link = client();
    const { session } = await link.hello(emptyState());
    const error = await assertRejects(() =>
      link.call('push', {
        after: null,
        entries: [],
        through: null,
        head: null,
        answers: 0,
      })
    );
    assertInstanceOf(error, LinkError);
    assertEquals([error.code, error.processed], ['wrong_cut', `${RUN}.3`]);
    assertEquals(
      await refused(link.call('merge', {
        home: `${RUN}.1`,
        entries: [],
        rejected: [],
        revisions: [],
      })),
      'storage_full',
    );
    const answer = await raw(peer, home, {
      path: '/link/v1/resume',
      headers: { 'altay-session': session },
      body: JSON.stringify({
        home: `${RUN}.1`,
        facade: null,
        runs: [],
        salt: `${'A'.repeat(43)}=`,
      }),
    });
    assertEquals(answer, {
      status: 500,
      error: 'internal',
      message: 'internal error',
    });
    assertEquals(reports.length, 1);
    assertEquals(reports[0][0], 'resume');
  });
});

Deno.test('a body that is too large, broken or of the wrong shape is refused', async () => {
  let pushes = 0;
  await withLink({
    paired: true,
    handlers: { push: () => (pushes++, { processed: null }) },
  }, async ({ client, peer, home }) => {
    const { session } = await client().hello(emptyState());
    const push = (body: string | Uint8Array, extra = {}) =>
      raw(peer, home, {
        path: '/link/v1/push',
        headers: { 'altay-session': session, ...extra },
        body,
      });
    const good = '{"after":null,"entries":[],"through":null,"head":null,' +
      '"answers":0,"unknown":1';
    assertEquals((await push(good + '}')).status, 200);
    const pad = (size: number) =>
      good + ',"x":"' +
      'x'.repeat(size - good.length - 8) + '"}';
    assertEquals((await push(pad(MAX_BODY_BYTES))).status, 200);
    assertEquals(pushes, 2);
    for (
      const body of [
        good,
        '',
        'null',
        '[]',
        good.replace('"answers":0', '"answers":-1') + '}',
        good.replace('"entries":[]', '"entries":[{"at":"x"}]') + '}',
        Uint8Array.of(0x22, 0xff, 0x22),
      ]
    ) {
      const answer = await push(body);
      assertEquals([answer.status, answer.error], [400, 'bad_request']);
    }
    assertEquals(pushes, 2);
  });
});

Deno.test('more than the limit is never read', async () => {
  await withLink({ paired: true }, async ({ client, peer, home }) => {
    const { session } = await client().hello(emptyState());
    const socket = await connectPinned(
      peer,
      home,
      AbortSignal.timeout(10_000),
    );
    socket.on('error', () => {});
    socket.write(
      `POST /link/v1/push HTTP/1.1\r\nHost: x\r\nAltay-Session: ${session}\r\n` +
        `Content-Length: ${MAX_BODY_BYTES + 1}\r\n\r\n`,
    );
    const first = await new Promise((resolve) =>
      socket.once('data', (data) => resolve(String(data).slice(9, 12)))
    );
    assertEquals(first, '400');
    socket.destroy();
  });
});

Deno.test('enroll takes only a small body', async () => {
  await withLink({}, async (link) => {
    const secret = link.pairing.createSecret();
    const stranger = await createLinkCredential();
    const answer = await raw(link.peer, stranger, {
      path: '/link/v1/enroll',
      headers: { 'transfer-encoding': 'chunked' },
      body: JSON.stringify({
        secret,
        node: HOME,
        protocols: [1],
        x: 'x'.repeat(MAX_ENROLL_BYTES),
      }),
    });
    assertEquals([answer.status, answer.error], [400, 'bad_request']);
    assertEquals(link.store.state.peer, null);
  });
});

Deno.test('a Facade that gives no answer', async (t) => {
  await t.step('is not there', async () => {
    let gone: OneByOne | undefined;
    await withLink({ paired: true }, ({ client }) => {
      gone = client();
      return Promise.resolve();
    });
    assertEquals(await refused(gone!.hello(emptyState())), 'unreachable');
  });
  await t.step('is given up by the caller', async () => {
    const entered = Promise.withResolvers<void>();
    await withLink({
      paired: true,
      handlers: {
        hello: async (_state, call) => {
          entered.resolve();
          await new Promise<void>((resolve) =>
            call.signal.addEventListener('abort', () => resolve())
          );
          return { filled: true, ...emptyState() };
        },
      },
    }, async ({ client }) => {
      const stop = new AbortController();
      const call = refused(client().hello(emptyState(), stop.signal));
      await entered.promise;
      stop.abort();
      assertEquals(await call, 'unreachable');
    });
  });
  await t.step('answers something else', async () => {
    await withLink({
      paired: true,
      // deno-lint-ignore no-explicit-any
      handlers: { hello: () => ({ filled: 'yes' }) as any },
    }, async ({ client }) => {
      assertEquals(await refused(client().hello(emptyState())), 'bad_answer');
    });
  });
});

Deno.test('close ends waiting calls and waits for their handlers', async () => {
  const entered = Promise.withResolvers<void>();
  let finished = false;
  await withLink({
    paired: true,
    handlers: {
      changes: async (_request, call) => {
        entered.resolve();
        await new Promise<void>((resolve) =>
          call.signal.addEventListener('abort', () => resolve())
        );
        finished = true;
        return {
          entries: [],
          through: null,
          head: null,
          ask: 0,
          time: 1,
          seen: [],
          seenTo: 0,
        };
      },
    },
  }, async ({ client, server }) => {
    const home = client();
    await home.hello(emptyState());
    const call = refused(
      home.call('changes', { after: null, rejected: [], seenTo: 0 }),
    );
    await entered.promise;
    await server.close();
    assert(finished);
    assert(['hello_needed', 'unreachable'].includes(await call));
  });
});

Deno.test('linkTarget takes the path as it was sent', () => {
  assertEquals(linkTarget('/link/v1/all?cursor=a?b'), {
    path: 'all',
    query: 'cursor=a?b',
  });
  assertEquals(linkTarget('/link/v1/%65nroll'), {
    path: '%65nroll',
    query: null,
  });
  for (
    const url of [undefined, '/', '/link/v2/all', 'https://x/link/v1/all']
  ) assertEquals(linkTarget(url), null);
});

Deno.test('queryInput reads the cursor of all, and nothing for other calls', () => {
  assertEquals(queryInput('all', 'cursor=a%2Bb'), { cursor: 'a+b' });
  assertEquals(queryInput('all', null), { cursor: null });
  assertEquals(queryInput('getTls', 'cursor=a'), {});
});

Deno.test('deadlines leave room for a page and for the work of the Facade', () => {
  assertEquals(callDeadline('hello'), 30_000);
  assertEquals(callDeadline('enroll'), 30_000);
  assertEquals(callDeadline('merge'), 300_000);
  for (const name of ['changes', 'push', 'merge'] as const) {
    assertEquals(answerDeadline(name), 30_000);
  }
  assertEquals(answerDeadline('resume'), 300_000);
  // The usual change is a few thousand bytes, and shows a dead line soon.
  assertEquals([timeToSend(0), timeToSend(4000)], [0, 2000]);
  assert(timeToSend(MAX_BODY_BYTES) > callDeadline('push'));
});

Deno.test('a failure says how far the call came', async (t) => {
  const facade = await createLinkCredential();
  const home = await createLinkCredential();
  const pin = pinOfCertificate(facade.cert);
  const soon = () => AbortSignal.timeout(300);
  const endOf = async (work: Promise<unknown>) => {
    const error = await assertRejects(() => work, LinkFailure);
    assertEquals(error.reason, 'unreachable');
    return error.message;
  };
  const says = (ending: LinkEnding) =>
    new LinkFailure('unreachable', ending).message;
  const at = (port: number) => ({ url: `https://127.0.0.1:${port}`, pin });

  await t.step('the name leads nowhere', async () => {
    const peer = { ...at(1), url: 'https://no.example.org:1' };
    const { lookup } = new HomeDns();
    const work = connectPinned(peer, home, soon(), lookup);
    assertEquals(await endOf(work), says('no_address_found'));
  });
  await t.step('nobody listens', async () => {
    const listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
    const { port } = listener.addr;
    listener.close();
    const work = connectPinned(at(port), home, soon());
    assertEquals(await endOf(work), says('refused'));
  });
  await t.step('a connection, and then silence', async () => {
    using listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
    const accepted = listener.accept();
    const work = connectPinned(at(listener.addr.port), home, soon());
    assertEquals(await endOf(work), says('silent'));
    (await accepted).close();
  });
  await t.step('a connection that breaks', async () => {
    using listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
    void listener.accept().then((one) => one.close());
    const work = connectPinned(
      at(listener.addr.port),
      home,
      AbortSignal.timeout(10_000),
    );
    assertEquals(await endOf(work), says('broken'));
  });
  const call = { method: 'GET', path: 'all' };
  const ask = async (
    port: number,
    options: Exchange,
    signal = new AbortController().signal,
  ) => {
    const connection = await Connection.open(at(port), home, signal);
    try {
      return await connection.request(options);
    } finally {
      connection.close();
    }
  };
  /** A Facade that does this with every request. */
  const withServer = async (
    answer: (response: ServerResponse) => void,
    work: (port: number) => Promise<void>,
  ) => {
    const server = createServer({ ...facade, minVersion: 'TLSv1.3' });
    server.on('request', (_request, response) => answer(response));
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve())
    );
    try {
      await work((server.address() as AddressInfo).port);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  };
  await t.step('the connection breaks within the answer', async () => {
    const half = (response: ServerResponse) => {
      response.writeHead(200, { 'content-length': 100 });
      response.write('{"half":', () => response.destroy());
    };
    await withServer(half, async (port) => {
      const work = ask(port, { ...call, deadline: 10_000 });
      assertEquals(await endOf(work), says('broken'));
    });
  });
  await t.step('the call is sent, and no answer comes', async () => {
    await withServer(() => {}, async (port) => {
      for (
        const limit of [
          { deadline: 1_000 },
          { deadline: 10_000, answerWithin: 1_000 },
        ]
      ) {
        const work = ask(port, { ...call, ...limit });
        assertEquals(await endOf(work), says('no_answer'));
      }
      // As `enroll` does it: one limit for the connection and the call.
      const late = ask(
        port,
        { ...call, deadline: 10_000 },
        AbortSignal.timeout(1_000),
      );
      assertEquals(await endOf(late), says('no_answer'));
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 300);
      const work = ask(port, { ...call, deadline: 10_000 }, stop.signal);
      assertEquals(await endOf(work), says('given_up'));
    });
  });
});

Deno.test('a call lasts as long as something comes, and no longer', async () => {
  const facade = await createLinkCredential();
  const home = await createLinkCredential();
  /** What the Facade does once it has the whole request. */
  let work: (response: ServerResponse) => Promise<void>;
  const server = createServer({ ...facade, minVersion: 'TLSv1.3' });
  server.on('request', (request, response) => {
    request.on('end', () => void work(response));
    request.resume();
  });
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve())
  );
  const { port } = server.address() as AddressInfo;
  const pin = pinOfCertificate(facade.cert);
  const ask = async (body: unknown) => {
    const connection = await Connection.open(
      { url: `https://127.0.0.1:${port}`, pin },
      home,
      new AbortController().signal,
    );
    try {
      return await connection.request({
        method: 'POST',
        path: 'push',
        body,
        deadline: 60_000,
        answerWithin: 1000,
      });
    } finally {
      connection.close();
    }
  };
  const wait = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  try {
    // Slow, but it goes on.
    work = async (response) => {
      response.writeHead(200);
      for (const piece of ['{"a"', ':', '[1', ',2', ',3', ']}']) {
        response.write(piece);
        await wait(400);
      }
      response.end();
    };
    assertEquals(await ask({}), { a: [1, 2, 3] });
    // The line dies within the answer.
    work = (response) => {
      response.writeHead(200);
      response.write('{"a":');
      return Promise.resolve();
    };
    const dead = await happens(
      'the end',
      assertRejects(() => ask({}), LinkFailure),
    );
    const noAnswer = new LinkFailure('unreachable', 'no_answer').message;
    assertEquals(dead.message, noAnswer);
    // A slow line needs time for what Home sends.
    work = async (response) => {
      await wait(2000);
      response.end('{}');
    };
    assertEquals(await ask({ text: 'x'.repeat(10_000) }), {});
    const late = await assertRejects(() => ask({}), LinkFailure);
    assertEquals(late.message, noAnswer);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

/** The same Facade, behind a cable that counts the connections. */
async function counted(
  { peer, home }: Fixture,
  work: (client: LinkClient, made: () => number) => Promise<void>,
): Promise<void> {
  using cable = new Cable();
  cable.target = { hostname: '127.0.0.1', port: placeOf(peer.url).port };
  const url = urlOf({ address: '127.0.0.1', port: cable.port });
  await work(new LinkClient({ ...peer, url }, home), () => cable.made);
}

const CHANGES = { after: null, rejected: [], seenTo: 0 };

Deno.test('all calls of a visit go over one connection, also after a refusal', async () => {
  const handlers = {
    push: () => {
      throw new LinkError('wrong_cut', `${RUN}.3`);
    },
  };
  const push = { after: null, entries: [], through: null, head: null };
  await withLink({ paired: true, handlers }, async (link) => {
    await counted(link, async (client, made) => {
      await client.visit(async (calls) => {
        await calls.hello(emptyState());
        await calls.call('changes', CHANGES);
        const refusal = calls.call('push', { ...push, answers: 0 });
        assertEquals(await refused(refusal), 'wrong_cut');
        // The session ends, and Home begins another one at once.
        link.server.endSession();
        const ended = calls.call('changes', CHANGES);
        assertEquals(await refused(ended), 'hello_needed');
        await calls.hello(emptyState());
        await calls.call('changes', CHANGES);
        await calls.call('getTls', {});
      });
      assertEquals(made(), 1);
      // The session outlives the connection.
      await client.visit((calls) => calls.call('changes', CHANGES));
      assertEquals(made(), 2);
    });
  });
});

Deno.test('Home may take its time between two calls of a visit', async () => {
  await withLink({ paired: true }, async (link) => {
    await counted(link, async (client, made) => {
      await client.visit(async (calls) => {
        await calls.hello(emptyState());
        // Longer than the 5 seconds that a server of Node waits by itself.
        await new Promise((resolve) => setTimeout(resolve, 7_000));
        await calls.call('changes', CHANGES);
      });
      assertEquals(made(), 1);
    });
  });
});

Deno.test('after a connection has ended, a visit makes no other one', async () => {
  await withLink({ paired: true }, async (link) => {
    await counted(link, async (client, made) => {
      const work = client.visit(async (calls) => {
        await calls.hello(emptyState());
        await link.server.close();
        assertEquals(
          await refused(calls.call('changes', CHANGES)),
          'unreachable',
        );
        await calls.call('changes', CHANGES);
      });
      assertEquals(await refused(work), 'unreachable');
      assertEquals(made(), 1);
    });
  });
});

Deno.test('a connection that breaks within a call fails that call and nothing else', async () => {
  await withLink({
    paired: true,
    handlers: {
      changes: (_request, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    },
  }, async (link) => {
    for (const how of ['cut', 'given up'] as const) {
      using cable = new Cable();
      const { port } = placeOf(link.peer.url);
      cable.target = { hostname: '127.0.0.1', port };
      const url = urlOf({ address: '127.0.0.1', port: cable.port });
      const client = new LinkClient({ ...link.peer, url }, link.home);
      const stop = new AbortController();
      const work = client.visit(async (calls) => {
        await calls.hello(emptyState());
        const call = refused(calls.call('changes', CHANGES));
        setTimeout(() => how === 'cut' ? cable.cut() : stop.abort(), 200);
        assertEquals(await call, 'unreachable');
      }, stop.signal);
      await happens('the end of the visit', work);
      assertEquals(cable.made, 1);
    }
  });
});
