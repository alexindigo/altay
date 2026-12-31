// Home and Facade as two whole programs: everything that a person does and sees, over real connections.
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from '@std/assert';
import { createServer } from 'node:https';
import { createLinkCredential } from '#altay/net/certificate.ts';
import { backUp, restore } from '#altay/program/backup.ts';
import { formatPosition, newId } from '#altay/crypto/ids.ts';
import { decodePairingCode } from '#altay/net/pairing-code.ts';
import { CertificateAtHome } from '#altay/program/certificate-at-home.ts';
import { databaseIn } from '#altay/program/data-folder.ts';
import { LinkAtHome } from '#altay/program/link-at-home.ts';
import { createLog } from '#altay/program/log.ts';
import { NOTIFY } from '#altay/program/settings.ts';
import { forgetHome } from '#altay/program/unpair.ts';
import { openReader, openWriter, rows } from '#altay/store/database.ts';
import {
  readLink,
  StoredHomeCertificate,
  writeLink,
} from '#altay/store/link/keep.ts';
import {
  addDevice,
  afterCheckIn,
  browserAt,
  calendarOf,
  Household,
  pair,
  PASSWORD,
  setUp,
  shownBy,
  until,
} from './household.ts';
import { appendEntries, readNode } from '#altay/store/log.ts';
import type { Browser } from '../admin/web.ts';
import {
  FACADE_AT,
  FACADE_NAME,
  HOME_AT,
  NAME,
  NEW_FACADE_AT,
} from './network.ts';
import { Phone } from './phones.ts';
import { TestNode } from '../store/setup.ts';
import { event, type Home } from './setup.ts';

const kinds = (lines: string[]) => lines.map((line) => line.split(' ')[1]);

for (const notify of NOTIFY) {
  Deno.test(`from two empty folders to phones at home and away, with notify = ${notify}`, async () => {
    await using house = new Household();
    const { home: folder } = house;
    folder.environment.ALTAY_LINK_NOTIFY = notify;
    await house.startFacade();
    let one: Phone, two: Phone;
    await folder.run(async (home) => {
      const browser = await setUp(home);
      const before = await browser.call('GET /server');
      assertEquals([before.link.state, before.certificate.state], [
        'none',
        'none',
      ]);
      const { certificate } = await pair(browser, house.pairingCode());
      assert('source' in certificate && certificate.source === 'server');

      const [first, second] = [
        await addDevice(browser),
        await addDevice(browser),
      ];
      const near = house.near(home);
      const path = await calendarOf(near, first);
      [one, two] = [new Phone(first, path), new Phone(second, path)];
      assertEquals(await one.save(near, 'a.ics', event('a', 'Breakfast')), 201);
      await until(async () => {
        await two.refresh(house.away).catch(() => {});
        return two.titles()['a.ics'] === 'Breakfast';
      }, 'the event of Home at the Facade');

      // A phone comes home and brings what it saw outside.
      assertEquals(
        await two.save(house.away, 'b.ics', event('b', 'Dentist')),
        201,
      );
      await two.refresh(house.away);
      await two.refresh(near);
      assertEquals(two.titles(), { 'a.ics': 'Breakfast', 'b.ics': 'Dentist' });

      if (notify === 'stream') {
        // Also when nobody at home asks. Without the signal it could take 5 minutes.
        await until(
          () =>
            Promise.resolve(
              home.log.some((line) => /wake-signal state=open/.test(line)),
            ),
          'the wake signal',
        );
        const count = () => {
          const db = openReader(databaseIn(folder.data));
          try {
            return rows(db, 'SELECT 1 FROM revisions').length;
          } finally {
            db.close();
          }
        };
        const before = count();
        await two.save(house.away, 'q.ics', event('q', 'Quick'));
        await until(() => Promise.resolve(count() > before), 'it is at home');
        await one.refresh(near);
        assertEquals(one.titles()['q.ics'], 'Quick');
      } else {
        assert(!home.log.some((line) => line.includes('wake-signal')));
      }

      // A device that is removed at home cannot come in anywhere.
      const lost = await addDevice(browser);
      const login = async () =>
        (await house.away.send('PROPFIND', '/dav/', { person: lost })).status;
      await until(async () => await login() !== 401, 'the new device');
      await browser.call('DELETE /devices/:device', { path: [lost.id] });
      await until(async () => await login() === 401, 'the removal');
    });

    // Home is away. The Facade goes on alone, also after a restart, with its certificate.
    await house.stopFacade();
    await house.startFacade();
    assertEquals(
      await one!.save(house.away, 'c.ics', event('c', 'Alone')),
      201,
    );
    await folder.run(async (home) => {
      const near = house.near(home);
      await until(async () => {
        await two.refresh(near).catch(() => {});
        return two.titles()['c.ics'] === 'Alone';
      }, 'the event of the Facade at Home');
    });
    assert(!kinds(house.facadeLog).includes('error'));
  });
}

