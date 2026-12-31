import { assert, assertEquals, assertRejects } from '@std/assert';
import { generateKeyPairSync } from 'node:crypto';
import { lifetime } from '#altay/net/acme/chain.ts';
import {
  type Credential,
  pinOfPrivateKey,
  readPrivateKey,
  spkiOf,
} from '#altay/net/certificate.ts';
import type { PutTlsRequest, TlsStatus } from '#altay/net/link-calls.ts';
import {
  CertificateAtHome,
  type CertificateAtHomeOptions,
  SOON_MS,
} from '#altay/program/certificate-at-home.ts';
import {
  type CertificateFiles,
  validUntil,
} from '#altay/program/certificate-files.ts';
import type { HomeCertificate } from '#altay/store/link/keep.ts';
import { createAuthority, type Issue, issue } from '../net/acme/fake-ca.ts';
import { authority, NAME } from './setup.ts';

const DAY = 24 * 60 * 60 * 1000;

/** A Facade that says what the test wants, and a Home that remembers. */
class World {
  state: HomeCertificate = {
    wanted: null,
    served: null,
    revoke: [],
    exposed: [],
  };
  now = Date.now();
  /** The authorities that this system knows. */
  roots: (() => string[]) | undefined = () => [authority.root];
  readonly reports: unknown[] = [];
  status: Partial<TlsStatus> = { state: 'pending' };
  readonly puts: PutTlsRequest[] = [];
  readonly served: Credential[] = [];
  /** In their order. */
  steps: string[] = [];
  readonly stored = {
    read: () => structuredClone(this.state),
    change: (change: (state: HomeCertificate) => HomeCertificate) => {
      this.steps.push('stored');
      this.state = structuredClone(change(this.state));
    },
  };

  certificate(
    name = NAME,
    files: CertificateAtHomeOptions['files'] = null,
  ): CertificateAtHome {
    const { stored } = this;
    const made = new CertificateAtHome({
      stored,
      files,
      name,
      roots: this.roots,
      report: (error) => this.reports.push(error),
      onReplaced: () => this.steps.push('replaced'),
      now: () => this.now,
    });
    made.onChange((credential) => {
      this.steps.push('served');
      this.served.push(credential);
    });
    return made;
  }

  ask(certificate: CertificateAtHome): Promise<number | null> {
    const call = (name: string, request: unknown) => {
      if (name === 'putTls') this.puts.push(request as PutTlsRequest);
      const nothing = {
        name: null,
        chain: null,
        keyPin: null,
        nextTry: null,
      };
      return Promise.resolve(
        name === 'putTls'
          ? {}
          : { ...nothing, notAfter: null, error: null, ...this.status },
      );
    };
    return certificate.ask({ call } as Parameters<CertificateAtHome['ask']>[0]);
  }

  /** The Facade has a chain for this key. */
  deliver({ cert, key }: Credential): void {
    this.status = {
      state: 'ready',
      chain: cert,
      keyPin: pinOfPrivateKey(key),
    };
  }
}

Deno.test('Home makes one key for its name, and says so each time', async () => {
  const world = new World();
  // Somebody may be waiting for it.
  assertEquals(await world.ask(world.certificate()), 5000);
  await world.ask(world.certificate());
  const [first, second] = world.puts;
  assertEquals([first.name, first.mode], [NAME, 'production']);
  assertEquals(second, first);
  assertEquals(world.state.wanted, first);
  await world.ask(world.certificate('other.example.org'));
  assertEquals(world.puts[2], { ...first, name: 'other.example.org' });
  world.deliver(await authority.server({ dns: NAME }));
  assertEquals(await world.ask(world.certificate()), null);
});

