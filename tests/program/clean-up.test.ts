// The deletion of old conflicts over the whole way: two programs, their clean-up timers, and what the pages list.
import { assertEquals } from '@std/assert';
import { databaseIn } from '#altay/program/data-folder.ts';
import { openReader, openWriter, rows, run } from '#altay/store/database.ts';
import {
  addDevice,
  browserAt,
  calendarOf,
  Household,
  pair,
  PASSWORD,
  setUp,
  until,
} from './household.ts';
import { Phone } from './phones.ts';
import { event } from './setup.ts';

const DAY = 24 * 60 * 60_000;
/** After a start the first clean-up comes then. */
const FIRST_MS = 10 * 60_000;

/** The waits of the clean-up timers, in the order of the starts. Calling one is what happens when its time is over. */
class Timers implements Disposable {
  readonly waits: (() => void)[] = [];
  readonly #original = globalThis.setTimeout;

  constructor() {
    const watched = (...args: Parameters<typeof setTimeout>) => {
      const [work, ms] = args;
      if (ms === FIRST_MS && typeof work === 'function') this.waits.push(work);
      return this.#original(...args);
    };
    globalThis.setTimeout = Object.assign(watched, this.#original);
  }

  [Symbol.dispose](): void {
    globalThis.setTimeout = this.#original;
  }
}

/** Moves everything that a stopped node remembers so many days back. */
function letDaysPass(data: string, days: number): void {
  const db = openWriter(databaseIn(data));
  try {
    run(db, 'UPDATE conflicts SET since = since - ?', days * DAY);
    run(db, 'UPDATE revisions SET shared = shared - ?', days * DAY);
  } finally {
    db.close();
  }
}

/** How many versions of events a node has, and how many deleted conflicts it remembers. */
function countIn(data: string): { versions: number; deleted: number } {
  const db = openReader(databaseIn(data));
  try {
    const count = (sql: string) => rows<{ n: number }>(db, sql)[0].n;
    return {
      versions: count(
        "SELECT count(*) AS n FROM revisions WHERE kind = 'item'",
      ),
      deleted: count('SELECT count(*) AS n FROM cleared'),
    };
  } finally {
    db.close();
  }
}

Deno.test('an old conflict goes from both servers and from the pages by itself', async () => {
  using timers = new Timers();
  await using house = new Household();
  const { home: folder, facadeData } = house;
  await house.startFacade();
  let near: Phone, away: Phone;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    const logins = [await addDevice(browser), await addDevice(browser)];
    const path = await calendarOf(house.near(home), logins[0]);
    [near, away] = [new Phone(logins[0], path), new Phone(logins[1], path)];
    await near.save(house.near(home), 'a.ics', event('a', 'Lunch'));
    await until(async () => {
      await away.refresh(house.away).catch(() => {});
      return away.titles()['a.ics'] === 'Lunch';
    }, 'the event at the Facade');
  });

  // Each of the two is alone for a while. The later change wins.
  assertEquals(
    await away!.save(house.away, 'a.ics', event('a', 'Lunch at noon')),
    204,
  );
  await house.stopFacade();
  await folder.run(async (home) => {
    const to = house.near(home);
    assertEquals(
      await near.save(to, 'a.ics', event('a', 'Lunch at one')),
      204,
    );
    await house.startFacade();
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    await until(async () => {
      const { conflicts } = await browser.call('GET /conflicts');
      const { link } = await browser.call('GET /server');
      return conflicts[0]?.waitsFor === null && link.state === 'up' &&
        link.inSync;
    }, 'the conflict in the pages');
    await until(
      () => Promise.resolve(countIn(facadeData).versions === 3),
      'the conflict at the Facade',
    );
  });
  await house.stopFacade();

  for (const data of [folder.data, facadeData]) letDaysPass(data, 181);
  timers.waits.length = 0;
  await house.startFacade();
  const [atFacade, ...more] = timers.waits.splice(0);
  assertEquals([typeof atFacade, more.length], ['function', 0]);
  await folder.run(async (home) => {
    const [atHome] = timers.waits;
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    const listed = async () => {
      const { conflicts } = await browser.call('GET /conflicts');
      const { attention } = await browser.call('GET /overview');
      return [
        conflicts.length,
        attention.filter(({ kind }) => kind === 'conflict').length,
      ];
    };
    await until(async () => {
      const { link } = await browser.call('GET /server');
      return link.state === 'up' && link.inSync;
    }, 'the link after the long time');
    assertEquals(await listed(), [1, 1]);
    assertEquals(countIn(facadeData), { versions: 3, deleted: 0 });

    // The timer of the Facade takes only the history. Home alone decides about a conflict.
    atFacade();
    await until(
      () => Promise.resolve(countIn(facadeData).versions === 2),
      'the clean-up of the Facade',
    );
    assertEquals(countIn(facadeData).deleted, 0);
    assertEquals(await listed(), [1, 1]);
    const clients = [[near, house.near(home)], [away, house.away]] as const;
    for (const [phone, node] of clients) await phone.refresh(node);
    const lists = clients.map(([phone]) => phone.lists);

    atHome();
    await until(async () => (await listed()).join() === '0,0', 'no conflict');
    await until(
      () => Promise.resolve(countIn(facadeData).deleted === 1),
      'the deletion at the Facade',
    );
    for (const data of [folder.data, facadeData]) {
      assertEquals(countIn(data), { versions: 1, deleted: 1 });
    }
    // Phones notice nothing.
    for (const [phone, node] of clients) {
      await phone.refresh(node);
      assertEquals(phone.titles(), { 'a.ics': 'Lunch at one' });
    }
    assertEquals(clients.map(([phone]) => phone.lists), lists);
  });
});
