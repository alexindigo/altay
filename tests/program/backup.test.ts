import { assert, assertEquals, assertRejects, assertThrows } from '@std/assert';
import { backUp, restore } from '#altay/program/backup.ts';
import { databaseIn } from '#altay/program/data-folder.ts';
import { localTime } from '#altay/program/log.ts';
import { StartError } from '#altay/program/start-error.ts';
import { row, rows } from '#altay/store/database.ts';
import { Store } from '#altay/store/store.ts';
import type { Browser } from '../admin/web.ts';
import { browserAt, PASSWORD, setUp } from './household.ts';
import { twoPhones } from './phones.ts';
import { event, HomeFolder } from './setup.ts';

const MADE = Date.UTC(2026, 11, 26, 5);

function eventOf(work: () => unknown): string {
  return assertThrows(work, StartError).event;
}

async function laterEventOf(work: () => Promise<unknown>): Promise<string> {
  return (await assertRejects(work, StartError)).event;
}

/** Without the two files that SQLite makes beside every open database. */
function filesIn(dir: string): string[] {
  return [...Deno.readDirSync(dir)].map(({ name }) => name)
    .filter((name) => !/-(wal|shm)$/.test(name)).sort();
}

Deno.test('a backup made while Home runs brings that state back', async () => {
  await using folder = new HomeFolder();
  const file = `${folder.dir}/backup.sqlite`;
  const [one, two] = await twoPhones(folder);
  await folder.run(async (home) => {
    await one.save(home, 'a.ics', event('a', 'Before'));
    await one.save(home, 'b.ics', event('b', 'Stays'));
    await backUp(folder.data, file, MADE);
    assertEquals(Deno.statSync(file).mode! & 0o777, 0o600);
    // Home goes on as before.
    assertEquals(await one.save(home, 'a.ics', event('a', 'After')), 204);
    await one.save(home, 'c.ics', event('c', 'New'));
    await two.refresh(home);
    assertEquals(Object.keys(two.titles()).length, 3);
  });
  const old = restore(folder.data, file, MADE);
  const time = localTime(new Date(MADE)).slice(0, 19).replace(/\D/g, '');
  assertEquals(old, `${folder.data}/before-restore-${time}.sqlite`);
  await folder.run(async (home) => {
    for (const phone of [one, two]) {
      await phone.refresh(home);
      assertEquals(phone.titles(), { 'a.ics': 'Before', 'b.ics': 'Stays' });
    }
    assertEquals(await two.save(home, 'a.ics', event('a', 'Later')), 204);
  });
  // A mistake can be undone: the data from before is as whole as a backup.
  restore(folder.data, old!, MADE + 60_000);
  await folder.run(async (home) => {
    await one.refresh(home);
    assertEquals(one.titles()['a.ics'], 'After');
    assertEquals(one.titles()['c.ics'], 'New');
  });
});

Deno.test('a restored Home knows when the backup was made', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file, MADE);
  const restores = () =>
    folder.prepare((store) =>
      store.read((db) => Promise.resolve(rows(db, 'SELECT * FROM restores')))
    );
  assertEquals(await restores(), []);
  restore(folder.data, file);
  assertEquals((await restores()).map((one) => ({ ...one as object })), [
    { id: 1, backup: MADE },
  ]);
});

Deno.test('nobody is signed in after a restore, whatever was restored', async () => {
  await using folder = new HomeFolder();
  const backup = `${folder.dir}/backup.sqlite`;
  const copy = `${folder.dir}/copy.sqlite`;
  let browser: Browser;
  await folder.run(async (home) => {
    browser = await setUp(home);
  });
  await backUp(folder.data, backup);
  Deno.copyFileSync(databaseIn(folder.data), copy);
  for (const file of [backup, copy]) {
    restore(folder.data, file);
    await folder.run(async (home) => {
      const again = browserAt(home);
      again.cookie = browser.cookie;
      const { state } = await again.call('GET /session');
      assertEquals(state, 'signed-out');
      await again.signIn('anna', PASSWORD);
      const recovery = await again.call('GET /recovery');
      assert(recovery.state === 'review');
      assertEquals(recovery.backupAt === null, file === copy);
    });
  }
});