Deno.test('while Home has no certificate that works, it asks again when the Facade has tried again', async () => {
  const world = new World();
  const certificate = world.certificate();
  const failed = { state: 'failed', error: 'connection' } as const;
  world.status = { ...failed, nextTry: 600_000 };
  assertEquals(await world.ask(certificate), 600_000 + SOON_MS);
  // It tries just now, or it is late.
  world.status = { ...failed, nextTry: 0 };
  assertEquals(await world.ask(certificate), SOON_MS);
  // A Facade that does not try again has nothing new to say.
  world.status = { ...failed, nextTry: null };
  assertEquals(await world.ask(certificate), null);
  // The one from the pairing before works until the new one is there, but it is not the one that Home waits for.
  world.state.served = await authority.server({ dns: NAME });
  world.status = { ...failed, nextTry: 0 };
  assertEquals(await world.ask(certificate), SOON_MS);
  // One that has ended does not help anybody.
  const good = await authority.server({ dns: NAME });
  world.state.wanted!.key = good.key;
  world.state.served = good;
  world.status = { ...failed, nextTry: 0 };
  assertEquals(await world.ask(certificate), null);
  world.now += 20_000 * DAY;
  assertEquals(await world.ask(certificate), SOON_MS);
  // Nor does one for another name.
  world.now -= 20_000 * DAY;
  assertEquals(await world.ask(world.certificate('other.example.org')), 5000);
});

Deno.test('without a public name nothing is asked', async () => {
  const world = new World();
  const certificate = world.certificate('');
  await world.ask(certificate);
  assertEquals([world.puts, certificate.view(true)], [[], { state: 'none' }]);
});

Deno.test('a chain is served only with the key that belongs to it', async () => {
  const world = new World();
  const certificate = world.certificate();
  assertEquals(certificate.view(false), { state: 'none' });
  assertEquals(certificate.view(true), { state: 'waiting' });
  const mine = await authority.server({ dns: NAME });
  const foreign = await authority.server({ dns: NAME });
  world.state.wanted = { name: NAME, key: mine.key, mode: 'production' };
  world.deliver(foreign);
  await world.ask(certificate);
  assertEquals([certificate.credential, world.served], [null, []]);
  world.deliver(mine);
  await world.ask(certificate);
  await world.ask(certificate);
  assertEquals([certificate.credential, world.served], [mine, [mine]]);
  const view = certificate.view(true);
  assert(view.state === 'ready' && view.source === 'server');
});

Deno.test('the pages see a failure, and until when the old one still works', async () => {
  const world = new World();
  const certificate = world.certificate();
  world.status = { state: 'failed', error: 'dns' };
  await world.ask(certificate);
  const failed = {
    state: 'failed',
    source: 'server',
    reason: 'dns',
  } as const;
  assertEquals(certificate.view(true), { ...failed, validUntil: null });
  world.state.served = await authority.server({ dns: NAME });
  const view = certificate.view(true);
  assert(view.state === 'failed' && view.validUntil! > world.now);
  world.now += 20_000 * DAY;
  assertEquals(certificate.view(true), { ...failed, validUntil: null });
  certificate.forget();
  assertEquals(certificate.view(false), { state: 'none' });
});

Deno.test('a renewal that fails is noticed soon, and the good certificate stays', async () => {
  const world = new World();
  const certificate = world.certificate();
  const good = await authority.server({ dns: NAME });
  world.state.wanted = { name: NAME, key: good.key, mode: 'production' };
  world.deliver(good);
  // As often while all is well as when something is wrong: Home hears of a failure only when it asks.
  assertEquals(await world.ask(certificate), null);
  assertEquals(certificate.view(true).state, 'ready');
  world.status = { ...world.status, state: 'failed', error: 'connection' };
  assertEquals(await world.ask(certificate), null);
  assertEquals(certificate.view(true), {
    state: 'failed',
    source: 'server',
    reason: 'connection',
    validUntil: lifetime(good.cert).to,
  });
  assertEquals([certificate.credential, world.served], [good, [good]]);
});

Deno.test('certificate files are ready until they end', async () => {
  const world = new World();
  const credential = await authority.server({ dns: NAME });
  const files = { credential, watch: () => {} };
  const certificate = world.certificate(
    NAME,
    files as unknown as CertificateAtHomeOptions['files'],
  );
  const end = validUntil(credential);
  const ready = { state: 'ready', validUntil: end, source: 'files' } as const;
  const ended = {
    state: 'failed',
    source: 'files',
    reason: null,
    validUntil: null,
  } as const;
  for (const isPaired of [true, false]) {
    world.now = end - 1;
    assertEquals(certificate.view(isPaired), ready);
    world.now = end;
    assertEquals(certificate.view(isPaired), ended);
  }
});