/** Something else that speaks TLS at the port of the Facade. */
async function strangerAt(at: string, port: number): Promise<AsyncDisposable> {
  const server = createServer({
    ...await createLinkCredential(),
    requestCert: true,
    rejectUnauthorized: false,
  });
  await new Promise<void>((resolve) =>
    server.listen(port, at, () => resolve())
  );
  return {
    [Symbol.asyncDispose]: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

Deno.test('the public name leads to Home for Home itself, and the link has an address of its own', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  const { link: port } = house.facadePorts;
  const linkOf = async (browser: Browser) => {
    const { link } = await browser.call('GET /server');
    return link.state === 'none' ? null : link;
  };
  await folder.run(async (home) => {
    const browser = await setUp(home);
    const code = house.pairingCode();
    // Each of them would connect Home to itself.
    for (
      const [address, problem] of [
        [NAME, 'public_name'],
        [`${NAME.toUpperCase()}.`, 'public_name'],
        [HOME_AT, 'own_address'],
        ['', 'bad_address'],
        [`https://${FACADE_AT}`, 'bad_address'],
        [`${FACADE_AT}:${port}`, 'bad_address'],
      ] as const
    ) {
      const body = { code, address };
      const failure = await browser.refused('POST /server', problem, { body });
      assertEquals(failure.field, 'address');
    }
    await browser.refused('POST /server', 'server_unreachable', {
      body: { code, address: '127.0.0.9' },
    });
    await pair(browser, code, FACADE_NAME);
    const link = (await linkOf(browser))!;
    assertEquals(
      [link.address, link.port, link.unanswered],
      [FACADE_NAME, port, false],
    );

    // The public server gets a new address, and its name still leads to the old one.
    await house.stopFacade();
    house.facadeAt = NEW_FACADE_AT;
    await house.startFacade();
    await afterCheckIn(
      browser,
      async () => (await linkOf(browser))?.unanswered,
      'nobody at the old address',
    );
    const move = 'PUT /server/address';
    await browser.refused(move, 'public_name', { body: { address: NAME } });
    await browser.refused(move, 'own_address', { body: { address: HOME_AT } });
    assertEquals((await linkOf(browser))?.address, FACADE_NAME);
    const before = (await linkOf(browser))!.lastSync;
    const moved = await browser.call(move, {
      body: { address: ` ${NEW_FACADE_AT} ` },
    });
    // The answer already says what came of it.
    assert(moved.link.state === 'up');
    assertEquals(moved.link.address, NEW_FACADE_AT);
    // It is the same pairing: nothing of it is forgotten.
    assert(moved.link.lastSync !== null && moved.link.lastSync >= before!);
    await until(
      async () => (await linkOf(browser))?.inSync,
      'the link to the new address',
    );
    // Nobody is there. It is saved all the same: the server may only be off.
    const away = await browser.call(move, { body: { address: FACADE_AT } });
    assert(away.link.state === 'down' && away.link.unanswered);
    // Another server there, with a key of its own. Its problem is not one of the next address.
    await using _other = await strangerAt(FACADE_AT, port!);
    const wrong = await browser.call(move, { body: { address: FACADE_AT } });
    assert(wrong.link.state === 'down');
    assertEquals(wrong.link.problem, 'wrong-server');
    const back = await browser.call(move, { body: { address: NEW_FACADE_AT } });
    assert(back.link.state === 'up');
    assertEquals(back.link.problem, null);
  });
  // Also after a restart, because it is in the database.
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    await until(async () => (await linkOf(browser))?.inSync, 'the link again');
    assertEquals((await linkOf(browser))?.address, NEW_FACADE_AT);
  });
  assert(folder.dns.asked.includes(FACADE_NAME));
  assert(!folder.dns.asked.includes(NAME));
});

