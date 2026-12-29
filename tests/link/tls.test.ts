// Both ends with real stores over real TLS on this machine: pairing, the first exchange, edits in both
// directions, a read that waits for the other node, and what ends the link.
import { assert, assertEquals } from '@std/assert';
import { FacadeLink } from '#altay/link/facade.ts';
import { HomeLink, type LinkStatus } from '#altay/link/home.ts';
import { pinOfCertificate } from '#altay/net/certificate.ts';
import { enroll, LinkClient } from '#altay/net/link-client.ts';
import { type LinkServer, startLinkServer } from '#altay/net/link-server.ts';
import { Pairing } from '#altay/net/pairing.ts';
import {
  decodePairingCode,
  encodePairingCode,
} from '#altay/net/pairing-code.ts';
import {
  linkCredential,
  pairedPeer,
  StoredPairing,
} from '#altay/store/link/keep.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import {
  addToHome,
  Clock,
  event,
  listOf,
  newEntry,
  newPhone,
  open,
  type Phone,
  shownIn,
  TestNode,
} from '../store/setup.ts';

const HOME = 'a'.repeat(26);
const FACADE = 'e'.repeat(26);

const notHere = () => {
  throw new Error('not in this test');
};

class Ends implements AsyncDisposable {
  readonly clock = new Clock();
  readonly home = new TestNode({ clock: this.clock });
  readonly facade = new TestNode({ clock: this.clock, role: 'facade' });
  readonly reports: unknown[] = [];
  readonly pairing = new Pairing(new StoredPairing(this.facade.store), FACADE);
  readonly #facadeLink = new FacadeLink(new LinkStore(this.facade.store));
  #watching: ((status: LinkStatus) => void)[] = [];
  server: LinkServer | null = null;
  link: HomeLink | null = null;

  async start(port = 0): Promise<void> {
    this.server = await startLinkServer({
      hostname: '127.0.0.1',
      port,
      credential: await linkCredential(this.facade.store),
      pairing: this.pairing,
      handlers: {
        ...this.#facadeLink.handlers,
        getTls: notHere,
        putTls: notHere,
      },
      report: (_call, error) => this.reports.push(error),
    });
  }

  /** The admin copies the code from the Facade to Home. */
  async pair(): Promise<void> {
    const { cert } = await linkCredential(this.facade.store);
    const { port, pin, secret } = decodePairingCode(encodePairingCode({
      name: 'sync.example.org',
      port: this.server!.port,
      pin: pinOfCertificate(cert),
      secret: this.pairing.createSecret(),
    }))!;
    const own = await linkCredential(this.home.store);
    const url = `https://127.0.0.1:${port}`;
    const { node, peer } = await enroll({ url, pin, secret }, own, HOME);
    await new LinkStore(this.home.store).pair({ ...peer, node });
  }

  async connect(): Promise<void> {
    const { url, pin } = pairedPeer(this.home.store)!;
    const own = await linkCredential(this.home.store);
    this.link = new HomeLink({
      store: new LinkStore(this.home.store),
      transport: new LinkClient({ url, pin }, own),
      onStatus: (status) => {
        for (const look of this.#watching) look(status);
      },
      report: (error) => this.reports.push(error),
    });
    this.link.start();
  }

  /** Resolves when the status is like this. */
  async until(is: (status: LinkStatus) => boolean): Promise<LinkStatus> {
    const { status } = this.link!;
    if (is(status)) return status;
    return await new Promise((resolve) => {
      const look = (status: LinkStatus) => {
        if (!is(status)) return;
        this.#watching = this.#watching.filter((one) => one !== look);
        resolve(status);
      };
      this.#watching.push(look);
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.link?.close();
    this.#facadeLink.close();
    await this.server?.close();
    await this.home[Symbol.asyncDispose]();
    await this.facade[Symbol.asyncDispose]();
  }
}

async function started(): Promise<{ ends: Ends; phone: Phone }> {
  await using parts = new AsyncDisposableStack();
  const ends = parts.use(new Ends());
  await ends.start();
  await ends.pair();
  const entry = newEntry('work');
  const phone = await newPhone([entry]);
  await addToHome(ends.home, [entry], [phone]);
  await ends.connect();
  await ends.until(({ inSync }) => inSync);
  parts.move(); // now the test closes them
  return { ends, phone };
}

Deno.test('two nodes over TLS: a first exchange, then edits in both directions', async () => {
  const { ends, phone } = await started();
  await using _ = ends;
  const { home, facade } = ends;
  const [here, there] = [
    await open(home, phone, 'work'),
    await open(facade, phone, 'work'),
  ];
  await here.put('a', event('u', 'x'.repeat(100_000)), {});
  // The Facade asks Home, and then has what Home has.
  assertEquals(Object.keys(await shownIn(there)), ['a']);
  await there.put('b', event('v'), {});
  assertEquals(Object.keys(await shownIn(here)), ['a', 'b']);
  assertEquals(await shownIn(here), await shownIn(there));
  // A token of one node is understood by the other, which has caught up.
  const { token } = await listOf(here);
  assertEquals((await there.changes(token)).kind, 'invalid-token');
  const status = await ends.until(({ inSync }) => inSync);
  assertEquals([status.up, status.problem], [true, null]);
  assertEquals(ends.reports, []);
});

Deno.test('the link comes back by itself, and a read does not wait for a dead one', async () => {
  const { ends, phone } = await started();
  await using _ = ends;
  const { port } = ends.server!;
  await ends.server!.close();
  await ends.until(({ up }) => !up);
  const here = await open(ends.home, phone, 'work');
  await here.put('a', event('u'), {});
  assertEquals(Object.keys(await shownIn(here)), ['a']);
  await ends.start(port);
  ends.link!.retry();
  await ends.until(({ inSync }) => inSync);
  const there = await open(ends.facade, phone, 'work');
  assertEquals(Object.keys(await shownIn(there)), ['a']);
});

Deno.test('an unpaired Facade stops the link until somebody acts', async () => {
  const { ends } = await started();
  await using _ = ends;
  ends.pairing.unpair();
  ends.server!.endSession();
  const status = await ends.until(({ stopped }) => stopped);
  assertEquals([status.problem, status.up], ['refused', false]);
  assert(status.since >= 0);
});
