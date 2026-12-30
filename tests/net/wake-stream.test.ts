// The wake signal over real TLS: who may open it, what passes, and how each side notices that the other one is gone.
import { assert, assertEquals, assertRejects } from '@std/assert';
import { createLinkCredential } from '#altay/net/certificate.ts';
import { placeOf, urlOf } from '#altay/net/link-address.ts';
import { LinkClient } from '#altay/net/link-client.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import { WakeReader, type WakeTimes } from '#altay/net/wake-stream.ts';
import { Cable } from '../program/cable.ts';
import { emptyState, type Fixture, raw, withLink } from './link-fixture.ts';
import { happens } from './wait.ts';

/** Who listens at the Facade, and what makes Home come. */
class Bells {
  readonly rings = new Set<() => void>();
  readonly listen = (ring: () => void) => {
    this.rings.add(ring);
    return () => void this.rings.delete(ring);
  };
  ring(): void {
    for (const ring of this.rings) ring();
  }
}

class Line {
  readonly stop = new AbortController();
  readonly opened = Promise.withResolvers<void>();
  passed = 0;
  woken = 0;
  #heard = Promise.withResolvers<void>();
  /** The failure that ended it. */
  readonly over: Promise<unknown>;

  constructor(client: LinkClient) {
    this.over = client.wake({
      opened: () => this.opened.resolve(),
      passed: () => {
        this.passed++;
        this.#tell();
      },
      woken: () => {
        this.woken++;
        this.#tell();
      },
    }, this.stop.signal).catch((error) => error);
  }

  #tell(): void {
    this.#heard.resolve();
    this.#heard = Promise.withResolvers();
  }

  async until(is: () => boolean, what: string): Promise<void> {
    while (!is()) await happens(what, this.#heard.promise);
  }
}

const QUICK: WakeTimes = { signMs: 50, silentMs: 400 };
const QUIET: WakeTimes = { signMs: 60_000, silentMs: 60_000 };

async function withWake(
  wakeTimes: WakeTimes,
  work: (link: Fixture, bells: Bells) => Promise<void>,
): Promise<void> {
  const bells = new Bells();
  const { listen } = bells;
  await withLink(
    { paired: true, listen, wakeTimes },
    (link) => work(link, bells),
  );
}

const clientOf = ({ peer, home }: Fixture, silentMs?: number) =>
  new LinkClient(peer, home, undefined, silentMs);

const reasonOf = (error: unknown) => (error as LinkFailure).message;
const ending = (name: ConstructorParameters<typeof LinkFailure>[1]) =>
  new LinkFailure('unreachable', name).message;

Deno.test('the Facade makes Home come, beside the calls of a visit and without a session', async () => {
  await withWake(QUIET, async (link, bells) => {
    const client = clientOf(link);
    const line = new Line(client);
    await happens('the opening', line.opened.promise);
    assertEquals(line.woken, 0);
    bells.ring();
    await line.until(() => line.woken === 1, 'the first signal');
    await client.visit(async (calls) => {
      await calls.hello(emptyState());
      bells.ring();
      await line.until(() => line.woken === 2, 'one during a visit');
      await calls.call('changes', { after: null, rejected: [] });
    });
    line.stop.abort();
    assertEquals(reasonOf(await line.over), ending('given_up'));
    assertEquals(link.reports, []);
  });
});

Deno.test('while both are there the signal lasts, and nothing but signs of life passes', async () => {
  await withWake(QUICK, async (link, bells) => {
    const line = new Line(clientOf(link, QUICK.silentMs));
    // More than either side may be silent.
    await line.until(() => line.passed > 20, 'the signs of life');
    assertEquals([line.woken, bells.rings.size], [0, 1]);
    line.stop.abort();
    await line.over;
  });
});