Deno.test('what comes from an earlier address never counts for the next one', async () => {
  await using house = new Household();
  await using node = new TestNode();
  await house.startFacade();
  const { link: port } = house.facadePorts;
  // It accepts every connection and never says a word.
  using silent = Deno.listen({ hostname: '127.0.0.9', port: port! });
  const arrived = Promise.withResolvers<void>();
  const connections: Deno.Conn[] = [];
  void (async () => {
    for await (const connection of silent) {
      connections.push(connection);
      arrived.resolve();
    }
  })();
  let atMove = () => {};
  const stored = new StoredHomeCertificate(node.store);
  await using link = new LinkAtHome({
    store: node.store,
    certificate: new CertificateAtHome({ stored, files: null, name: '' }),
    log: createLog('info', (line) => {
      if (line.includes(' address-changed')) atMove();
    }),
    publicName: NAME,
  });
  await link.pair(decodePairingCode(house.pairingCode())!, FACADE_AT);
  await until(() => Promise.resolve(link.link()?.inSync), 'the exchange');

  // Somebody saves something in the moment of the change, while the old session is still up.
  const { store } = node;
  const saved: Promise<void>[] = [];
  atMove = () => {
    saved.push(store.write((db) => {
      const at = formatPosition(store.run, readNode(db).seq + 1);
      const entry = { at, type: 'device-removed', device: newId() } as const;
      store.commit(() => appendEntries(db, store.run, [entry]));
      return Promise.resolve();
    }));
  };
  await link.changeAddress('127.0.0.8');
  const { state, unanswered, address } = link.link()!;
  assertEquals([state, unanswered, address], ['down', true, '127.0.0.8']);
  await Promise.all(saved);
  atMove = () => {};

  // Another change while Home still waits for the first one: both have an answer.
  let hasAnswer = false;
  const first = link.changeAddress('127.0.0.9').then(() => hasAnswer = true);
  await arrived.promise;
  await link.changeAddress(FACADE_AT);
  assertEquals(link.link()?.state, 'up');
  await new Promise((resolve) => setTimeout(resolve));
  assertEquals([hasAnswer, link.link()?.address], [true, FACADE_AT]);
  await first;
  for (const connection of connections) connection.close();
});

Deno.test('a Home that knows only the public name asks for an address', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  await folder.run(async (home) => {
    await pair(await setUp(home), house.pairingCode());
  });
  // As it was stored before the link had an address of its own.
  const db = openWriter(databaseIn(folder.data));
  const peer = readLink<{ url: string }>(db, 'peer')!;
  const { port } = new URL(peer.url);
  writeLink(db, 'peer', { ...peer, url: `https://${NAME}:${port}` });
  db.close();
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    const { attention, link } = await until(async () => {
      const seen = await browser.call('GET /overview');
      return seen.attention.length > 0 && seen;
    }, 'the question');
    assertEquals(attention, [{ kind: 'link', problem: 'no-address' }]);
    assert(link.state === 'down' && link.address === null);
    const body = { address: FACADE_AT };
    const there = await browser.call('PUT /server/address', { body });
    assertEquals(there.link.state, 'up');
    await until(async () => {
      const { link } = await browser.call('GET /server');
      return link.state === 'up' && link.inSync && link.problem === null;
    }, 'the link');
  });
  assert(!folder.dns.asked.includes(NAME));
});

Deno.test('the end of a pairing, and a new one', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  const old = house.pairingCode();
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, old);
    const login = await addDevice(browser);
    const near = house.near(home);
    const phone = new Phone(login, await calendarOf(near, login));
    await phone.save(near, 'a.ics', event('a', 'Stays'));

    await browser.call('DELETE /server', { body: { exposed: false } });
    const { link, certificate } = await browser.call('GET /server');
    // The certificate works until it ends, so the phones at home do not notice.
    assertEquals([link.state, certificate.state], ['none', 'ready']);
    await phone.refresh(near);
    assertEquals(phone.titles(), { 'a.ics': 'Stays' });

    // The Facade still belongs to the Home that left, until somebody with access to it says otherwise.
    await browser.refused('POST /server', 'server_taken', {
      body: { code: old, address: FACADE_AT },
    });
    await house.stopFacade();
    forgetHome(house.facadeData);
    await house.startFacade();
    await pair(browser, house.pairingCode());
    await until(async () => {
      phone.items.clear();
      await phone.refresh(house.away).catch(() => {});
      return phone.titles()['a.ics'] === 'Stays';
    }, 'everything at the new Facade');
  });
});

