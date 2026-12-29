// The Facade's handlers and its reading of pages, without a Home.
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { Entry } from '#altay/contract/revision.ts';
import { newId } from '#altay/crypto/ids.ts';
import { FacadeLink } from '#altay/link/facade.ts';
import type { LinkError } from '#altay/net/link-error.ts';
import { allCleared } from '#altay/store/cleared.ts';
import { rows } from '#altay/store/database.ts';
import { hasProcessed } from '#altay/store/log.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { StoredPairing } from '#altay/store/link/keep.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import type { LinkCall } from '#altay/net/link-server.ts';
import { newEntry, newPhone, TestNode } from '../store/setup.ts';
import { idle } from './idle.ts';
import { SimTime } from './network.ts';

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
    time: SimTime;
    call: LinkCall;
    end: () => void;
  }) => Promise<void>,
  reserve: Reserve | null = null,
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
  const time = new SimTime(0);
  const store = new LinkStore(node.store);
  const link = new FacadeLink(store, time.timing);
  const stop = new AbortController();
  const call = { signal: stop.signal, current: () => !stop.signal.aborted };
  try {
    await work({ node, link, store, time, call, end: () => stop.abort() });
  } finally {
    link.close();
  }
}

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

Deno.test('a long poll ends with news, a question or the time', async () => {
  await withFacade(async ({ node, link, time, call, store }) => {
    await link.handlers.hello(STATE, call);
    const head = store.head();
    let answer: { ask: number; entries: unknown[] } | null = null;
    const poll = async () => {
      answer = null;
      const request = { after: head, wait: 30, rejected: [] };
      answer = await link.handlers.changes(request, call);
    };
    void poll();
    await idle();
    time.advance(29_999);
    await idle();
    assertEquals(answer, null);
    time.advance(1);
    await idle();
    assertEquals(answer!.ask, 0);

    void poll();
    await idle();
    let caughtUp: boolean | null = null;
    void node.store.catchUps.now().then((done) => caughtUp = done);
    await idle();
    assertEquals(answer!.ask, 1, 'a new question ends the wait at once');
    void poll();
    await idle();
    assertEquals(answer, null, 'the same question does not');
    // A page from before the question, and one that is not the last.
    const at = (seq: number) => `${RUN}.${seq}`;
    const entry = (seq: number) => ({ at: at(seq), type: 'started' }) as const;
    const push = (seq: number, answers: number, head: number) =>
      link.handlers.push({
        after: seq === 1 ? null : at(seq - 1),
        entries: [entry(seq)],
        through: at(seq),
        head: at(head),
        answers,
      }, call);
    await push(1, 0, 1);
    await push(2, 1, 3);
    await idle();
    assertEquals(caughtUp, null);
    await push(3, 1, 3);
    await idle();
    assertEquals(caughtUp, true);
  });
});

Deno.test('without a sign of Home nobody waits for it', async () => {
  await withFacade(async ({ node, link, time, call }) => {
    const now = () => node.store.catchUps.now();
    assertEquals(await now(), false, 'no session');
    await link.handlers.hello(STATE, call);
    time.advance(60_000);
    assertEquals(await now(), false, 'silent for a minute');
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
