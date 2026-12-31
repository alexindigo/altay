import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertThrows,
} from '@std/assert';
import { X509Certificate } from 'node:crypto';
import { revokeCertificate } from '#altay/net/acme/revoke.ts';
import {
  createPrivateKeyPem,
  type Credential,
  pinOfPrivateKey,
} from '#altay/net/certificate.ts';
import { LinkError } from '#altay/net/link-error.ts';
import { DIRECTORIES, withAnswer } from '#altay/net/public-certificate.ts';
import { withCertificate } from './certificate-fixture.ts';
import {
  createAuthority,
  DAY,
  type FakeCa,
  offlineTest,
  TOKEN,
} from './fake-ca.ts';

const MINUTE = 60_000;

offlineTest('tests of this kind cannot reach the real authority', async () => {
  for (const directory of Object.values(DIRECTORIES)) {
    const { hostname: host } = new URL(directory);
    const { state } = await Deno.permissions.query({ name: 'net', host });
    assertNotEquals(state, 'granted');
  }
});

offlineTest('from the key of Home to a certificate', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, published, ca, clock, reports } = all;
    assertEquals(certificate.status().state, 'none');
    assertEquals(await certificate.step(), null);
    assertEquals(ca.log, []);
    certificate.put(request);
    assertEquals(certificate.status(), {
      state: 'pending',
      name: request.name,
      chain: null,
      keyPin: null,
      notAfter: null,
      error: null,
      nextTry: null,
    });
    const next = await certificate.step();
    const status = certificate.status();
    assertEquals([status.state, status.error], ['ready', null]);
    assertEquals(status.keyPin, pinOfPrivateKey(request.key));
    assertEquals(published, [{ cert: status.chain!, key: request.key }]);
    assertEquals(certificate.credential(), published[0]);
    assert(new X509Certificate(status.chain!).checkHost(request.name));
    // Two thirds of 90 days after it was made.
    const expected = status.notAfter! - 30 * DAY;
    assert(Math.abs(next! - expected) < DAY);
    assert(next! > clock.now);
    assertEquals(reports, []);
  });
});

offlineTest(
  'nothing is asked before the certificate is due, then it is renewed',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, published, ca, clock } = all;
      certificate.put(request);
      const due = (await certificate.step())!;
      const requests = ca.log.length;
      clock.now = due - 1;
      assertEquals(await certificate.step(), due);
      assertEquals(ca.log.length, requests);
      clock.now = due;
      assert((await certificate.step())! > due);
      assertEquals(published.length, 2);
      assertEquals(ca.count('POST /order'), 2);
      assertEquals(ca.count('POST /account'), 1);
      assertEquals(ca.accounts.size, 1);
    });
  },
);

offlineTest(
  'the old certificate is served until the new one is valid',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock } = all;
      certificate.put(request);
      await certificate.step();
      const old = certificate.credential();
      const key = await createPrivateKeyPem();
      certificate.put({ ...request, key });
      assertEquals(certificate.status().state, 'pending');
      assertEquals(certificate.status().keyPin, pinOfPrivateKey(request.key));
      ca.settings.failCheck = 'connection';
      const next = await certificate.step();
      assertEquals(certificate.status().state, 'failed');
      assertEquals(certificate.credential(), old);
      ca.settings.failCheck = undefined;
      clock.now = next! + 1;
      assertEquals(certificate.status().nextTry, 0);
      await certificate.step();
      assertEquals(certificate.status().state, 'ready');
      assertEquals(certificate.status().nextTry, null);
      assertEquals(certificate.status().keyPin, pinOfPrivateKey(key));
    });
  },
);

offlineTest(
  'failed checks are repeated ever more slowly, each with a new order',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock } = all;
      certificate.put(request);
      ca.settings.failCheck = 'dns';
      const delays = [];
      for (let i = 0; i < 5; i++) {
        const next = await certificate.step();
        delays.push(next! - clock.now);
        assertEquals(certificate.status().error, 'dns');
        // Home hears when it is worth asking again.
        assertEquals(certificate.status().nextTry, delays[i]);
        clock.now = next!;
      }
      assertEquals(delays, [
        MINUTE,
        10 * MINUTE,
        100 * MINUTE,
        DAY,
        DAY,
      ]);
      assertEquals(ca.count('POST /order'), 5);
      // The same request again must not shorten the wait.
      ca.log.length = 0;
      clock.now -= 1;
      certificate.put({ ...request });
      await certificate.step();
      assertEquals(ca.log, []);
    });
  },
);