Deno.test('a restored Home gets back what only the Facade still has', async () => {
  await using house = new Household();
  const { home: folder } = house;
  const file = `${folder.dir}/backup.sqlite`;
  await house.startFacade();
  let phone: Phone;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    const login = await addDevice(browser);
    const near = house.near(home);
    phone = new Phone(login, await calendarOf(near, login));
    await phone.save(near, 'a.ics', event('a', 'Before'));
    await backUp(folder.data, file);
    await phone.save(near, 'b.ics', event('b', 'After the backup'));
    await until(async () => {
      const { link } = await browser.call('GET /server');
      return link.state === 'up' && link.inSync;
    }, 'both nodes with everything');
  });
  restore(folder.data, file);
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    const recovery = await until(async () => {
      const state = await browser.call('GET /recovery');
      return state.state === 'review' && !state.waiting && state;
    }, 'the review after the restore');
    assertEquals([recovery.paired, recovery.lostDevices], [true, 0]);
    phone.items.clear();
    await phone.refresh(house.near(home));
    assertEquals(phone.titles(), {
      'a.ics': 'Before',
      'b.ics': 'After the backup',
    });
    await browser.call('POST /recovery/finish');
    assertEquals(await browser.call('GET /recovery'), { state: 'none' });
  });
});

Deno.test('a database that was put back by hand waits for the admin, also after a restart', async () => {
  await using house = new Household();
  const { home: folder } = house;
  const database = databaseIn(folder.data);
  const copy = `${folder.dir}/copy.sqlite`;
  await house.startFacade();
  let phone: Phone;
  let lost: string;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    const login = await addDevice(browser);
    lost = (await addDevice(browser)).id;
    const near = house.near(home);
    phone = new Phone(login, await calendarOf(near, login));
    await phone.save(near, 'a.ics', event('a', 'Before'));
    await pairedAgain(home);
  });
  // The program has ended, so the one file has everything. A snapshot of the machine does the same.
  assert(
    ![...Deno.readDirSync(folder.data)].some(({ name }) =>
      name.endsWith('-wal')
    ),
  );
  Deno.copyFileSync(database, copy);
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    await browser.call('DELETE /devices/:device', { path: [lost] });
    await phone.save(house.near(home), 'b.ics', event('b', 'Afterwards'));
    await pairedAgain(home);
  });
  Deno.copyFileSync(copy, database);

  const asks = async (browser: Browser) => {
    const { attention } = await browser.call('GET /overview');
    return attention.some(({ kind }) => kind === 'unexpected-restore');
  };
  const devices = async (browser: Browser) =>
    (await browser.call('GET /devices')).devices.map(({ id }) => id);
  const seen = async (home: Home) => {
    phone.items.clear();
    await phone.refresh(house.near(home));
    return phone.titles();
  };
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    await until(() => asks(browser), 'the question');
    // The Facade was there, so the pages must not say that it is out of reach.
    const { link } = await browser.call('GET /overview');
    assert(link.state === 'down');
    assertEquals(
      [link.waits, link.unanswered, link.minutes.includes('down')],
      ['answer', false, false],
    );
    assertEquals(await seen(home), { 'a.ics': 'Before' });
    assert((await devices(browser)).includes(lost));
  });
  await house.stopFacade();
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    // Nobody can ask the Facade now, and Home still knows.
    assert(await asks(browser));
    await house.startFacade();
    await browser.call('POST /recovery/confirm');
    await afterCheckIn(browser, async () => {
      const state = await browser.call('GET /recovery');
      return state.state === 'review' && !state.waiting;
    }, 'everything from the Facade');
    assert(!await asks(browser));
    const all = { 'a.ics': 'Before', 'b.ics': 'Afterwards' };
    assertEquals(await seen(home), all);
    assert(!(await devices(browser)).includes(lost));
  });
});

