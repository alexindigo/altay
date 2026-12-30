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
  login,
  newEntry,
  newPhone,
  open,
  type Phone,
  shownIn,
  TestNode,
} from '../store/setup.ts';
import { Cable } from '../program/cable.ts';
import { until } from '../program/household.ts';
import { rows } from '#altay/store/database.ts';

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
  /** Of the wake signal. */
  readonly news: string[] = [];
  /** Why visits have failed, `null` for all others. */
  readonly causes: LinkStatus['cause'][] = [];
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
      listen: this.#facadeLink.listen,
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

  /** `port`: of a cable, if there is one between them. */
  async connect(port?: number, hasWake = false): Promise<void> {
    const { url: direct, pin } = pairedPeer(this.home.store)!;
    const url = port === undefined ? direct : `https://127.0.0.1:${port}`;
    const own = await linkCredential(this.home.store);
    const client = new LinkClient({ url, pin }, own);
    this.link = new HomeLink({
      store: new LinkStore(this.home.store),
      transport: client,
      ...hasWake && { wake: client },
      onWake: ({ state }) => this.news.push(state),
      onStatus: (status) => {
        this.causes.push(status.cause);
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

async function started(
  cable?: Cable,
  hasWake = false,
): Promise<{ ends: Ends; phone: Phone }> {
  await using parts = new AsyncDisposableStack();
  const ends = parts.use(new Ends());
  await ends.start();
  await ends.pair();
  const entry = newEntry('work');
  const phone = await newPhone([entry]);
  await addToHome(ends.home, [entry], [phone]);
  if (cable) cable.target.port = ends.server!.port;
  await ends.connect(cable?.port, hasWake);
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
  await ends.link!.checkNow();
  assertEquals(Object.keys(await shownIn(there)), ['a']);
  await there.put('b', event('v'), {});
  // A read at Home asks the Facade.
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
  await ends.link!.checkNow();
  assertEquals(ends.link!.status.up, false);
  const here = await open(ends.home, phone, 'work');
  await here.put('a', event('u'), {});
  assertEquals(Object.keys(await shownIn(here)), ['a']);
  await ends.start(port);
  void ends.link!.checkNow();
  await ends.until(({ inSync }) => inSync);
  const there = await open(ends.facade, phone, 'work');
  assertEquals(Object.keys(await shownIn(there)), ['a']);
});

Deno.test('an unpaired Facade stops the link until somebody acts', async () => {
  const { ends } = await started();
  await using _ = ends;
  ends.pairing.unpair();
  ends.server!.endSession();
  void ends.link!.checkNow();
  const status = await ends.until(({ stopped }) => stopped);
  assertEquals([status.problem, status.up], ['refused', false]);
  assert(status.since >= 0);
});

for (const hasWake of [false, true]) {
  const how = hasWake ? 'with' : 'without';
  Deno.test(`a line that loses each connection beside another one or directly after it does not matter, ${how} the wake signal`, async () => {
    using cable = new Cable();
    cable.losesWithin = 900;
    const { ends, phone } = await started(cable, hasWake);
    await using _ = ends;
    const [here, there] = [
      await open(ends.home, phone, 'work'),
      await open(ends.facade, phone, 'work'),
    ];
    // Home comes once by itself after it has begun to listen. That visit is lost, and the signal gives way to the next.
    if (hasWake) {
      await until(
        () => Promise.resolve(cable.lost > 0 && ends.news.at(-1) === 'closed'),
        'the end of the signal',
      );
    }
    // Changes one after the other, reads that ask the Facade, and somebody in the pages, all at once.
    for (let i = 0; i < 4; i++) {
      await there.put(`away${i}`, event(`v${i}`), {});
      const asked = ends.link!.checkNow();
      await here.put(`home${i}`, event(`u${i}`), {});
      const [shown] = await Promise.all([shownIn(here), shownIn(here), asked]);
      assert(`away${i}` in shown);
    }
    await ends.link!.checkNow();
    assertEquals(await shownIn(here), await shownIn(there));
    // Nobody hears of the one that was lost, and there is no second one.
    assertEquals(cable.lost, hasWake ? 1 : 0);
    assertEquals(ends.causes.filter((cause) => cause !== null), []);
    assert(cable.made >= 5);
  });
}

Deno.test('with the wake signal a change made away gets home by itself, and a read there waits for Home', async () => {
  const { ends, phone } = await started(undefined, true);
  await using _ = ends;
  const { home, facade } = ends;
  const there = await open(facade, phone, 'work');
  await until(
    () => Promise.resolve(ends.news.at(-1) === 'open'),
    'the wake signal',
  );
  const { lastExchange } = ends.link!.status;
  await ends.until((status) => status.lastExchange !== lastExchange);
  await there.put('a', event('u'), {});
  // Nobody at home asks for it.
  const count = () =>
    home.read((db) => rows(db, "SELECT 1 FROM revisions WHERE kind = 'item'"));
  await until(async () => (await count()).length === 1, 'the event at Home');

  // A change of Home is not sent for a moment. Whoever asks away in that moment gets it.
  const here = await open(home, phone, 'work');
  await here.put('b', event('v'), {});
  assertEquals(Object.keys(await shownIn(there)), ['a', 'b']);
  // Home is asked, so a path that nobody has is not 503 but 404.
  const session = await login(facade, phone);
  assertEquals(await session.collection('nowhere'), 'not-found');
  assertEquals(ends.reports, []);
});
