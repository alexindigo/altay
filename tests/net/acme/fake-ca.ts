// A certificate authority on this machine that speaks ACME. It checks what it gets, like a real one.
import { assert, assertEquals } from '@std/assert';
import { Buffer } from 'node:buffer';
import {
  createHash,
  createPublicKey,
  type JsonWebKey,
  verify,
} from 'node:crypto';
import {
  createPrivateKeyPem,
  type Credential,
  pem,
  readPrivateKey,
  signed,
  spkiOf,
} from '#altay/net/certificate.ts';
import {
  type Bytes,
  generalizedTime,
  integer,
  octets,
  oid,
  readElement,
  sequence,
  set,
  tagged,
  tlv,
  TRUE,
  utf8,
} from '#altay/net/der.ts';

const PROBLEM = 'urn:ietf:params:acme:error:';
export const TOKEN = 'token_0123456789-abcdefg';
export const CHALLENGE_PATH = `/.well-known/acme-challenge/${TOKEN}`;
export const DAY = 86_400_000;

/** Tests of this kind cannot reach any other machine, whatever the code does. */
export function offlineTest(name: string, fn: () => Promise<void>): void {
  Deno.test({ name, permissions: { net: ['127.0.0.1'], env: true }, fn });
}

const time = (at: number) =>
  generalizedTime(
    new Date(at).toISOString().replace(/[-:T]|\.\d+/g, ''),
  );
const nameOf = (text: string) =>
  sequence(set(sequence(oid('2.5.4.3'), utf8(text))));

export type Issue = {
  subject: string;
  spki: Uint8Array;
  issuer: string;
  issuerKey: string;
  from: number;
  to: number;
  ca?: boolean;
  dns?: string;
  ip?: number[];
};

export async function issue(options: Issue): Promise<string> {
  const names = [
    ...(options.dns ? [tlv(0x82, new TextEncoder().encode(options.dns))] : []),
    ...(options.ip ? [tlv(0x87, Uint8Array.from(options.ip))] : []),
  ];
  const extensions = [
    sequence(
      oid('2.5.29.19'),
      TRUE,
      octets(options.ca ? sequence(TRUE) : sequence()),
    ),
    ...(names.length
      ? [sequence(oid('2.5.29.17'), octets(sequence(...names)))]
      : []),
  ];
  const content = sequence(
    tagged(0, integer(Uint8Array.of(2))),
    integer(crypto.getRandomValues(new Uint8Array(8))),
    sequence(oid('1.2.840.10045.4.3.2')),
    nameOf(options.issuer),
    sequence(time(options.from), time(options.to)),
    nameOf(options.subject),
    options.spki as Bytes,
    tagged(3, sequence(...extensions)),
  );
  return pem(
    'CERTIFICATE',
    await signed(content, readPrivateKey(options.issuerKey)!),
  );
}

/** A root and one server certificate for 127.0.0.1 or a name. */
export async function createAuthority(now = Date.now()) {
  const key = await createPrivateKeyPem();
  const span = { from: now - DAY, to: now + 3650 * DAY };
  const root = await issue({
    subject: 'fake root',
    issuer: 'fake root',
    issuerKey: key,
    spki: spkiOf(readPrivateKey(key)!),
    ca: true,
    ...span,
  });
  return {
    key,
    root,
    async server(names: { dns?: string; ip?: number[] }): Promise<Credential> {
      const own = await createPrivateKeyPem();
      const cert = await issue({
        subject: 'server',
        issuer: 'fake root',
        issuerKey: key,
        spki: spkiOf(readPrivateKey(own)!),
        ...names,
        ...span,
      });
      return { cert, key: own };
    },
  };
}