Deno.test('a renewal that fails is in the log once, and both go on with the good certificate', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  const { settings } = house.ca;
  // It is due as soon as it is there, and then nobody can reach port 80 any more.
  settings.days = 0.01;
  settings.chain = (chain) => {
    settings.failCheck = 'connection';
    return chain;
  };
  const failures = () =>
    house.facadeLog.filter((line) => line.includes(' certificate-failed '))
      .map((line) => line.replace(/^\S+ /, ''));
  await folder.run(async (home) => {
    const browser = await setUp(home);
    const body = { code: house.pairingCode(), address: FACADE_AT };
    await browser.call('POST /server', { body });
    await until(async () => {
      const { certificate } = await browser.call('GET /server');
      return certificate.state !== 'waiting';
    }, 'the first certificate at Home');
  });
  await until(
    () => Promise.resolve(failures().length > 0),
    'the failure in the log',
  );
  const [line] = failures();
  assert(line.startsWith('error certificate-failed error=connection '));
  assertStringIncludes(
    line,
    'reason="The certificate service could not connect to port 80',
  );
  assertStringIncludes(line, ' validUntil=20');

  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    const { validUntil, reason } = await afterCheckIn(browser, async () => {
      const { certificate } = await browser.call('GET /server');
      return certificate.state === 'failed' && certificate;
    }, 'the failure in the pages');
    assertEquals(reason, 'connection');
    assert(validUntil !== null && validUntil > Date.now());
    for (const node of [house.near(home), house.away]) {
      const { status } = await node.send('PROPFIND', '/dav/');
      assertEquals(status, 401);
    }
  });
  assertEquals(failures(), [line]);
  // Whoever looks after a restart finds it too.
  await house.stopFacade();
  await house.startFacade();
  await until(
    () => Promise.resolve(failures().length > 1),
    'the failure in the log after a restart',
  );
  assertEquals(failures(), [line, line]);
});

Deno.test('a Facade without a Home tells strangers nothing', async () => {
  await using house = new Household();
  await house.startFacade();
  // No certificate yet, so no connection for apps.
  await assertRejects(() => house.away.send('GET', '/'));
  const at = `http://${FACADE_AT}:${house.facadePorts.http}`;
  for (const path of ['/', '/dav/', '/api/v1/session']) {
    const answer = await fetch(at + path);
    await answer.body?.cancel();
    assertEquals(answer.status, 404);
  }
  // This machine may ask whether it works.
  assertEquals((await (await fetch(`${at}/health`)).text()).trim(), 'ok');
});

Deno.test('a calendar whose key cannot be replaced is shown until it is', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  const change = (sql: string) => {
    const db = openWriter(databaseIn(folder.data));
    db.exec(sql);
    db.close();
  };
  const attention = async (browser: Browser) =>
    (await browser.call('GET /overview')).attention
      .filter(({ kind }) => kind === 'keys');
  const count = () =>
    Object.values(collectionKeys(folder.data)).map(({ length }) => length);
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    // The first in the order in which they get their keys.
    const [id] = Object.keys(collectionKeys(folder.data));
    change(`CREATE TRIGGER broken BEFORE INSERT ON seal_roots
      WHEN NEW.collection = '${id}' BEGIN SELECT RAISE(ABORT, 'no'); END`);
    await browser.call('DELETE /server', { body: { exposed: true } });
    await until(() => Promise.resolve(count()[1] === 2), 'the other key');
    assertEquals(count(), [1, 2]);
    assertEquals(await attention(browser), [{ kind: 'keys', collections: 1 }]);
  });
  change('DROP TRIGGER broken');
  await folder.run(async (home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    await until(
      async () => (await attention(browser)).length === 0,
      'the last key',
    );
    assertEquals(count(), [2, 2]);
  });
});

/** Every key of the calendars and address books of Home, the oldest first. */
function collectionKeys(data: string): Record<string, string[]> {
  const db = openReader(databaseIn(data));
  try {
    const all = rows<{ collection: string; key: string }>(
      db,
      'SELECT collection, key FROM seal_roots ORDER BY collection, ord',
    );
    const keys: Record<string, string[]> = {};
    for (const { collection, key } of all) (keys[collection] ??= []).push(key);
    return keys;
  } finally {
    db.close();
  }
}