offlineTest(
  'each reason is told once until there is a certificate, and once after a restart',
  async () => {
    await withCertificate(async (all) => {
      const { request, ca, clock, restart, reports } = all;
      const told: [string, number | null][] = [];
      const start = () =>
        restart({
          onFailure: ({ code, validUntil, cause }) => {
            assertEquals(cause, undefined);
            told.push([code, validUntil]);
          },
        });
      let certificate = start();
      certificate.put(request);
      const attempt = async (failCheck?: string) => {
        ca.settings.failCheck = failCheck;
        clock.now = (await certificate.step())!;
      };
      for (const code of ['dns', 'dns', 'connection', 'dns']) {
        await attempt(code);
      }
      assertEquals(told.splice(0), [['dns', null], ['connection', null]]);
      await attempt();
      assertEquals([certificate.status().state, told], ['ready', []]);

      // Now it is due, and the one from before still works.
      const end = certificate.status().notAfter;
      for (let i = 0; i < 3; i++) await attempt('connection');
      assertEquals(told.splice(0), [['connection', end]]);
      // Too early for an attempt, but whoever has started it again looks at the log now.
      certificate = start();
      clock.now--;
      const attempts = ca.count('POST /order');
      await certificate.step();
      assertEquals(ca.count('POST /order'), attempts);
      assertEquals(told.splice(0), [['connection', end]]);

      // What is wanted now is something else.
      certificate.put({ ...request, key: await createPrivateKeyPem() });
      await attempt('connection');
      assertEquals(told, [['connection', end]]);
      assertEquals(reports, []);
    });
  },
);

offlineTest('a failure of Altay itself is told with its cause', async () => {
  await withCertificate(async (all) => {
    const { request, ca, restart, clock } = all;
    const error = new TypeError('sleep');
    const told: unknown[] = [];
    const certificate = restart({
      sleep: () => Promise.reject(error),
      onFailure: (failure) => told.push(failure),
    });
    certificate.put(request);
    clock.now = (await certificate.step())!;
    await certificate.step();
    assertEquals(told, [{ code: 'internal', validUntil: null, cause: error }]);
    assert(ca.log.length > 0);
  });
});

offlineTest(
  'a limit of the authority also holds for a new key and after a restart',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock, restart } = all;
      certificate.put(request);
      ca.settings.before = (path) =>
        path === '/order' ? ca.problem('rateLimited', 429, '7200') : undefined;
      const next = await certificate.step();
      assertEquals(next, clock.now + 7_200_000);
      assertEquals(certificate.status().error, 'rateLimited');
      certificate.put({ ...request, key: await createPrivateKeyPem() });
      ca.log.length = 0;
      assertEquals(await certificate.step(), next);
      assertEquals(await restart().step(), next);
      assertEquals(ca.log, []);
      ca.settings.before = undefined;
      clock.now = next!;
      await certificate.step();
      assertEquals(certificate.status().state, 'ready');
    });
  },
);

offlineTest('an order goes on after a crash', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca, clock, restart, store } = all;
    certificate.put(request);
    ca.settings.before = (path) =>
      path.startsWith('/certificate/')
        ? new Response(null, { status: 502 })
        : undefined;
    clock.now = (await certificate.step())!;
    assert(store.state.order);
    assertEquals(certificate.status().error, 'server');
    ca.settings.before = undefined;
    const again = restart();
    await again.step();
    assertEquals(again.status().state, 'ready');
    assertEquals(ca.count('POST /order'), 1);
    assertEquals(store.state.order, null);
  });
});

offlineTest(
  'an order or account that the authority has forgotten is made again',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock, store } = all;
      certificate.put(request);
      ca.settings.before = (path) =>
        path.startsWith('/finalize/')
          ? new Response(null, { status: 502 })
          : undefined;
      clock.now = (await certificate.step())!;
      ca.settings.before = undefined;
      ca.orders.length = 0;
      clock.now = (await certificate.step())!;
      assertEquals([certificate.status().error, store.state.order], [
        'malformed',
        null,
      ]);
      ca.accounts.clear();
      clock.now = (await certificate.step())!;
      assertEquals(certificate.status().error, 'accountDoesNotExist');
      await certificate.step();
      assertEquals(certificate.status().state, 'ready');
    });
  },
);

