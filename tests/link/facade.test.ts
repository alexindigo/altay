// The Facade's handlers and its reading of pages, without a Home.
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { Entry } from '#altay/contract/revision.ts';
import { formatPosition, newId } from '#altay/crypto/ids.ts';
import { FacadeLink } from '#altay/link/facade.ts';
import type { LinkError } from '#altay/net/link-error.ts';
import { allCleared } from '#altay/store/cleared.ts';
import { rows } from '#altay/store/database.ts';
import { appendEntries, hasProcessed, readNode } from '#altay/store/log.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { StoredPairing } from '#altay/store/link/keep.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import type { LinkCall } from '#altay/net/link-server.ts';
import {
  giveDevice,
  login,
  newEntry,
  newPhone,
  TestNode,
  USER,
} from '../store/setup.ts';
import { idle } from './idle.ts';

const RUN = newId();
const SALT = `${'A'.repeat(43)}=`;
const STATE = {
  time: 1,
  head: null,
  processed: null,
  confirmed: null,
  runs: [{ run: RUN, first: 1, last: 9 }],
  peerRuns: [],
};

async function withFacade(
  work: (parts: {
    node: TestNode;
    link: FacadeLink;
    store: LinkStore;
    call: LinkCall;
    end: () => void;
  }) => Promise<void>,
  reserve: Reserve | null = null,
  steady?: () => number,
): Promise<void> {
  await using node = new TestNode({
    role: 'facade',
    catchUpLimit: 1e9,
    reserve,
  });
  new StoredPairing(node.store).write({
    secret: null,
    peer: { pin: 'pin', node: newId() },
  });
  const store = new LinkStore(node.store);
  const link = new FacadeLink(store, steady);
  const stop = new AbortController();
  const call = { signal: stop.signal, current: () => !stop.signal.aborted };
  try {
    await work({ node, link, store, call, end: () => stop.abort() });
  } finally {
    link.close();
    await idle(); // Reads that still wait give up, and look at the store once more.
  }
}

Deno.test('the Facade tells Home once to come, until it has been there', async () => {
  let now = 0;
  await withFacade(
    async ({ node, link, call, store }) => {
      const { catchUps } = node.store;
      await link.handlers.hello(STATE, call);
      let rings = 0;
      const grow = () =>
        node.store.write((db) => {
          const { run } = node.store;
          const at = formatPosition(run, readNode(db).seq + 1);
          node.store.commit(() =>
            appendEntries(db, run, [{ at, type: 'started' }])
          );
          return Promise.resolve();
        });
      const come = () =>
        link.handlers.changes(
          { after: store.head(), rejected: [], seenTo: 0 },
          call,
        );
      /** Would a read wait? */
      const waits = async () => {
        let isWaiting = true;
        void catchUps.now().then(() => isWaiting = false);
        await idle();
        return isWaiting;
      };
      await grow();
      assertEquals([rings, await waits()], [0, false], 'nobody listens');

      const stop = link.listen(() => rings++);
      assertEquals(
        rings,
        0,
        'Home comes by itself after it has begun to listen',
      );
      await grow();
      await grow();
      assertEquals(rings, 1);
      // It was told a moment ago, so it will come.
      assertEquals([await waits(), rings], [true, 1]);
      now += 4999;
      assertEquals(await waits(), true);
      now += 1;
      assertEquals([await waits(), rings], [false, 1], 'it has not come');
      await come();
      assertEquals([await waits(), rings], [true, 2]);
      await come();
      await grow();
      assertEquals(rings, 3);

      const other = link.listen(() => rings += 100);
      stop(); // The end of the one before is no end of this one.
      await grow();
      assertEquals(rings, 103);
      other();
      await come();
      await grow();
      assertEquals([rings, await waits()], [103, false]);
    },
    null,
    () => now,
  );
});