Deno.test('the certificate of a Facade before is served until the new one can take its place', async () => {
  const world = new World();
  const certificate = world.certificate();
  const old = await authority.server({ dns: NAME });
  const mine = await authority.server({ dns: NAME });
  world.state.served = old;
  world.state.wanted = { name: NAME, key: mine.key, mode: 'production' };
  // A chain for the old key is not from this Facade.
  world.deliver({ cert: mine.cert, key: old.key });
  await world.ask(certificate);
  const { now } = world;
  // Too early, too late, and for another name.
  const elsewhere = await authority.server({ dns: 'other.example.org' });
  world.state.wanted.key = elsewhere.key;
  world.deliver(elsewhere);
  await world.ask(certificate);
  world.state.wanted.key = mine.key;
  world.deliver(mine);
  for (const days of [-20_000, 20_000]) {
    world.now = now + days * DAY;
    await world.ask(certificate);
  }
  assertEquals([certificate.credential, world.steps], [old, []]);
  assertEquals(world.state.revoke, []);

  world.now = now;
  await world.ask(certificate);
  // First served, then noted, and only then does anybody begin to end the old one.
  assertEquals(world.steps, ['served', 'stored', 'replaced']);
  assertEquals([world.served, world.state.revoke], [[mine], [old]]);
  await world.ask(certificate);
  assertEquals(world.steps.length, 3);
});

Deno.test('a useless certificate with the right key never takes the place of a good one', async () => {
  const world = new World();
  const certificate = world.certificate();
  const good = await authority.server({ dns: NAME });
  const { key } = good;
  world.state.wanted = { name: NAME, key, mode: 'production' };
  world.deliver(good);
  await world.ask(certificate);
  const { now } = world;
  const make = (change: Partial<Issue>) =>
    issue({
      subject: 'server',
      issuer: 'fake root',
      issuerKey: authority.key,
      spki: spkiOf(readPrivateKey(key)!),
      dns: NAME,
      from: now - DAY,
      to: now + DAY,
      ...change,
    });
  const useless: [string, string][] = [
    ['name', await make({ dns: 'other.example.org' })],
    ['too late', await make({ to: now - 1000 })],
    ['too early', await make({ from: now + DAY / 2 })],
    ['chain', await make({}) + (await createAuthority()).root],
  ];
  for (const [what, cert] of useless) {
    world.deliver({ cert, key });
    const pause = await world.ask(certificate);
    assertEquals([certificate.credential, world.served], [good, [good]], what);
    const view = certificate.view(true);
    assert(view.state === 'failed' && view.reason === 'unusable', what);
    assertEquals(view.validUntil, lifetime(good.cert).to);
    assertEquals(pause, null);
  }
  // A key that is not the one of Home, though it says that everything is ready.
  world.deliver(await authority.server({ dns: NAME }));
  await world.ask(certificate);
  assertEquals([certificate.credential, certificate.view(true).state], [
    good,
    'failed',
  ]);
  // A renewed one that can be used is served, and nothing is wrong any more.
  const renewed = { cert: await make({ to: now + 2 * DAY }), key };
  world.deliver(renewed);
  await world.ask(certificate);
  assertEquals(certificate.credential, renewed);
  assertEquals(certificate.view(true).state, 'ready');
});

/** A certificate for this key, as a Facade makes it that somebody controls. It has the key, and signs it itself. */
async function forge({ key }: Credential, now: number): Promise<Credential> {
  const cert = await issue({
    subject: NAME,
    issuer: NAME,
    issuerKey: key,
    spki: spkiOf(readPrivateKey(key)!),
    dns: NAME,
    from: now - DAY,
    to: now + 900 * DAY,
  });
  return { cert, key };
}