offlineTest('port 80 answers only during an attempt', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca, askPort80 } = all;
    const seen: number[] = [];
    ca.settings.before = async (path) => {
      if (path.startsWith('/challenge/')) seen.push(await askPort80());
      return undefined;
    };
    certificate.put(request);
    await certificate.step();
    assertEquals([certificate.status().state, await askPort80()], [
      'ready',
      404,
    ]);
    ca.settings.failCheck = 'dns';
    certificate.put({ ...request, key: await createPrivateKeyPem() });
    await certificate.step();
    assertEquals([certificate.status().state, await askPort80()], [
      'failed',
      404,
    ]);
    assertEquals(seen, [200, 200]);
  });
});

Deno.test('withAnswer keeps the first end of the same answer', () => {
  const answer = { token: 't', authorization: 't.a', until: 5 };
  const order = { url: 'u', answer };
  assertEquals(withAnswer(order, { ...answer, until: 9 }), order);
  assertEquals(withAnswer(order, { ...answer, until: 3 })?.answer?.until, 3);
  const other = { token: 'x', authorization: 'x.a', until: 9 };
  assertEquals(withAnswer(order, other), { url: 'u', answer: other });
  assertEquals(withAnswer(order, null), { url: 'u', answer: null });
  assertEquals(withAnswer(order, undefined), order);
  assertEquals(withAnswer(null, answer), null);
});

/** The authority accepts the answer, but looks at it later and says when to ask again. */
function checkLater(ca: FakeCa, name: string, expires?: string) {
  const url = (path: string) => ca.directory.replace('/directory', path);
  const identifier = { type: 'dns', value: name };
  ca.settings.before = (path) => {
    const id = path.split('/')[2];
    if (path.startsWith('/challenge/')) {
      return Response.json({ type: 'http-01', status: 'processing' });
    }
    if (path.startsWith('/order/')) {
      return Response.json({
        status: 'pending',
        identifiers: [identifier],
        authorizations: [url(`/authorization/${id}`)],
        finalize: url(`/finalize/${id}`),
      }, { headers: { 'retry-after': '120' } });
    }
    if (path.startsWith('/authorization/') && expires) {
      return Response.json({
        status: 'pending',
        identifier,
        expires,
        challenges: [{
          type: 'http-01',
          status: 'pending',
          url: url(`/challenge/${id}`),
          token: TOKEN,
        }],
      });
    }
    return undefined;
  };
}

offlineTest(
  'the answer stays while the authority may still ask, also after a restart',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock, askPort80, restart } = all;
      certificate.put(request);
      checkLater(ca, request.name);
      const next = await certificate.step();
      assertEquals(next, clock.now + 120_000);
      assertEquals(await askPort80(), 200);
      await certificate.close();
      assertEquals(await askPort80(), 404);
      const again = restart();
      assertEquals(await again.step(), next); // Too early to ask, not to answer.
      assertEquals(await askPort80(), 200);
      // The authority has looked.
      ca.settings.before = undefined;
      ca.orders[0].status = 'ready';
      clock.now = next!;
      await again.step();
      assertEquals([again.status().state, ca.orders.length], ['ready', 1]);
      assertEquals(await askPort80(), 404);
    });
  },
);

offlineTest(
  'the answer goes as soon as the authority has accepted it',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock, askPort80 } = all;
      certificate.put(request);
      checkLater(ca, request.name);
      clock.now = (await certificate.step())!;
      ca.orders[0].status = 'ready';
      ca.settings.before = (path) =>
        path.startsWith('/finalize/')
          ? new Response(null, { status: 502 })
          : undefined;
      await certificate.step();
      assertEquals(certificate.status().error, 'server');
      assertEquals(await askPort80(), 404);
    });
  },
);

offlineTest(
  'the answer goes when its order is given up or refused',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock, askPort80 } = all;
      certificate.put(request);
      checkLater(ca, request.name);
      await certificate.step();
      const newer = { ...request, key: await createPrivateKeyPem() };
      certificate.put(newer);
      assertEquals(await askPort80(), 404);
      clock.now += 120_000;
      clock.now = (await certificate.step())!;
      assertEquals(await askPort80(), 200);
      ca.settings.before = undefined;
      ca.orders[1].status = 'invalid';
      await certificate.step();
      assertEquals(certificate.status().state, 'failed');
      assertEquals(await askPort80(), 404);
    });
  },
);

offlineTest(
  'the answer goes at the latest when the question expires',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock, askPort80 } = all;
      certificate.put(request);
      const expires = clock.now + DAY;
      checkLater(ca, request.name, new Date(expires).toISOString());
      await certificate.step();
      clock.now = expires - 1;
      assertEquals(await askPort80(), 200);
      clock.now = expires;
      assertEquals(await askPort80(), 404);
    });
  },
);

