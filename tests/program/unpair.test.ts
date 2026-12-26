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

type Change = 'linkSync' | 'renameSync' | 'removeSync' | 'copyFileSync';

/** The disk or the machine stops at the change with this number. Returns whether it came to that. */
function stoppingAt(number: number, work: () => void): boolean {
  const names: Change[] = [
    'linkSync',
    'renameSync',
    'removeSync',
    'copyFileSync',
  ];
  const real = names.map((name) => [name, Deno[name]] as const);
  let count = 0;
  for (const [name, change] of real) {
    Object.assign(Deno, {
      [name]: (...args: [string, string]) => {
        // From then on nothing works any more.
        if (++count >= number) throw new Error('stopped');
        change(...args);
      },
    });
  }
  try {
    work();
  } catch {
    // It has stopped.
  } finally {
    Object.assign(Deno, Object.fromEntries(real));
  }
  return count >= number;
}

Deno.test('a stop at any moment leaves a damaged database and its log together', async () => {
  let stops = 0;
  for (let number = 1, isStopped = true; isStopped; number++) {
    await withData('home', (data) => {
      const database = databaseIn(data);
      Deno.writeTextFileSync(database, 'broken');
      Deno.writeTextFileSync(`${database}-wal`, 'the latest');
      const pairs = () =>
        [...Deno.readDirSync(data)].map(({ name }) => `${data}/${name}`)
          .filter((path) =>
            path.endsWith('.sqlite') && exists(`${path}-wal`) &&
            Deno.readTextFileSync(path) === 'broken' &&
            Deno.readTextFileSync(`${path}-wal`) === 'the latest'
          );
      isStopped = stoppingAt(number, () => forgetHome(data));
      if (isStopped) stops++;
      assert(pairs().length > 0, `nothing whole after ${number}`);
      if (exists(database)) forgetHome(data);
      assert(!exists(database));
      assert(pairs().length > 0, `nothing whole after a second try`);
    });
  }
  assert(stops > 2);
});
