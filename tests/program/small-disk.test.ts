// Backup and restore while the disk gets full at every possible moment. `ALTAY_SMALL_DISK` names an empty folder on
// a small file system, such as
//   unshare -Urm bash -c 'mount -t tmpfs -o size=8m none DIR && ALTAY_SMALL_DISK=DIR deno task test ...'
import { assert, assertEquals } from '@std/assert';
import { backUp, restore } from '#altay/program/backup.ts';
import { databaseIn } from '#altay/program/data-folder.ts';
import { StartError } from '#altay/program/start-error.ts';
import { openReader, row } from '#altay/store/database.ts';
import { twoPhones } from './phones.ts';
import { event, HomeFolder } from './setup.ts';

const disk = Deno.env.get('ALTAY_SMALL_DISK');
const STEP = 16 * 1024;

/** Takes everything on the disk except about `free` bytes. */
function fill(path: string, free: number): void {
  const size = (bytes: number) => Deno.truncateSync(path, bytes);
  using file = Deno.openSync(path, { write: true, create: true });
  const block = new Uint8Array(4096).fill(1);
  let taken = 0;
  try {
    while (true) taken += file.writeSync(block);
  } catch {
    size(Math.max(0, taken - free));
  }
}

function eventsIn(database: string): number {
  const db = openReader(database);
  try {
    assertEquals(
      row<{ integrity_check: string }>(db, 'PRAGMA integrity_check')
        ?.integrity_check,
      'ok',
    );
    const sql = "SELECT count(*) AS n FROM revisions WHERE kind = 'item'";
    return row<{ n: number }>(db, sql)!.n;
  } finally {
    db.close();
  }
}

const names = (dir: string) => [...Deno.readDirSync(dir)].map((e) => e.name);

/** `disk-full`, or `null` when it worked. Everything else is a mistake. */
async function outcome(work: () => unknown): Promise<string | null> {
  try {
    await work();
    return null;
  } catch (error) {
    if (!(error instanceof StartError)) throw error;
    assert(['disk-full', 'file'].includes(error.event), error.event);
    return 'disk-full';
  }
}

Deno.test({
  name:
    'however full the disk is, a backup is whole or not there, and a restore keeps the old data',
  ignore: disk === undefined,
  fn: async () => {
    await using folder = new HomeFolder();
    const [phone] = await twoPhones(folder);
    await folder.run(async (home) => {
      await phone.save(home, 'a.ics', event('a', 'One'));
    });
    const early = `${folder.dir}/early.sqlite`;
    await backUp(folder.data, early);
    // The last changes are only in the write-ahead log, as after a crash.
    const crashed = `${folder.dir}/crashed`;
    Deno.mkdirSync(crashed);
    await folder.run(async (home) => {
      for (let i = 0; i < 20; i++) {
        await phone.save(home, `b${i}.ics`, event(`b${i}`, 'More'));
      }
      for (const end of ['', '-wal']) {
        Deno.copyFileSync(
          databaseIn(folder.data) + end,
          databaseIn(crashed) + end,
        );
      }
    });
    const ballast = `${disk}/ballast`;
    const seen = { backup: new Set<unknown>(), restore: new Set<unknown>() };
    for (let free = 0; free < 1.6 * 1024 * 1024; free += STEP) {
      const file = `${disk}/backup.sqlite`;
      fill(ballast, free);
      const made = await outcome(() => backUp(folder.data, file));
      seen.backup.add(made);
      if (made === null) assertEquals(eventsIn(file), 21);
      Deno.removeSync(ballast);
      const left = names(disk!);
      assertEquals(left, made === null ? ['backup.sqlite'] : []);
      if (made === null) Deno.removeSync(file);

      const data = `${disk}/data`;
      Deno.mkdirSync(data);
      for (const end of ['', '-wal']) {
        Deno.copyFileSync(databaseIn(crashed) + end, databaseIn(data) + end);
      }
      fill(ballast, free);
      const done = await outcome(() => restore(data, early));
      seen.restore.add(done);
      Deno.removeSync(ballast);
      if (done !== null) {
        const files = names(data).filter((name) => !/-(wal|shm)$/.test(name));
        assertEquals(files.sort(), ['altay.lock', 'altay.sqlite']);
      }
      assertEquals(eventsIn(databaseIn(data)), done === null ? 1 : 21);
      Deno.removeSync(data, { recursive: true });
    }
    for (const one of [seen.backup, seen.restore]) assertEquals(one.size, 2);
  },
});
