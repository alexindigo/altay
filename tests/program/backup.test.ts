import { assert, assertEquals, assertRejects, assertThrows } from '@std/assert';
import { backUp, restore } from '#altay/program/backup.ts';
import { databaseIn } from '#altay/program/data-folder.ts';
import { localTime } from '#altay/program/log.ts';
import { StartError } from '#altay/program/start-error.ts';
import { openWriter, row, rows, run } from '#altay/store/database.ts';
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
  Deno.writeFileSync(file, whole);
  for (const loss of ['DELETE FROM migrations', 'DROP TABLE migrations']) {
    const db = openWriter(file);
    run(db, loss);
    db.close();
    assertEquals(refused(), 'no-backup', loss);
  }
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

/** Fails unless it is a whole backup. */
function tryToOpen(folder: HomeFolder, file: string): void {
  const data = `${folder.dir}/opened`;
  restore(data, file);
  Deno.removeSync(data, { recursive: true });
}

Deno.test('two backups to one file: one is whole, and the other says that it is there', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  for (let i = 0; i < 5; i++) {
    const both = await Promise.allSettled([
      backUp(folder.data, file),
      backUp(folder.data, file),
    ]);
    const failed = both.flatMap((one) =>
      one.status === 'rejected' ? [(one.reason as StartError).event] : []
    );
    assertEquals(failed, ['file-exists']);
    tryToOpen(folder, file);
    assert(!filesIn(folder.dir).some((name) => name.includes('unfinished')));
    Deno.removeSync(file);
  }
});

Deno.test('a backup is one file, without anything beside it', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  const beside = [...Deno.readDirSync(folder.dir)].map(({ name }) => name)
    .filter((name) => name.startsWith('backup'));
  assertEquals(beside, ['backup.sqlite']);
  // Bytes 18 and 19: it does not expect a write-ahead log.
  assertEquals([...Deno.readFileSync(file).subarray(18, 20)], [1, 1]);
});

Deno.test('a backup cannot take a name that Altay uses itself', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  for (const end of ['-reserve', '-wal', '-shm', '-journal', '-restoring']) {
    const file = databaseIn(folder.data) + end;
    assertEquals(
      await laterEventOf(() => backUp(folder.data, file)),
      'own-name',
    );
  }
  // Also by another way to the same folder.
  Deno.symlinkSync(folder.data, `${folder.dir}/link`);
  assertEquals(
    await laterEventOf(() =>
      backUp(folder.data, `${folder.dir}/link/altay.sqlite-reserve`)
    ),
    'own-name',
  );
});

Deno.test('what an interrupted restore has left is not deleted when it is given', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const left = `${databaseIn(folder.data)}-restoring`;
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  Deno.renameSync(file, left);
  assertEquals(eventOf(() => restore(folder.data, left)), 'own-name');
  assert(Deno.statSync(left).size > 0);
});

Deno.test('every restore keeps what it replaces, also in the same second', async () => {
  await using folder = new HomeFolder();
  const [one] = await twoPhones(folder);
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  await folder.run(async (home) => {
    await one.save(home, 'a.ics', event('a', 'After'));
  });
  const kept = [1, 2, 3].map(() => restore(folder.data, file, MADE)!);
  assertEquals(new Set(kept).size, 3);
  // The first one has what was there before any of them.
  restore(folder.data, kept[0], MADE);
  await folder.run(async (home) => {
    one.items.clear();
    await one.refresh(home);
    assertEquals(one.titles(), { 'a.ics': 'After' });
  });
});

Deno.test('a file of somebody else with the name for the old data stays as it is', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  const time = localTime(new Date(MADE)).slice(0, 19).replace(/\D/g, '');
  const mine = `${folder.data}/before-restore-${time}.sqlite-wal`;
  Deno.writeTextFileSync(mine, 'mine');
  const old = restore(folder.data, file, MADE)!;
  assertEquals(Deno.readTextFileSync(mine), 'mine');
  assertEquals(old, `${folder.data}/before-restore-${time}-2.sqlite`);
});

