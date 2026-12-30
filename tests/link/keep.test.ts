// What the link keeps in the database, and pairing.
import { PROTOCOL } from '#altay/net/link-calls.ts';
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
} from '@std/assert';
import { pinOfCertificate } from '#altay/net/certificate.ts';
import { noCertificate } from '#altay/net/public-certificate.ts';
import { Pairing } from '#altay/net/pairing.ts';
import type { LinkError } from '#altay/net/link-error.ts';
import { rows } from '#altay/store/database.ts';
import { readNode } from '#altay/store/log.ts';
import {
  linkCredential,
  movePeer,
  pairedPeer,
  StoredCertificate,
  StoredHomeCertificate,
  StoredPairing,
} from '#altay/store/link/keep.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { etagOf, event, single, TestNode } from '../store/setup.ts';

const NODE = 'a'.repeat(26);
const PEER = { url: 'https://facade.example:8444', pin: 'pin', node: NODE };

Deno.test('the link key is made once, and stays', async () => {
  await using node = new TestNode();
  const [one, two] = await Promise.all([
    linkCredential(node.store),
    linkCredential(node.store),
  ]);
  assertEquals(one, two);
  await node.restart();
  assertEquals(await linkCredential(node.store), one);
  assert(pinOfCertificate(one.cert).length > 0);
});

Deno.test('pairing on a Facade survives a restart, and begins its log', async () => {
  await using node = new TestNode({ role: 'facade' });
  const pairing = () => new Pairing(new StoredPairing(node.store), NODE);
  const secret = pairing().createSecret();
  assertEquals((await node.read(readNode)).paired, 0);
  await node.restart();
  const { view } = node.store;
  const request = { secret, node: NODE, protocols: [PROTOCOL] };
  pairing().enroll('pin', request);
  assertNotEquals(node.store.view, view);
  assertEquals((await node.read(readNode)).paired, 1);
  await node.restart();
  assert(pairing().isPeer('pin'));
  const again = node.store.view;
  pairing().enroll('pin', request);
  pairing().finish();
  assertEquals(node.store.view, again, 'nothing began anew');
  try {
    pairing().enroll('other', request);
    assert(false);
  } catch (error) {
    assertEquals((error as LinkError).code, 'paired');
  }
  pairing().unpair();
  assertEquals((await node.read(readNode)).paired, 0);
});

Deno.test('certificates for apps are kept', async () => {
  await using facade = new TestNode({ role: 'facade' });
  const stored = new StoredCertificate(facade.store);
  assertEquals(stored.read(), noCertificate());
  const state = { ...noCertificate(), failures: 3, error: 'dns' };
  stored.write(state);
  await facade.restart();
  assertEquals(new StoredCertificate(facade.store).read(), state);

  await using home = new TestNode();
  const own = new StoredHomeCertificate(home.store);
  const nothing = { wanted: null, served: null, revoke: [], exposed: [] };
  assertEquals(own.read(), nothing);
  const wanted = { name: 'dav.example.org', key: 'key', mode: 'staging' };
  own.change((state) => ({ ...state, wanted } as typeof state));
  assertEquals(own.read(), { ...nothing, wanted } as unknown);
  // From before there were the other two.
  await home.sql('UPDATE link SET certificate = ?', JSON.stringify({ wanted }));
  assertEquals(own.read(), { ...nothing, wanted } as unknown);
});

type Shared = { shared: number | null };

Deno.test('pairing Home begins a log and shares nothing; unpairing ends both', async () => {
  const { node, work } = await single();
  await using _ = node;
  const link = new LinkStore(node.store);
  const shared = () =>
    node.read((db) => rows<Shared>(db, 'SELECT shared FROM revisions'))
      .then((all) => all.map((one) => one.shared !== null));
  const logged = () =>
    node.read((db) => rows(db, 'SELECT 1 FROM log')).then((all) => all.length);
  etagOf(await (await work()).put('a', event('u'), {}));
  assertEquals([await shared(), await logged()], [[true, true], 0]);
  const { view } = node.store;
  await link.pair(PEER);
  assertNotEquals(node.store.view, view);
  assert(link.isPaired());
  assertEquals(pairedPeer(node.store), PEER);
  etagOf(await (await work()).put('b', event('v'), {}));
  assertEquals([await shared(), await logged()], [[false, false, false], 1]);
  assertEquals(link.outgoing(null), 'full-needed');
  await node.restart();
  assertEquals(pairedPeer(node.store), PEER);
  // Another address is still the same pairing.
  const url = 'https://203.0.113.7:8444';
  const before = await logged();
  assertEquals(movePeer(node.store, () => url), url);
  assertEquals(pairedPeer(node.store), { ...PEER, url });
  assertEquals(await logged(), before);
  movePeer(node.store, () => PEER.url);
  const { cert } = await linkCredential(node.store);
  // What belongs to it fails or happens together with it.
  const fails = () => {
    throw new Error('no');
  };
  await assertRejects(() => new LinkStore(node.store).unpair(fails));
  assertEquals(pairedPeer(node.store), PEER);
  assertEquals((await linkCredential(node.store)).cert, cert);
  await new LinkStore(node.store).unpair();
  assert((await linkCredential(node.store)).cert !== cert);
  assertEquals(pairedPeer(node.store), null);
  assertEquals(movePeer(node.store, () => url), null);
  assertEquals([await shared(), await logged()], [[true, true, true], 0]);
});
