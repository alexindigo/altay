import { assertEquals, assertRejects } from '@std/assert';
import { CertificateAtHome } from '#altay/program/certificate-at-home.ts';
import { LinkAtHome } from '#altay/program/link-at-home.ts';
import { createLog } from '#altay/program/log.ts';
import { StoredHomeCertificate } from '#altay/store/link/keep.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { until } from './household.ts';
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
  await using link = new LinkAtHome(
    node.store,
    certificate,
    createLog('error', () => {}),
  );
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