Deno.test('a good certificate is never replaced by one that anybody signed', async () => {
  const world = new World();
  const certificate = world.certificate();
  const good = await authority.server({ dns: NAME });
  world.state.wanted = { name: NAME, key: good.key, mode: 'production' };
  world.deliver(good);
  await world.ask(certificate);
  const forged = await forge(good, world.now);
  // Its own authority beside it changes nothing.
  const other = await createAuthority(world.now);
  const signed = await issue({
    subject: 'server',
    issuer: 'fake root',
    issuerKey: other.key,
    spki: spkiOf(readPrivateKey(good.key)!),
    dns: NAME,
    from: world.now - DAY,
    to: world.now + DAY,
  });
  const chains = [forged.cert, signed, signed + other.root];
  for (const cert of chains) {
    world.deliver({ cert, key: good.key });
    assertEquals(await world.ask(certificate), null);
    assertEquals([certificate.credential, world.served], [good, [good]]);
    assertEquals(certificate.view(true), {
      state: 'failed',
      source: 'server',
      reason: 'untrusted',
      validUntil: lifetime(good.cert).to,
    });
  }
  // Also with a new key, as after a new pairing: the old one is not given up for it, and not revoked.
  const mine = await authority.server({ dns: NAME });
  world.state.wanted.key = mine.key;
  world.deliver(await forge(mine, world.now));
  await world.ask(certificate);
  assertEquals([certificate.credential, world.state.revoke], [good, []]);
  world.deliver(mine);
  await world.ask(certificate);
  assertEquals([certificate.credential, world.state.revoke], [mine, [good]]);
  assertEquals(certificate.view(true).state, 'ready');
});

Deno.test('without a good certificate any usable one is taken', async () => {
  const good = await authority.server({ dns: NAME });
  const forged = await forge(good, Date.now());
  const world = (served: Credential | null) => {
    const made = new World();
    made.state.wanted = { name: NAME, key: good.key, mode: 'production' };
    made.state.served = served;
    made.deliver(forged);
    return made;
  };
  const span = { from: Date.now() - 2 * DAY, to: Date.now() - DAY };
  const ended = await issue({
    subject: 'server',
    issuer: 'fake root',
    issuerKey: authority.key,
    spki: spkiOf(readPrivateKey(good.key)!),
    dns: NAME,
    ...span,
  });
  const elsewhere = await authority.server({ dns: 'other.example.org' });
  const none = [null, { cert: ended, key: good.key }, elsewhere];
  for (const served of none) {
    const now = world(served);
    const certificate = now.certificate();
    await now.ask(certificate);
    assertEquals(certificate.credential, forged);
    assertEquals(certificate.view(true).state, 'ready');
  }
  // The list of this system is old, and does not know the authority of either.
  const old = world(good);
  const { root } = await createAuthority();
  old.roots = () => [root];
  const certificate = old.certificate();
  await old.ask(certificate);
  assertEquals(certificate.credential, forged);
});

Deno.test('by default the authorities are those of the system', async () => {
  const world = new World();
  world.roots = undefined;
  const good = await authority.server({ dns: NAME });
  const forged = await forge(good, world.now);
  world.state.wanted = { name: NAME, key: good.key, mode: 'production' };
  world.state.served = good;
  world.deliver(forged);
  const certificate = world.certificate();
  await world.ask(certificate);
  // The system does not know the authority of the tests, so nothing here is good.
  assertEquals(certificate.credential, forged);
  assertEquals(world.reports, []);
});

Deno.test('when nobody can say which authorities there are, Home still gets its certificates', async () => {
  const world = new World();
  world.roots = () => {
    throw new Deno.errors.NotCapable('ca');
  };
  const one = await authority.server({ dns: NAME });
  const next = await authority.server({ dns: NAME });
  const certificate = world.certificate();
  // Known at the start, and not when the first one is renewed.
  assertEquals(world.reports.length, 1);
  for (const wanted of [one, next]) {
    world.state.wanted = { name: NAME, key: wanted.key, mode: 'production' };
    world.deliver(wanted);
    await world.ask(certificate);
    assertEquals(certificate.credential, wanted);
    assertEquals(certificate.view(true).state, 'ready');
  }
  assertEquals(world.reports.length, 1);
});