offlineTest(
  'a question without an end is not answered for ever, however often it is seen',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock, askPort80 } = all;
      certificate.put(request);
      checkLater(ca, request.name);
      const first = clock.now;
      clock.now = (await certificate.step())!;
      clock.now = first + 6 * DAY;
      await certificate.step();
      assertEquals(await askPort80(), 200);
      clock.now = first + 7 * DAY + 60_000;
      assertEquals(await askPort80(), 404);
    });
  },
);

offlineTest('a chain that does not fit is not served', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca, clock, published } = all;
    certificate.put(request);
    const other = await createAuthority(clock.now);
    const { cert } = await other.server({ dns: request.name });
    ca.settings.chain = () => cert;
    assertEquals(await certificate.step(), clock.now + DAY);
    assertEquals(certificate.status().error, 'invalidChain');
    assertEquals(published, []);
    assertEquals(certificate.credential(), null);
  });
});

offlineTest('an old nonce is replaced, but not for ever', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca } = all;
    certificate.put(request);
    let bad = 2;
    ca.settings.before = (path) =>
      path === '/order' && bad-- > 0 ? ca.problem('badNonce') : undefined;
    await certificate.step();
    assertEquals(certificate.status().state, 'ready');
    certificate.put({ ...request, key: await createPrivateKeyPem() });
    bad = 1000;
    ca.log.length = 0;
    await certificate.step();
    assertEquals(certificate.status().error, 'badNonce');
    assertEquals(ca.count('POST /order'), 3);
  });
});

offlineTest(
  'waits as long as the authority says, but not inside an attempt for hours',
  async () => {
    await withCertificate(async (all) => {
      const { certificate, request, ca, clock } = all;
      certificate.put(request);
      let retry = '20';
      ca.settings.before = async (path) => {
        if (!path.startsWith('/order/') || !retry) return undefined;
        const after = retry;
        retry = '';
        const url = ca.directory.replace('/directory', '');
        await Promise.resolve();
        return new Response(
          JSON.stringify({
            status: 'processing',
            identifiers: [{ type: 'dns', value: request.name }],
            finalize: url + '/finalize/0',
          }),
          { headers: { 'retry-after': after } },
        );
      };
      await certificate.step();
      assertEquals(clock.waits[0], 20_000);
      assertEquals(certificate.status().state, 'ready');
      certificate.put({ ...request, key: await createPrivateKeyPem() });
      retry = '3600';
      const next = await certificate.step();
      assertEquals(next, clock.now + 3_600_000);
      assertEquals(certificate.status().state, 'failed');
    });
  },
);

offlineTest('an attempt that never ends is given up', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca, clock, store } = all;
    certificate.put(request);
    ca.settings.before = (path) =>
      path.startsWith('/order/')
        ? new Response(
          JSON.stringify({
            status: 'processing',
            identifiers: [{ type: 'dns', value: request.name }],
          }),
          { headers: { 'retry-after': '30' } },
        )
        : undefined;
    const start = clock.now;
    await certificate.step();
    assertEquals(certificate.status().error, 'timeout');
    assert(clock.now - start <= 10 * MINUTE);
    assert(store.state.order);
  });
});

offlineTest('a new request ends the attempt for the old one', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca, store, published } = all;
    certificate.put(request);
    const newer = { ...request, key: await createPrivateKeyPem() };
    let once = true;
    ca.settings.before = (path) => {
      if (path.startsWith('/finalize/') && once) {
        once = false;
        certificate.put(newer);
      }
      return undefined;
    };
    await certificate.step();
    assertEquals([published, store.state.error, store.state.order], [
      [],
      null,
      null,
    ]);
    await certificate.step();
    assertEquals(certificate.status().keyPin, pinOfPrivateKey(newer.key));
  });
});

offlineTest('answers that lead elsewhere are refused', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca } = all;
    const url = (path: string) => ca.directory.replace('/directory', path);
    const row = {
      newNonce: url('/nonce'),
      newAccount: url('/account'),
      revokeCert: url('/revoke'),
    };
    for (
      const newOrder of [
        'https://localhost/order',
        ca.directory.replace('https:', 'http:'),
        ca.directory.replace('//', '//user@'),
        '/order',
        null,
      ]
    ) {
      certificate.put({ ...request, key: await createPrivateKeyPem() });
      ca.settings.before = (path) =>
        path === '/directory'
          ? new Response(JSON.stringify({ ...row, newOrder }))
          : undefined;
      await certificate.step();
      assertEquals(certificate.status().error, 'invalidResponse');
    }
    ca.settings.before = () =>
      new Response(null, { status: 302, headers: { location: '/directory' } });
    certificate.put(request);
    await certificate.step();
    assertEquals(certificate.status().error, 'transport');
  });
});

