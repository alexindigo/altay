// An older Altay meets the data of a newer one, such as after an update that somebody wants to undo.
import { assert, assertEquals, assertRejects, assertThrows } from '@std/assert';
import { backUp, restore } from '#altay/program/backup.ts';
import { databaseIn } from '#altay/program/data-folder.ts';
import { createLog } from '#altay/program/log.ts';
import { giveNewPassword } from '#altay/program/new-password.ts';
import { explain } from '#altay/program/serve.ts';
import { StartError } from '#altay/program/start-error.ts';
import { openStore } from '#altay/program/store.ts';
import { openWriter, run } from '#altay/store/database.ts';
import type { Role } from '#altay/store/log.ts';
import { Store } from '#altay/store/store.ts';

/** With its latest changes still in the write-ahead log, and with a table that this version does not find any more. */
async function newerData(dir: string, role: Role): Promise<string> {
  const [made, data] = [`${dir}/made`, `${dir}/data`];
  for (const folder of [made, data]) Deno.mkdirSync(folder);
  await new Store({ path: databaseIn(made), role }).close();
  const db = openWriter(databaseIn(made));
  run(db, "INSERT INTO migrations VALUES (999, 'later', 0)");
  run(db, 'ALTER TABLE node RENAME TO place');
  for (const end of ['', '-wal']) {
    Deno.copyFileSync(databaseIn(made) + end, databaseIn(data) + end);
  }
  db.close();
  return data;
}

async function withFolder(work: (dir: string) => Promise<void>): Promise<void> {
  const dir = Deno.makeTempDirSync();
  try {
    await work(dir);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}

/** Every file but the lock, and the one in which SQLite only notes who reads. */
function bytesIn(data: string): Record<string, Uint8Array> {
  return Object.fromEntries(
    [...Deno.readDirSync(data)].map(({ name }) => name).sort()
      .filter((name) => !/(\.lock|-shm)$/.test(name))
      .map((name) => [name, Deno.readFileSync(`${data}/${name}`)]),
  );
}

async function open(data: string, role: Role): Promise<void> {
  await using parts = new AsyncDisposableStack();
  openStore({ data, role }, parts);
}

const ask = () => Promise.reject(new Error('it asked for a password'));

Deno.test('Home, a backup and a new password say what to do, and touch nothing', async () => {
  await withFolder(async (dir) => {
    const data = await newerData(dir, 'home');
    const before = bytesIn(data);
    const file = `${dir}/backup.sqlite`;
    for (
      const work of [
        () => open(data, 'home'),
        () => backUp(data, file),
        () => giveNewPassword(data, 'anna', ask),
      ]
    ) {
      const { event, message } = await assertRejects(work, StartError);
      assertEquals(event, 'newer-data');
      assert(message.includes('restore a backup'), message);
      assertEquals(bytesIn(data), before);
    }
    assertEquals([...Deno.readDirSync(dir)].length, 2);
  });
});

Deno.test('a Facade has no backup, so it says something else', async () => {
  await withFolder(async (dir) => {
    const data = await newerData(dir, 'facade');
    const before = bytesIn(data);
    const error = await assertRejects(() => open(data, 'facade'), StartError);
    assertEquals(error.event, 'newer-data');
    assert(error.message.includes('altay unpair --yes'), error.message);
    assert(!error.message.includes('restore'), error.message);
    assertEquals(bytesIn(data), before);
    const lines: string[] = [];
    explain(error, createLog('error', (line) => lines.push(line)));
    assert(lines[0].includes(` newer-data problem="${error.message}"`));
  });
});

Deno.test('an older backup takes the place of newer data, and a newer one does not', async () => {
  await withFolder(async (dir) => {
    const data = await newerData(dir, 'home');
    const [own, file] = [`${dir}/own`, `${dir}/backup.sqlite`];
    Deno.mkdirSync(own);
    await open(own, 'home');
    await backUp(own, file);

    const newer = `${dir}/newer.sqlite`;
    for (const end of ['', '-wal']) {
      Deno.copyFileSync(databaseIn(data) + end, newer + end);
    }
    const before = [bytesIn(own), Deno.readFileSync(newer)];
    const error = assertThrows(() => restore(own, newer), StartError);
    assertEquals(error.event, 'newer-backup');
    assertEquals([bytesIn(own), Deno.readFileSync(newer)], before);

    assert(restore(data, file) !== null);
    await open(data, 'home');
  });
});
