import { assert, assertEquals, assertRejects } from '@std/assert';
import { type Credential, pinOfPrivateKey } from '#altay/net/certificate.ts';
import type { PutTlsRequest, TlsStatus } from '#altay/net/link-calls.ts';
import {
  CertificateAtHome,
  type CertificateAtHomeOptions,
} from '#altay/program/certificate-at-home.ts';
import { validUntil } from '#altay/program/certificate-files.ts';
import type { HomeCertificate } from '#altay/store/link/keep.ts';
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
      onReplaced: () => this.steps.push('replaced'),
      now: () => this.now,
    });
    made.onChange((credential) => {
      this.steps.push('served');
      this.served.push(credential);
    });
    return made;
  }

  ask(certificate: CertificateAtHome): Promise<number> {
    const call = (name: string, request: unknown) => {
      if (name === 'putTls') this.puts.push(request as PutTlsRequest);
      const nothing = { name: null, chain: null, keyPin: null };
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
  const soon = await world.ask(world.certificate());
  await world.ask(world.certificate());
  const [first, second] = world.puts;
  assertEquals([first.name, first.mode], [NAME, 'production']);
  assertEquals(second, first);
  assertEquals(world.state.wanted, first);
  await world.ask(world.certificate('other.example.org'));
  assertEquals(world.puts[2], { ...first, name: 'other.example.org' });
  world.deliver(await authority.server({ dns: NAME }));
  assert(await world.ask(world.certificate()) > soon);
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