Deno.test('the first use of a device rings, and what Home has not confirmed is said again', async () => {
  let now = 0;
  await withFacade(
    async ({ node, link, call, store }) => {
      const phones = [await newPhone([]), await newPhone([])];
      for (const phone of phones) await giveDevice(node, phone);
      await node.pair();
      const [one, two] = phones.map(({ record }) => record.device);
      let rings = 0;
      link.listen(() => rings++);
      const ask = (seenTo: number) =>
        link.handlers.changes(
          { after: store.head(), rejected: [], seenTo },
          call,
        );
      await link.handlers.hello(STATE, call);
      const begin = node.clock.time;
      assertEquals(await node.vault.unlock(USER, 'wrong'), null);
      assertEquals([rings, (await ask(0)).seen], [0, []]);

      await login(node, phones[0]);
      assertEquals(rings, 1);
      const first = await ask(0);
      assertEquals([first.seen, first.seenTo], [
        [{ device: one, time: begin }],
        1,
      ]);
      // That answer was lost. After the next one Home has it.
      assertEquals(await ask(0), first);
      assertEquals((await ask(1)).seen, []);

      // Later uses ring nothing.
      node.clock.tick(5 * 60_000);
      now += 5 * 60_000;
      await login(node, phones[0]);
      assertEquals(rings, 1);
      const later = await ask(1);
      assertEquals([later.seen, later.seenTo], [
        [{ device: one, time: begin + 5 * 60_000 }],
        2,
      ]);
      await login(node, phones[1]);
      assertEquals(rings, 2);
      // A new session begins with everything, because Home can be another one than before.
      assertEquals((await ask(0)).seen.map(({ device }) => device), [one, two]);
      // They are not in the log, and change nothing in it.
      assertEquals([later.entries, later.through], [[], first.through]);
      assertEquals(later.head, first.head);
    },
    null,
    () => now,
  );
});

const isError = (code: string) => (error: unknown) =>
  assertEquals((error as LinkError).code, code);

const page = (...entries: Entry[]) => ({
  entries,
  through: entries.at(-1)!.at,
  head: entries.at(-1)!.at,
});

Deno.test('hello tells the state of before, and only a new run makes a new view', async () => {
  await withFacade(async ({ node, link, call }) => {
    const { view } = node.store;
    const first = await link.handlers.hello(STATE, call);
    assertEquals([first.filled, first.peerRuns], [false, []]);
    const next = node.store.view;
    assert(next !== view);
    const second = await link.handlers.hello(STATE, call);
    assertEquals(second.peerRuns, STATE.runs);
    assertEquals(node.store.view, next);
  });
});

Deno.test('an ended session changes nothing', async () => {
  await withFacade(async ({ link, store, call, end }) => {
    await link.handlers.hello(STATE, call);
    end();
    const entry = { at: `${RUN}.1`, type: 'started' } as const;
    const calls = [
      () =>
        link.handlers.push({ after: null, answers: 0, ...page(entry) }, call),
      () =>
        link.handlers.resume(
          { home: `${RUN}.1`, facade: null, runs: [], salt: SALT },
          call,
        ),
      () => link.handlers.hello(STATE, call),
    ];
    for (const one of calls) {
      isError('hello_needed')(await assertRejects(async () => await one()));
    }
    assertEquals(store.processed(), null);
  });
});

Deno.test('a page that does not fit, or is none, is refused as a whole', async () => {
  await withFacade(async ({ link, store, call }) => {
    const device = newId();
    const first = { at: `${RUN}.1`, type: 'started' } as const;
    const second = { at: `${RUN}.2`, type: 'device-removed', device } as const;
    const push = (after: string | null, ...entries: Entry[]) =>
      link.handlers.push({ after, answers: 0, ...page(...entries) }, call);
    assertEquals(await push(null, first), { processed: first.at });
    const wrong = await assertRejects(async () => await push(null, first));
    isError('wrong_cut')(wrong);
    assertEquals((wrong as LinkError).processed, first.at);
    isError('bad_request')(
      await assertRejects(async () => await push(first.at, second, first)),
    );
    assertEquals(store.processed(), first.at);
    assertEquals(await push(first.at, second), { processed: second.at });
  });
});

Deno.test('a page can have gaps, and still covers every run before its end', async () => {
  await withFacade(async ({ node, link, call }) => {
    const next = newId();
    const runs = [...STATE.runs, { run: next, first: 10, last: 10 }];
    await link.handlers.hello({ ...STATE, runs }, call);
    const entries: Entry[] = [
      { at: `${RUN}.1`, type: 'started' },
      { at: `${RUN}.4`, type: 'merged' },
      { at: `${next}.10`, type: 'started' },
    ];
    await link.handlers.push(
      { after: null, answers: 0, ...page(...entries) },
      call,
    );
    const processed = (cut: string) => node.read((db) => hasProcessed(db, cut));
    assertEquals(await processed(`${RUN}.9`), true);
    assertEquals(await processed(`${next}.11`), false);
  });
});