offlineTest(
  'only a P-256 key is taken, and nothing changes otherwise',
  async () => {
    await withCertificate(({ certificate, request }) => {
      const error = assertThrows(
        () => certificate.put({ ...request, key: 'x' }),
        LinkError,
      );
      assertEquals(error.code, 'bad_request');
      assertEquals(certificate.status().state, 'none');
      return Promise.resolve();
    });
  },
);

offlineTest('the status never repeats what the authority wrote', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca, store } = all;
    certificate.put(request);
    ca.settings.failCheck = 'dns';
    await certificate.step();
    assertEquals(JSON.stringify(store.state).includes('secret'), false);
  });
});

offlineTest(
  'a certificate that could not be handed over is handed over again',
  async () => {
    await withCertificate(async (all) => {
      const { request, restart, ca, clock } = all;
      const taken: Credential[] = [];
      let broken = true;
      const certificate = restart({
        onChange: (credential) => {
          if (broken) throw new Error('listener');
          taken.push(credential);
        },
      });
      certificate.put(request);
      await assertRejects(() => certificate.step(), Error, 'listener');
      assertEquals(certificate.status().state, 'ready');
      broken = false;
      ca.log.length = 0;
      const next = await certificate.step();
      assertEquals(taken, [certificate.credential()!]);
      assert(next! > clock.now);
      await certificate.step();
      assertEquals([taken.length, ca.log], [1, []]);
    });
  },
);

offlineTest('two steps at once are one attempt', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca, published, store } = all;
    certificate.put(request);
    const [a, b] = await Promise.all([certificate.step(), certificate.step()]);
    assertEquals(a, b);
    assertEquals([ca.accounts.size, ca.count('POST /order')], [1, 1]);
    assertEquals(published.length, 1);
    assertEquals(store.state.error, null);
  });
});

offlineTest('a store that fails does not end the renewals', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, store, restart, reports } = all;
    certificate.put(request);
    const enough = Promise.withResolvers<void>();
    let sleeps = 0;
    const read = store.read.bind(store);
    store.read = () => {
      throw new Error('disk');
    };
    const running = restart({
      sleep: (_ms, signal) => {
        if (++sleeps === 1) {
          store.read = read;
          return Promise.resolve();
        }
        if (store.state.served) {
          enough.resolve();
          return new Promise((resolve) =>
            signal.addEventListener('abort', () => resolve())
          );
        }
        return Promise.resolve();
      },
    });
    running.start();
    await enough.promise;
    await running.close();
    assertEquals(running.status().state, 'ready');
    assertEquals(reports.length, 1);
  });
});

offlineTest('a request wakes the waiting loop', async () => {
  await withCertificate(async (all) => {
    const { request, restart, store } = all;
    const idle = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const running = restart({
      onChange: () => ready.resolve(),
      sleep: (_ms, signal) => {
        if (store.state.wanted && !store.state.served) return Promise.resolve();
        idle.resolve();
        return new Promise((resolve) => {
          if (signal.aborted) resolve();
          signal.addEventListener('abort', () => resolve());
        });
      },
    });
    running.start();
    await idle.promise;
    running.put(request);
    await ready.promise;
    await running.close();
  });
});

offlineTest('Home revokes a certificate with its own key', async () => {
  await withCertificate(async (all) => {
    const { certificate, request, ca } = all;
    certificate.put(request);
    await certificate.step();
    const { cert, key } = certificate.credential()!;
    const revoke = () =>
      revokeCertificate({
        directory: ca.directory,
        roots: ca.roots,
        chain: cert,
        key,
        signal: AbortSignal.timeout(10_000),
      });
    await revoke();
    assertEquals(ca.revoked.map(({ reason }) => reason), [1]);
    assertEquals(
      ca.revoked[0].certificate,
      new X509Certificate(cert).raw.toString('base64url'),
    );
    ca.settings.before = (path) =>
      path === '/revoke' ? ca.problem('alreadyRevoked') : undefined;
    await revoke();
  });
});