Deno.test('old data that cannot be put in order for lack of space stops the restore', async () => {
  await using folder = new HomeFolder();
  const [one] = await twoPhones(folder);
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  await folder.run(async (home) => {
    await one.save(home, 'a.ics', event('a', 'Only in the log'));
    // As after a crash: the latest change is only in the write-ahead log.
    for (const end of ['', '-wal']) {
      Deno.copyFileSync(databaseIn(folder.data) + end, `${folder.dir}/x${end}`);
    }
  });
  for (const end of ['', '-wal']) {
    Deno.copyFileSync(`${folder.dir}/x${end}`, databaseIn(folder.data) + end);
  }
  // Somebody reads it, so the log cannot be emptied, as on a full disk.
  const reader = openWriter(databaseIn(folder.data));
  run(reader, 'BEGIN');
  row(reader, 'SELECT count(*) FROM node');
  try {
    assertEquals(eventOf(() => restore(folder.data, file)), 'data-in-use');
  } finally {
    reader.close();
  }
  await folder.run(async (home) => {
    one.items.clear();
    await one.refresh(home);
    assertEquals(one.titles(), { 'a.ics': 'Only in the log' });
  });
});

/** As on a memory stick, where a file has only one name. */
async function withoutLinks(work: () => Promise<void>): Promise<void> {
  const { linkSync } = Deno;
  Deno.linkSync = () => {
    throw new Deno.errors.NotSupported();
  };
  try {
    await work();
  } finally {
    Deno.linkSync = linkSync;
  }
}

Deno.test('without second names nothing unfinished has the final name either', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const file = `${folder.dir}/backup.sqlite`;
  const { renameSync } = Deno;
  await withoutLinks(async () => {
    const before: boolean[] = [];
    Deno.renameSync = (from, to) => {
      before.push(filesIn(folder.dir).includes('backup.sqlite'));
      renameSync(from, to);
    };
    try {
      const both = await Promise.allSettled([
        backUp(folder.data, file),
        backUp(folder.data, file),
      ]);
      assertEquals(both.map(({ status }) => status).sort(), [
        'fulfilled',
        'rejected',
      ]);
    } finally {
      Deno.renameSync = renameSync;
    }
    assertEquals(before, [false]);
  });
  tryToOpen(folder, file);
  assert(!filesIn(folder.dir).some((name) => name.includes('unfinished')));
});

Deno.test('a link to what an interrupted restore has left is not followed into its removal', async () => {
  await using folder = new HomeFolder();
  await folder.addPerson();
  const left = `${databaseIn(folder.data)}-restoring`;
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  Deno.renameSync(file, left);
  Deno.symlinkSync(left, file);
  assertEquals(eventOf(() => restore(folder.data, file)), 'own-name');
  assert(Deno.statSync(left).size > 0);
  // A link to an ordinary backup is as good as the file.
  Deno.renameSync(left, `${folder.dir}/moved.sqlite`);
  Deno.removeSync(file);
  Deno.symlinkSync(`${folder.dir}/moved.sqlite`, file);
  restore(folder.data, file);
  await folder.run(() => Promise.resolve());
});

Deno.test('a log that has lost its database does not get into the restored one', async () => {
  await using folder = new HomeFolder();
  const [one] = await twoPhones(folder);
  const file = `${folder.dir}/backup.sqlite`;
  await backUp(folder.data, file);
  const log = `${databaseIn(folder.data)}-wal`;
  await folder.run(async (home) => {
    await one.save(home, 'a.ics', event('a', 'Later'));
    Deno.copyFileSync(log, `${folder.dir}/log`);
  });
  const later = Deno.readFileSync(`${folder.dir}/log`);
  Deno.removeSync(databaseIn(folder.data));
  Deno.writeFileSync(log, later);
  const old = restore(folder.data, file)!;
  assertEquals(Deno.readFileSync(old), later);
  await folder.run(async (home) => {
    one.items.clear();
    await one.refresh(home);
    assertEquals(one.titles(), {});
  });
});