Deno.test('the first certificate has to be usable too', async () => {
  const world = new World();
  const certificate = world.certificate();
  const other = await authority.server({ dns: 'other.example.org' });
  const mine = await authority.server({ dns: NAME });
  world.state.wanted = { name: NAME, key: other.key, mode: 'production' };
  world.deliver(other);
  // While it gets one, a Facade can still have the one for the name before.
  world.status.state = 'pending';
  await world.ask(certificate);
  assertEquals(certificate.view(true), { state: 'waiting' });
  world.deliver(other);
  await world.ask(certificate);
  assertEquals([certificate.credential, world.served], [null, []]);
  assertEquals(certificate.view(true), {
    state: 'failed',
    source: 'server',
    reason: 'unusable',
    validUntil: null,
  });
  certificate.forget();
  assertEquals(certificate.view(true), { state: 'waiting' });
  world.state.wanted.key = mine.key;
  world.deliver(mine);
  await world.ask(certificate);
  assertEquals(certificate.credential, mine);
});

Deno.test('while the new certificate cannot be served, the old one stays valid', async () => {
  const world = new World();
  const certificate = world.certificate();
  const old = await authority.server({ dns: NAME });
  const mine = await authority.server({ dns: NAME });
  world.state.served = old;
  world.state.wanted = { name: NAME, key: mine.key, mode: 'production' };
  world.deliver(mine);
  certificate.onChange(() => {
    throw new Error('the server does not take it');
  });
  await assertRejects(() => world.ask(certificate));
  assertEquals([world.state.served, world.state.revoke], [old, []]);
});

Deno.test('each new request has a key of its own', async () => {
  const certificate = new World().certificate();
  const [one, two] = [
    await certificate.newRequest(),
    await certificate.newRequest(),
  ];
  assertEquals([one.name, one.mode], [NAME, 'production']);
  assert(one.key !== two.key);
});

Deno.test('a certificate can sign only while apps would accept it too', async () => {
  const world = new World();
  const none = world.certificate();
  assertEquals([none.usable, none.unusable], [null, 'no-certificate']);
  const good = await authority.server({ dns: NAME });
  world.state.served = good;
  const certificate = world.certificate();
  assertEquals([certificate.usable, certificate.unusable], [good, null]);
  const other = world.certificate('another.example');
  assertEquals([other.usable, other.unusable], [null, 'other-name']);
  world.now = lifetime(good.cert).to;
  assertEquals([certificate.usable, certificate.unusable], [null, 'expired']);
});

Deno.test('Home knows until when others verify its signature', async () => {
  const world = new World();
  assertEquals(world.certificate().verifiedUntil, null);
  const good = await authority.server({ dns: NAME });
  world.state.served = good;
  const certificate = world.certificate();
  assertEquals(certificate.verifiedUntil, lifetime(good.cert).to);
  world.now = lifetime(good.cert).to;
  assertEquals(certificate.verifiedUntil, null);
  // Somebody has made it for themselves, with or without an authority.
  world.now = Date.now();
  const own = await (await createAuthority()).server({ dns: NAME });
  for (const served of [own, await forge(own, world.now)]) {
    world.state.served = served;
    const { usable, verifiedUntil } = world.certificate();
    assertEquals([usable, verifiedUntil], [served, null]);
  }
  // Nobody can say which authorities there are, so nothing is wrong with this one as far as Home knows.
  world.state.served = own;
  world.roots = () => {
    throw new Error('no list');
  };
  assertEquals(world.certificate().verifiedUntil, lifetime(own.cert).to);
});

Deno.test('certificate files with an RSA key are as good as any others', async () => {
  const world = new World();
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const cert = await issue({
    subject: 'server',
    issuer: 'fake root',
    issuerKey: authority.key,
    spki: publicKey.export({ type: 'spki', format: 'der' }),
    dns: NAME,
    from: world.now - DAY,
    to: world.now + DAY,
  });
  const key = String(privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const credential = { cert, key };
  const files = { credential, watch: () => {} } as unknown as CertificateFiles;
  const certificate = world.certificate(NAME, files);
  assertEquals(certificate.usable, credential);
  // Nobody waits for the Facade, so Home does not come again soon because of its failure.
  world.status = { state: 'failed', error: 'connection', nextTry: 0 };
  assertEquals(await world.ask(certificate), null);
});