/** Checks a PKCS#10 request and returns its name and key. */
export function readRequest(der: Uint8Array): { name: string; spki: Bytes } {
  const parts = (bytes: Uint8Array) => {
    const out = [];
    for (let at = 0; at < bytes.length;) {
      const element = readElement(bytes, at);
      assert(element, 'complete element');
      out.push({ ...element, bytes: bytes.slice(at, element.end) });
      at = element.end;
    }
    return out;
  };
  const [content, , signature] = parts(parts(der)[0].content);
  const [version, subject, spki, attributes] = parts(content.content);
  assertEquals([...version.content], [0]);
  assertEquals(subject.content.length, 0);
  assert(verify(
    'sha256',
    content.bytes,
    createPublicKey({
      key: Buffer.from(spki.bytes),
      type: 'spki',
      format: 'der',
    }),
    signature.content.subarray(1),
  ));
  assertEquals(attributes.tag, 0xa0);
  const [, values] = parts(parts(attributes.content)[0].content);
  const extension = parts(parts(parts(values.content)[0].content)[0].content);
  const names = parts(parts(extension[1].content)[0].content);
  assertEquals(names.map(({ tag }) => tag), [0x82]);
  return { name: new TextDecoder().decode(names[0].content), spki: spki.bytes };
}

type Order = {
  name: string;
  status: 'pending' | 'ready' | 'processing' | 'valid' | 'invalid';
  error?: string;
  chain?: string;
};

export type FakeCa = Awaited<ReturnType<typeof startFakeCa>>;