Deno.test('a restore into an empty folder makes a whole Home', async () => {
  await using folder = new HomeFolder();
  const person = await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  Deno.removeSync(folder.data, { recursive: true });
  assertEquals(restore(folder.data, file), null);
  await folder.run(async ({ send }) => {
    const found = await send('GET', `${person.calendar}none.ics`);
    assertEquals(found.status, 404);
  });
});

Deno.test('a backup never replaces a file, and leaves nothing half-made', async () => {
  await using folder = new HomeFolder();
  const file = `${folder.dir}/backup.sqlite`;
  assertEquals(
    await laterEventOf(() => backUp(folder.data, file)),
    'no-database',
  );
  await folder.addPerson();
  Deno.writeTextFileSync(file, 'mine');
  assertEquals(
    await laterEventOf(() => backUp(folder.data, file)),
    'file-exists',
  );
  assertEquals(Deno.readTextFileSync(file), 'mine');
  const nowhere = `${folder.dir}/none/backup.sqlite`;
  assertEquals(await laterEventOf(() => backUp(folder.data, nowhere)), 'file');
  assert(!filesIn(folder.dir).some((name) => name.includes('unfinished')));
});

Deno.test('what is not a backup changes nothing', async () => {
  await using folder = new HomeFolder();
  const person = await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  const files = filesIn(folder.data);
  const refused = () => {
    const event = eventOf(() => restore(folder.data, file));
    assertEquals(filesIn(folder.data), files);
    return event;
  };
  assertEquals(refused(), 'file');
  Deno.writeTextFileSync(file, 'something else');
  assertEquals(refused(), 'no-backup');
  Deno.writeTextFileSync(file, '');
  assertEquals(refused(), 'no-backup');
  Deno.removeSync(file);

  await backUp(folder.data, file);
  const whole = Deno.readFileSync(file);
  Deno.writeFileSync(file, whole.subarray(0, whole.length / 2));
  assert(['damaged', 'no-backup'].includes(refused()));
  Deno.removeSync(file);

  const facade = `${folder.dir}/facade`;
  Deno.mkdirSync(facade);
  const store = new Store({ path: databaseIn(facade), role: 'facade' });
  await store.close();
  assertEquals(await laterEventOf(() => backUp(facade, file)), 'not-home');
  Deno.copyFileSync(databaseIn(facade), file);
  assertEquals(refused(), 'not-home');

  await folder.run(async ({ send }) => {
    const found = await send('GET', `${person.calendar}none.ics`);
    assertEquals(found.status, 404);
  });
});

Deno.test('a backup of a newer Altay is refused', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  await folder.prepare((store) =>
    store.write((db) => {
      store.commit(() =>
        row(db, "INSERT INTO migrations VALUES (999, 'x', 0) RETURNING id")
      );
      return Promise.resolve();
    })
  );
  Deno.copyFileSync(databaseIn(folder.data), file);
  Deno.removeSync(folder.data, { recursive: true });
  assertEquals(eventOf(() => restore(folder.data, file)), 'newer-backup');
});

Deno.test('the latest changes of a Home that was killed are not lost', async () => {
  await using folder = new HomeFolder();
  const [one] = await twoPhones(folder);
  const file = `${folder.dir}/copy.sqlite`;
  await folder.run(async (home) => {
    await one.save(home, 'a.ics', event('a', 'Last'));
    for (const end of ['', '-wal']) {
      Deno.copyFileSync(databaseIn(folder.data) + end, file + end);
    }
  });
  Deno.removeSync(folder.data, { recursive: true });
  restore(folder.data, file);
  await folder.run(async (home) => {
    one.items.clear();
    await one.refresh(home);
    assertEquals(one.titles(), { 'a.ics': 'Last' });
  });
});

Deno.test('nothing is restored under a running Home', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  await folder.run(() => {
    const event = eventOf(() => restore(folder.data, file));
    assertEquals(event, 'data-folder-busy');
    return Promise.resolve();
  });
});

Deno.test('a damaged database does not stop a restore, and is kept', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  const database = databaseIn(folder.data);
  Deno.writeTextFileSync(database, 'broken');
  Deno.writeTextFileSync(`${database}-wal`, 'broken too');
  const old = restore(folder.data, file)!;
  assertEquals(Deno.readTextFileSync(old), 'broken');
  assertEquals(Deno.readTextFileSync(`${old}-wal`), 'broken too');
  await folder.run(() => Promise.resolve());
});