Deno.test('a new signal takes the place of the one before', async () => {
  await withWake(QUIET, async (link, bells) => {
    const [first, second] = [
      new Line(clientOf(link)),
      new Line(clientOf(link)),
    ];
    await happens('one of them ends', Promise.race([first.over, second.over]));
    assertEquals(bells.rings.size, 1);
    bells.ring();
    await happens(
      'the signal',
      Promise.race([
        first.until(() => first.woken > 0, 'first'),
        second.until(() => second.woken > 0, 'second'),
      ].map((one) => one.catch(() => new Promise<void>(() => {})))),
    );
    assertEquals(first.woken + second.woken, 1);
    first.stop.abort();
    second.stop.abort();
    await Promise.all([first.over, second.over]);
  });
});

Deno.test('only the paired Home can open it, and only as long as it is paired', async () => {
  await withWake(QUICK, async (link, bells) => {
    const stranger = await createLinkCredential();
    const refusal = await assertRejects(
      () =>
        new LinkClient(link.peer, stranger).wake(
          { opened: () => {}, passed: () => {}, woken: () => {} },
          new AbortController().signal,
        ),
      LinkError,
    );
    assertEquals(refusal.code, 'unauthorized');
    assertEquals(bells.rings.size, 0);
    for (const [method, path] of [['GET', 'wake'], ['POST', 'wake?x=1']]) {
      const answer = await raw(link.peer, link.home, {
        method,
        path: `/link/v1/${path}`,
      });
      assertEquals(answer.status, 400);
    }
    const line = new Line(clientOf(link));
    await happens('the opening', line.opened.promise);
    link.pairing.unpair();
    // At the next sign of life at the latest.
    assertEquals(
      reasonOf(await happens('the end', line.over)),
      ending('broken'),
    );
    assertEquals(bells.rings.size, 0);
  });
});

Deno.test('a Facade that ends the session after unpairing, or that stops, ends the signal', async () => {
  for (const how of ['endSession', 'close'] as const) {
    await withWake(QUIET, async (link, bells) => {
      const line = new Line(clientOf(link));
      await happens('the opening', line.opened.promise);
      await happens('the stop', Promise.resolve(link.server[how]()));
      const reason = reasonOf(await happens('the end', line.over));
      assertEquals([reason, bells.rings.size], [ending('broken'), 0]);
    });
  }
});

Deno.test('each side notices a line on which nothing comes any more', async () => {
  await withWake(QUICK, async (link, bells) => {
    // The Facade: Home is there, but says nothing.
    const mute = raw(link.peer, link.home, {
      method: 'POST',
      path: '/link/v1/wake',
      headers: { 'content-length': '1000' },
    }).catch(() => {});
    while (bells.rings.size === 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    while (bells.rings.size > 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await happens('the end of the mute one', mute);
  });
  await withWake(QUIET, async (link) => {
    // Home: the Facade sends its first sign, and no other one.
    const line = new Line(clientOf(link, 300));
    await happens('the opening', line.opened.promise);
    assertEquals(
      reasonOf(await happens('the end', line.over)),
      ending('no_answer'),
    );
  });
});

Deno.test('a signal goes over one connection, which breaks with the line', async () => {
  await withWake(QUIET, async (link, bells) => {
    using cable = new Cable();
    cable.target.port = placeOf(link.peer.url).port;
    const url = urlOf({ address: '127.0.0.1', port: cable.port });
    const line = new Line(new LinkClient({ ...link.peer, url }, link.home));
    await happens('the opening', line.opened.promise);
    bells.ring();
    await line.until(() => line.woken === 1, 'the signal');
    assertEquals([cable.made, cable.open], [1, 1]);
    cable.cut();
    assertEquals(
      reasonOf(await happens('the end', line.over)),
      ending('broken'),
    );
  });
});

Deno.test('a signal is found wherever it was cut, and no line fills the memory', () => {
  const text = ':\n\ndata: come\n\n:\n\n';
  for (let at = 0; at <= text.length; at++) {
    const reader = new WakeReader();
    const found = [reader.read(text.slice(0, at)), reader.read(text.slice(at))];
    assertEquals(found.filter(Boolean).length, 1, `cut at ${at}`);
  }
  const reader = new WakeReader();
  assert(!reader.read(': data: no signal\n\n'));
  for (let i = 0; i < 1000; i++) reader.read('x'.repeat(1000));
  assert(!reader.read('data: in a line\n'));
  assert(reader.read('data: come\n'));
});
