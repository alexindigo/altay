import { assertEquals, assertRejects, assertStringIncludes } from '@std/assert';
import { decodePairingCode } from '#altay/net/pairing-code.ts';
import { CertificateAtHome } from '#altay/program/certificate-at-home.ts';
import { LinkAtHome, waitsFor } from '#altay/program/link-at-home.ts';
import { createLog } from '#altay/program/log.ts';
import { StoredHomeCertificate } from '#altay/store/link/keep.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { FACADE_AT, NAME } from './network.ts';
import { Household, until } from './household.ts';
import { TestNode } from '../store/setup.ts';

const ID = 'a'.repeat(26);

Deno.test('an unpairing that fails leaves the pairing as it was', async () => {
  await using node = new TestNode();
  // Something that is not a Facade: it only counts who comes.
  using listener = Deno.listen({ hostname: '127.0.0.1', port: 0 });
  let calls = 0;
  void (async () => {
    for await (const connection of listener) {
      calls++;
      connection.close();
    }
  })();
  const url = `https://127.0.0.1:${listener.addr.port}`;
  await new LinkStore(node.store).pair({
    url,
    pin: `${'A'.repeat(43)}=`,
    node: ID,
  });
  const stored = new StoredHomeCertificate(node.store);
  const certificate = new CertificateAtHome({ stored, files: null, name: '' });
  await using link = new LinkAtHome({
    store: node.store,
    certificate,
    log: createLog('error', () => {}),
    publicName: NAME,
  });
  await link.start();
  await node.sql(
    `CREATE TRIGGER no BEFORE UPDATE ON node BEGIN SELECT RAISE(ABORT, 'no'); END`,
  );
  await until(() => Promise.resolve(calls > 0), 'the first call');
  await assertRejects(() => link.unpair(true));
  const before = calls;
  await until(
    () => Promise.resolve(calls > before),
    'a call after the failure',
  );
  await node.sql('DROP TRIGGER no');
  await link.unpair(false);
  assertEquals(link.link(), null);
});

Deno.test('a certificate that fails in Home itself is told, and the link goes on', async () => {
  await using house = new Household();
  await using node = new TestNode();
  await house.startFacade();
  const stored = new StoredHomeCertificate(node.store);
  const certificate = new CertificateAtHome({ stored, files: null, name: '' });
  certificate.ask = () => Promise.reject(new Deno.errors.NotCapable('ca'));
  const lines: string[] = [];
  await using link = new LinkAtHome({
    store: node.store,
    certificate,
    log: createLog('error', (line) => lines.push(line)),
    publicName: NAME,
  });
  await link.pair(decodePairingCode(house.pairingCode())!, FACADE_AT);
  await until(() => Promise.resolve(lines.length > 0), 'the log');
  assertStringIncludes(lines[0], 'error certificate-failed error=NotCapable');
  await until(() => Promise.resolve(link.link()?.inSync), 'the exchange');
  assertEquals([link.link()?.state, lines.length], ['up', 1]);
});

Deno.test('the link waits for something at Home only when the Facade has answered', () => {
  assertEquals(waitsFor('unexpected-rollback'), 'answer');
  assertEquals(waitsFor('unrecoverable'), 'decision');
  assertEquals(waitsFor('home-full'), 'space');
  for (
    const problem of [
      null,
      'facade-full',
      'version',
      'refused',
      'no-address',
      'wrong-server',
      'failed',
      'false-marks',
    ] as const
  ) assertEquals(waitsFor(problem), null, `${problem}`);
});
