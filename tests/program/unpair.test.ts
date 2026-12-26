import { assert, assertEquals, assertThrows } from '@std/assert';
import { databaseIn, DataFolder } from '#altay/program/data-folder.ts';
import { exists } from '#altay/program/database-files.ts';
import { StartError } from '#altay/program/start-error.ts';
import { openWriter, run } from '#altay/store/database.ts';
import { forgetHome } from '#altay/program/unpair.ts';
import { Store } from '#altay/store/store.ts';

async function withData(
  role: 'home' | 'facade',
  work: (data: string) => void,
): Promise<void> {
  const data = Deno.makeTempDirSync();
  try {
    await new Store({ path: databaseIn(data), role }).close();
    work(data);
  } finally {
    Deno.removeSync(data, { recursive: true });
  }
}

const eventOf = (work: () => unknown) => assertThrows(work, StartError).event;

Deno.test('unpairing removes everything that a Facade has', async () => {
  await withData('facade', (data) => {
    assertEquals(forgetHome(data), null);
    assertEquals([...Deno.readDirSync(data)].map(({ name }) => name), [
      'altay.lock',
    ]);
    assertEquals(eventOf(() => forgetHome(data)), 'no-database');
  });
});

Deno.test('it never removes a Home, or a Facade that runs', async () => {
  await withData('home', (data) => {
    assertEquals(eventOf(() => forgetHome(data)), 'not-facade');
    assert(exists(databaseIn(data)));
  });
  await withData('facade', (data) => {
    using _running = DataFolder.open(data);
    assertEquals(eventOf(() => forgetHome(data)), 'data-folder-busy');
    assert(exists(databaseIn(data)));
  });
});

Deno.test('data that does not say what it is is kept beside, not removed', async () => {
  const damages: ((path: string) => void)[] = [
    (path) => Deno.writeTextFileSync(path, 'broken'),
    (path) => {
      const db = openWriter(path);
      run(db, 'DROP TABLE node');
      db.close();
    },
    (path) => {
      const db = openWriter(path);
      run(db, 'DELETE FROM node');
      db.close();
    },
  ];
  for (const damage of damages) {
    await withData('home', (data) => {
      damage(databaseIn(data));
      Deno.writeTextFileSync(`${databaseIn(data)}-wal`, 'the latest');
      const before = Deno.readFileSync(databaseIn(data));
      const kept = forgetHome(data)!;
      assertEquals(Deno.readFileSync(kept), before);
      assertEquals(Deno.readTextFileSync(`${kept}-wal`), 'the latest');
      assert(!exists(databaseIn(data)));
      // The next one does not replace it.
      Deno.writeTextFileSync(databaseIn(data), 'broken again');
      assert(forgetHome(data) !== kept);
      assertEquals(Deno.readFileSync(kept), before);
    });
  }
});