Deno.test('a new public server gets a new key, and the old certificate ends when nobody needs it', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  const { ca } = house;
  const checked = Promise.withResolvers<void>();
  let oldKey: string | null, oldChain: string;
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    oldKey = house.facadeKey();
    oldChain = await shownBy(home.ports.https);
    assertEquals(await shownBy(house.facadePorts.https, FACADE_AT), oldChain);
    const before = collectionKeys(folder.data);
    await browser.call('DELETE /server', { body: { exposed: false } });
    assertEquals(house.facadeKey(), oldKey);
    assertEquals(await shownBy(home.ports.https), oldChain);
    assertEquals(collectionKeys(folder.data), before);

    await house.stopFacade();
    forgetHome(house.facadeData);
    await house.startFacade();
    // The authority takes its time.
    ca.settings.before = async (path) => {
      if (path.startsWith('/challenge')) await checked.promise;
      return undefined;
    };
    await browser.call('POST /server', {
      body: { code: house.pairingCode(), address: FACADE_AT },
    });
    await until(
      () => Promise.resolve(house.facadeKey() !== null),
      'the key at the Facade',
    );
    assert(house.facadeKey() !== oldKey);
    // Until then the phones at home have only the old one.
    await until(
      () => Promise.resolve(ca.log.some((one) => one.includes('/challenge'))),
      'the question of the authority',
    );
    assertEquals(await shownBy(home.ports.https), oldChain);
    assertEquals(ca.revoked, []);
  });

  // Home stops in the middle of the change.
  await folder.run(async (home) => {
    const shownAtRevocation: string[] = [];
    ca.settings.before = async (path) => {
      if (path !== '/revoke') return undefined;
      shownAtRevocation.push(await shownBy(home.ports.https));
      return undefined;
    };
    assertEquals(await shownBy(home.ports.https), oldChain);
    checked.resolve();
    await until(
      () => Promise.resolve(ca.revoked.length > 0),
      'the end of the old certificate',
    );
    const now = await shownBy(home.ports.https);
    assertEquals(now, await shownBy(house.facadePorts.https, FACADE_AT));
    assertEquals(shownAtRevocation, [now]);
    assertEquals(ca.revoked, [{ certificate: oldChain, reason: 1 }]);
  });
  // It is done once.
  await folder.run(async (home) => {
    await pairedAgain(home);
    assertEquals(ca.revoked.length, 1);
  });
});

async function pairedAgain(home: Home): Promise<void> {
  const browser = browserAt(home);
  await browser.signIn('anna', PASSWORD);
  await until(async () => {
    const { link } = await browser.call('GET /server');
    return link.state === 'up' && link.inSync;
  }, 'the link');
}

Deno.test('after a break-in everything that the server had is replaced at once', async () => {
  await using house = new Household();
  const { home: folder } = house;
  await house.startFacade();
  const { ca } = house;
  let oldChain: string;
  let before: Record<string, string[]>;
  const replaced = () =>
    Object.entries(collectionKeys(folder.data)).every(([id, keys]) =>
      keys.length === before[id].length + 1
    );
  const log = await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    await addDevice(browser);
    oldChain = await shownBy(home.ports.https);
    before = collectionKeys(folder.data);
    assertEquals(Object.keys(before).length, 2);
    ca.settings.before = (path) =>
      path === '/revoke' ? ca.problem('serverInternal', 500) : undefined;
    await browser.call('DELETE /server', { body: { exposed: true } });
    await until(() => Promise.resolve(replaced()), 'the new keys');
    await until(
      () => Promise.resolve(ca.log.some((one) => one.includes('/revoke'))),
      'the first try',
    );
    // Phones at home have nothing better yet.
    assertEquals(await shownBy(home.ports.https), oldChain);
  });
  assert(log.some((line) => line.includes('certificate-not-revoked')));
  assertEquals(ca.revoked, []);
  ca.settings.before = undefined;
  await folder.run(async (home) => {
    await until(
      () => Promise.resolve(ca.revoked.length > 0),
      'the revocation after the restart',
    );
    assertEquals(ca.revoked, [{ certificate: oldChain, reason: 1 }]);
    assert(replaced());

    // The next one starts with new keys only.
    await house.stopFacade();
    forgetHome(house.facadeData);
    await house.startFacade();
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    await pair(browser, house.pairingCode());
    const ready = await until(async () => {
      const now = await shownBy(home.ports.https);
      return now !== oldChain && now;
    }, 'the new certificate at home');
    assertEquals(ready, await shownBy(house.facadePorts.https, FACADE_AT));
    const login = await addDevice(browser);
    const near = house.near(home);
    const phone = new Phone(login, await calendarOf(near, login));
    assertEquals(await phone.save(near, 'a.ics', event('a', 'New')), 201);
    await until(async () => {
      phone.items.clear();
      await phone.refresh(house.away).catch(() => {});
      return phone.titles()['a.ics'] === 'New';
    }, 'the event at the new Facade');
    assertEquals(
      ca.revoked.some(({ certificate }) => certificate === ready),
      false,
    );
  });
});