export async function startFakeCa(options: {
  now: () => number;
  /** Fetches the answer on port 80 as the real authority would. Throws to say that it failed. */
  probe: (name: string, path: string) => Promise<string>;
}) {
  const authority = await createAuthority(options.now());
  const accounts = new Map<string, JsonWebKey>();
  const orders: Order[] = [];
  const nonces = new Set<string>();
  const log: string[] = [];
  const revoked: { reason: number; certificate: string }[] = [];
  const settings = {
    days: 90,
    /** Looks at a request first, and may answer it. */
    before: undefined as
      | ((path: string) => Response | undefined | Promise<Response | undefined>)
      | undefined,
    /** Changes the chain before it is given out. */
    chain: (chain: string) => chain,
    /** The code that the check on port 80 ends with, instead of trying. */
    failCheck: undefined as string | undefined,
  };
  const failures: unknown[] = [];

  const reply = (
    body: unknown,
    status = 200,
    headers: Record<string, string> = {},
  ) => {
    const nonce = crypto.randomUUID();
    nonces.add(nonce);
    return new Response(
      typeof body === 'string' || body === null ? body : JSON.stringify(body),
      { status, headers: { 'replay-nonce': nonce, ...headers } },
    );
  };
  const problem = (code: string, status = 400, retry?: string) =>
    reply(
      { type: PROBLEM + code, detail: 'secret detail of the authority' },
      status,
      retry === undefined ? {} : { 'retry-after': retry },
    );
  const url = (path: string) => `https://127.0.0.1:${server.addr.port}${path}`;
  const view = (id: number) => {
    const { name, status, error, chain } = orders[id];
    return {
      status,
      identifiers: [{ type: 'dns', value: name }],
      authorizations: [url(`/authorization/${id}`)],
      finalize: url(`/finalize/${id}`),
      ...(error ? { error: { type: PROBLEM + error } } : {}),
      ...(chain ? { certificate: url(`/certificate/${id}`) } : {}),
    };
  };

  async function check(id: number, account: JsonWebKey) {
    const order = orders[id];
    const { crv, kty, x, y } = account;
    const thumbprint = createHash('sha256')
      .update(JSON.stringify({ crv, kty, x, y })).digest('base64url');
    try {
      if (settings.failCheck) throw new Error(settings.failCheck);
      const text = await options.probe(
        order.name,
        CHALLENGE_PATH,
      );
      if (text !== `${TOKEN}.${thumbprint}`) throw new Error('unauthorized');
      order.status = 'ready';
    } catch (error) {
      order.status = 'invalid';
      return (error as Error).message;
    }
  }

  const checks: (string | undefined)[] = [];

  async function handle(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    log.push(`${request.method} ${pathname}`);
    const early = await settings.before?.(pathname);
    if (early) return early;
    if (pathname === '/directory') {
      return reply({
        newNonce: url('/nonce'),
        newAccount: url('/account'),
        newOrder: url('/order'),
        revokeCert: url('/revoke'),
      });
    }
    if (pathname === '/nonce') {
      assertEquals(request.method, 'HEAD');
      return reply(null);
    }
    assertEquals(request.method, 'POST');
    assertEquals(
      request.headers.get('content-type'),
      'application/jose+json',
    );
    const jws = await request.json();
    const text = (part: string) => Buffer.from(part, 'base64url').toString();
    const head = JSON.parse(text(jws.protected));
    assertEquals([head.alg, head.url], ['ES256', request.url]);
    if (!nonces.delete(head.nonce)) return problem('badNonce');
    const account = head.kid === undefined ? null : accounts.get(head.kid);
    if (account === undefined) return problem('accountDoesNotExist');
    const jwk = account ?? head.jwk;
    assertEquals('d' in jwk, false);
    assert(verify(
      'sha256',
      Buffer.from(`${jws.protected}.${jws.payload}`),
      {
        key: createPublicKey({ key: jwk, format: 'jwk' }),
        dsaEncoding: 'ieee-p1363',
      },
      Buffer.from(jws.signature, 'base64url'),
    ));
    const payload = jws.payload ? JSON.parse(text(jws.payload)) : undefined;

    if (pathname === '/account') {
      assertEquals(account, null);
      assertEquals(payload, { termsOfServiceAgreed: true });
      const known = [...accounts].find(([, one]) => one.x === jwk.x)?.[0];
      const location = known ?? url(`/account/${accounts.size}`);
      accounts.set(location, jwk);
      return reply({ status: 'valid' }, known ? 200 : 201, { location });
    }
    if (pathname === '/revoke') {
      assertEquals(account, null);
      revoked.push(payload);
      return reply(null);
    }
    assert(account);
    if (pathname === '/order') {
      const [identifier, ...more] = payload.identifiers;
      assertEquals([identifier.type, more.length], ['dns', 0]);
      const id = orders.push({ name: identifier.value, status: 'pending' }) - 1;
      return reply(view(id), 201, { location: url(`/order/${id}`) });
    }
    const id = Number(pathname.split('/')[2]);
    const order = orders[id];
    if (!order) return problem('malformed', 404);
    switch (pathname.split('/')[1]) {
      case 'order': {
        const answer = reply(view(id));
        if (order.status === 'processing') order.status = 'valid';
        return answer;
      }
      case 'authorization':
        return reply({
          status: order.status === 'pending' || order.status === 'invalid'
            ? order.status
            : 'valid',
          identifier: { type: 'dns', value: order.name },
          challenges: [
            { type: 'dns-01', status: 'pending', token: 'other' },
            {
              type: 'http-01',
              status: order.status === 'invalid' ? 'invalid' : 'pending',
              url: url(`/challenge/${id}`),
              token: TOKEN,
              ...(checks[id]
                ? {
                  error: {
                    type: PROBLEM + checks[id],
                    detail: 'secret detail of the authority',
                  },
                }
                : {}),
            },
          ],
        });
      case 'challenge':
        assertEquals(payload, {});
        checks[id] = await check(id, jwk);
        return reply({ type: 'http-01', status: 'processing' });
      case 'finalize': {
        assertEquals(order.status, 'ready');
        const { name, spki } = readRequest(
          Buffer.from(payload.csr, 'base64url'),
        );
        assertEquals(name, order.name);
        order.chain = await issue({
          subject: name,
          dns: name,
          issuer: 'fake root',
          issuerKey: authority.key,
          spki,
          from: options.now() - 3_600_000,
          to: options.now() + settings.days * DAY,
        });
        order.status = 'processing';
        return reply(view(id));
      }
      case 'certificate':
        assertEquals(payload, undefined);
        return reply(settings.chain(order.chain! + authority.root));
    }
    return problem('malformed', 404);
  }

  const server = Deno.serve({
    hostname: '127.0.0.1',
    port: 0,
    ...await authority.server({ ip: [127, 0, 0, 1] }),
    onListen() {},
  }, async (request) => {
    try {
      return await handle(request);
    } catch (error) {
      failures.push(error);
      return new Response(null, { status: 500 });
    }
  });
  return {
    directory: url('/directory'),
    roots: [authority.root],
    settings,
    accounts,
    orders,
    log,
    revoked,
    nonces,
    problem,
    count: (line: string) => log.filter((one) => one === line).length,
    async close() {
      await server.shutdown();
      if (failures.length) throw failures[0];
    },
  };
}