Deno.test('no read waits for Home, and its next visit answers all of them at once', async () => {
  await withFacade(async ({ node, link, call, store }) => {
    const { catchUps } = node.store;
    await link.handlers.hello(STATE, call);
    const ask = async () => {
      const request = { after: store.head(), rejected: [], seenTo: 0 };
      return (await link.handlers.changes(request, call)).ask;
    };
    assertEquals(await ask(), 0, 'nobody has asked');
    const before = catchUps.asked;
    assertEquals([await catchUps.now(), await catchUps.now()], [false, false]);
    const asked = catchUps.asked;
    assertEquals([await ask(), await ask()], [1, 1], 'one question for both');
    assertEquals(await catchUps.now(), false, 'asked after Home has heard');
    const at = (seq: number) => `${RUN}.${seq}`;
    const entry = (seq: number) => ({ at: at(seq), type: 'started' }) as const;
    const push = async (seq: number, answers: number, head: number) => {
      await link.handlers.push({
        after: seq === 1 ? null : at(seq - 1),
        entries: [entry(seq)],
        through: at(seq),
        head: at(head),
        answers,
      }, call);
      await idle();
    };
    // A page from before the question, and one that is not the last.
    await push(1, 0, 1);
    await push(2, 1, 3);
    assertEquals(catchUps.isSettled(before), false);
    await push(3, 1, 3);
    assertEquals(catchUps.isSettled(before), true);
    assertEquals(catchUps.isSettled(asked), false, 'the later one is not');
    assertEquals(await ask(), 2);
    await push(4, 2, 4);
    assertEquals(catchUps.isSettled(asked), true);
    assertEquals(await ask(), 0);
  });
});

Deno.test('a full disk takes no new records, but still learns of removals', async () => {
  const reserve = {
    isWhole: true,
    refill: () => reserve.isWhole,
    hasRoom: () => reserve.isWhole,
    release: () => false,
  };
  await withFacade(async ({ node, link, call }) => {
    const { record } = await newPhone([newEntry('work')]);
    const push = (after: string | null, entry: Entry) =>
      link.handlers.push({ after, answers: 0, ...page(entry) }, call);
    const [first, second] = [`${RUN}.1`, `${RUN}.2`];
    await push(null, { at: first, type: 'device', record });
    reserve.isWhole = false; // as on a full disk
    const newer = { ...record, version: 2 };
    isError('storage_full')(
      await assertRejects(async () =>
        await push(first, { at: second, type: 'device', record: newer })
      ),
    );
    const { device } = record;
    await push(first, { at: second, type: 'device-removed', device });
    assertEquals(
      await node.read((db) => rows(db, 'SELECT 1 FROM devices')),
      [],
    );
    // A deleted conflict gives space back.
    const cleared = { collection: newId(), rev: `${newId()}.7`, replaces: [] };
    await push(second, { at: `${RUN}.3`, type: 'cleared', ...cleared });
    assertEquals(await node.read((db) => [...allCleared(db)]), [cleared]);
  }, reserve);
});

Deno.test('a removed device is gone from every file, and never comes back', async () => {
  await withFacade(async ({ node, link, call }) => {
    const { record } = await newPhone([newEntry('work')]);
    const { device } = record;
    const at = (seq: number) => `${RUN}.${seq}`;
    const push = (after: string | null, entry: Entry) =>
      link.handlers.push({ after, answers: 0, ...page(entry) }, call);
    await push(null, { at: at(1), type: 'device', record });
    const isOnDisk = () =>
      ['', '-wal'].some((end) =>
        new TextDecoder('latin1').decode(Deno.readFileSync(node.path + end))
          .includes(record.verifier)
      );
    assert(isOnDisk());
    await push(at(1), { at: at(2), type: 'device-removed', device });
    assert(!isOnDisk(), 'the verifier is still in a file');
    const newer = { ...record, version: 2 };
    await push(at(2), { at: at(3), type: 'device', record: newer });
    assertEquals(
      await node.read((db) => rows(db, 'SELECT 1 FROM devices')),
      [],
    );
  });
});