Deno.test('a restore does not undo deletions that the Facade knows, except in the way of the guide', async () => {
  await using house = new Household();
  const { home: folder } = house;
  const file = `${folder.dir}/backup.sqlite`;
  await house.startFacade();
  let phone: Phone;
  let extra: string;
  const names = async (browser: Browser) =>
    (await browser.call('GET /collections')).map(({ name }) => name).sort();
  await folder.run(async (home) => {
    const browser = await setUp(home);
    await pair(browser, house.pairingCode());
    const login = await addDevice(browser);
    const near = house.near(home);
    phone = new Phone(login, await calendarOf(near, login));
    // Not before, or it could be the calendar of the phone.
    const [person] = await browser.call('GET /people');
    const added = await browser.call('POST /collections', {
      body: {
        name: 'Choir',
        color: '#2f7d6b',
        owner: person.id,
        contents: 'events',
      },
    });
    extra = added.id;
    await phone.save(near, 'a.ics', event('a', 'One'));
    await phone.save(near, 'b.ics', event('b', 'Two'));
    await pairedAgain(home);
    await backUp(folder.data, file);
    await phone.remove(near, 'a.ics');
    await phone.remove(near, 'b.ics');
    await browser.call('DELETE /collections/:id', { path: [extra] });
    await pairedAgain(home);
  });
  const restored = async (home: Home) => {
    const browser = browserAt(home);
    await browser.signIn('anna', PASSWORD);
    return browser;
  };
  const seen = async (node: Parameters<Phone['refresh']>[0]) => {
    phone.items.clear();
    await phone.refresh(node);
    return phone.titles();
  };

  restore(folder.data, file);
  await folder.run(async (home) => {
    const browser = await restored(home);
    await until(async () => {
      const state = await browser.call('GET /recovery');
      return state.state === 'review' && !state.waiting;
    }, 'everything from the Facade');
    assertEquals(await seen(house.near(home)), {});
    assert(!(await names(browser)).includes('Choir'));
    // One event comes back from its history, on both.
    const { items } = await browser.call('GET /history');
    const item = items.find(({ title }) => title === 'One')!;
    const { versions } = await browser.call('GET /items/:item', {
      path: [item.id],
    });
    const before = versions.find(({ content }) => content !== null)!;
    await browser.call('POST /items/:item/restore', {
      path: [item.id],
      body: {
        version: before.id,
        seen: versions.filter(({ state }) =>
          state === 'shown' || state === 'competing'
        ).map(({ id }) => id),
      },
    });
    assertEquals(Object.values(await seen(house.near(home))), ['One']);
  });

  await house.stopFacade();
  forgetHome(house.facadeData);
  restore(folder.data, file, Date.now() + 60_000);
  await house.startFacade();
  await folder.run(async (home) => {
    const browser = await restored(home);
    await browser.call('DELETE /server', { body: { exposed: false } });
    await pair(browser, house.pairingCode());
    const all = { 'a.ics': 'One', 'b.ics': 'Two' };
    assertEquals(await seen(house.near(home)), all);
    assert((await names(browser)).includes('Choir'));
    await until(async () => {
      const titles = await seen(house.away).catch(() => null);
      return JSON.stringify(titles) === JSON.stringify(all);
    }, 'the same at the new Facade');
  });
});
