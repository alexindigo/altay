import { assert, assertEquals, assertRejects } from '@std/assert';
import { Passwords } from '#altay/admin/passwords.ts';
import { runPassword } from '#altay/program/commands.ts';
import { databaseIn } from '#altay/program/data-folder.ts';
import { giveNewPassword } from '#altay/program/new-password.ts';
import { StartError } from '#altay/program/start-error.ts';
import { openStore } from '#altay/program/store.ts';
import { openReader, rows } from '#altay/store/database.ts';
import { browserAt, PASSWORD, setUp } from './household.ts';
import { HomeFolder } from './setup.ts';

const NEXT = 'another web password';
const quick = new Passwords(1);

const give = (data: string, username: string, password = NEXT) =>
  giveNewPassword(data, username, () => Promise.resolve(password), quick);

async function eventOf(work: () => Promise<unknown>): Promise<string> {
  return (await assertRejects(work, StartError)).event;
}

function canRead(file: string): boolean {
  try {
    Deno.openSync(file).close();
    return true;
  } catch {
    return false;
  }
}

function peopleIn(data: string): unknown[] {
  const db = openReader(databaseIn(data));
  try {
    return [
      ...rows(db, 'SELECT id, password FROM people ORDER BY ord'),
      ...rows(db, 'SELECT id FROM sessions ORDER BY id'),
    ].map((one) => ({ ...one as object }));
  } finally {
    db.close();
  }
}

Deno.test('a forgotten web password is replaced while Altay runs', async () => {
  await using folder = new HomeFolder();
  const log = await folder.run(async (home) => {
    const admin = await setUp(home);
    const jun = { name: 'Jun', username: 'Jun', password: PASSWORD };
    await admin.call('POST /people', { body: jun });
    const [other, member] = [browserAt(home), browserAt(home)];
    await other.signIn('anna', PASSWORD);
    await member.signIn('jun', PASSWORD);

    await give(folder.data, ' ANNA ');
    // All of this person, and nobody else.
    await admin.refused('GET /overview', 'signed_out');
    await other.refused('GET /overview', 'signed_out');
    await member.call('GET /my/devices');
    const body = { username: 'anna', password: PASSWORD };
    await admin.refused('POST /session', 'bad_login', { body });
    await admin.signIn('anna', NEXT);
    // Altay itself can still write, and change it again.
    await admin.call('PUT /my/password', {
      body: { current: NEXT, next: PASSWORD },
    });
    await other.signIn('anna', PASSWORD);
  });
  assert(!log.join('\n').includes(NEXT));
  // And while it is stopped.
  await give(folder.data, 'anna');
  await folder.run(async (home) => {
    await browserAt(home).signIn('anna', NEXT);
  });
});

Deno.test('what cannot be done changes nothing', async () => {
  await using folder = new HomeFolder();
  const { data } = folder;
  const never = () => Promise.reject(new Error('nobody is asked'));
  const asked = (username: string) => () =>
    giveNewPassword(data, username, never, quick);
  assertEquals(await eventOf(asked('anna')), 'no-database');
  // A wrong folder does not become a data folder.
  assertEquals(
    [...Deno.readDirSync(folder.dir)].map(({ name }) => name).sort(),
    [
      'chain.pem',
      'key.pem',
    ],
  );
  await folder.run(async (home) => void await setUp(home));
  const before = peopleIn(data);
  assertEquals(await eventOf(asked('nobody')), 'no-person');
  assertEquals(await eventOf(asked('')), 'no-person');
  for (const password of ['', 'x'.repeat(1001)]) {
    const failed = await eventOf(() => give(data, 'anna', password));
    assertEquals(failed, 'bad-password');
  }
  assertEquals(peopleIn(data), before);
});

Deno.test('somebody else who gets the username meanwhile keeps their own password', async () => {
  await using folder = new HomeFolder();
  const { data } = folder;
  await folder.run(async (home) => {
    const admin = await setUp(home);
    const jun = { name: 'Jun', username: 'jun', password: PASSWORD };
    const { id } = await admin.call('POST /people', { body: jun });
    const failed = await eventOf(() =>
      giveNewPassword(data, 'jun', async () => {
        await admin.call('DELETE /people/:person', {
          path: [id],
          body: { handOver: [] },
        });
        await admin.call('POST /people', { body: jun });
        return NEXT;
      }, quick)
    );
    assertEquals(failed, 'no-person');
    await browserAt(home).signIn('jun', PASSWORD);
  });
});

Deno.test('whoever may not change the data folder cannot use it', async () => {
  await using folder = new HomeFolder();
  const { data } = folder;
  await folder.run(async (home) => void await setUp(home));
  const before = peopleIn(data);
  const database = databaseIn(data);
  Deno.chmodSync(database, 0o000);
  if (canRead(database)) return; // Root may do everything.
  Deno.chmodSync(database, 0o600);
  Deno.chmodSync(data, 0o000);
  assertEquals(await eventOf(() => give(data, 'anna')), 'not-allowed');
  Deno.chmodSync(data, 0o700);
  Deno.chmodSync(database, 0o000);
  assertEquals(await eventOf(() => give(data, 'anna')), 'not-allowed');
  // Reading alone is not enough.
  Deno.chmodSync(database, 0o400);
  assertEquals(await eventOf(() => give(data, 'anna')), 'not-allowed');
  Deno.chmodSync(database, 0o600);
  assertEquals(peopleIn(data), before);
  await folder.run(async (home) => {
    await browserAt(home).signIn('anna', PASSWORD);
  });
});

Deno.test('the command says what it did, but never the password', async () => {
  await using folder = new HomeFolder();
  await folder.run(async (home) => void await setUp(home));
  const said: string[] = [];
  const { log, error } = console;
  console.log = console.error = (...all) => said.push(all.join(' '));
  const command = async (username: string, role: string) => {
    const own = { ALTAY_DATA: folder.data, ALTAY_NAME: 'a.example.org' };
    for (const [name, value] of Object.entries({ ...own, ALTAY_ROLE: role })) {
      Deno.env.set(name, value);
    }
    let left: Uint8Array | null = new TextEncoder().encode(`${NEXT}\n`);
    return await runPassword(username, {
      isTerminal: () => false,
      setRaw: () => {},
      read: (buffer) => {
        if (left === null) return Promise.resolve(null);
        buffer.set(left);
        const { length } = left;
        left = null;
        return Promise.resolve(length);
      },
    });
  };
  try {
    assertEquals(await command('anna', 'facade'), 1);
    assertEquals(await command('nobody', 'home'), 1);
    assertEquals(await command('anna', 'home'), 0, said.join());
  } finally {
    Object.assign(console, { log, error });
    for (const name of ['DATA', 'NAME', 'ROLE']) {
      Deno.env.delete(`ALTAY_${name}`);
    }
  }
  assertEquals(said.length, 3);
  assert(!said.join().includes(NEXT));
  await folder.run(async (home) => {
    await browserAt(home).signIn('anna', NEXT);
  });
});

Deno.test('the data of a Facade has no web passwords', async () => {
  await using folder = new HomeFolder();
  {
    await using parts = new AsyncDisposableStack();
    openStore({ data: folder.data, role: 'facade' }, parts);
  }
  assertEquals(await eventOf(() => give(folder.data, 'anna')), 'no-person');
});
