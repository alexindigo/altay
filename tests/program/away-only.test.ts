// A phone that only ever talks to the public server: Home hears of it all the same (Home-Facade API, amendment 37).
import { assert, assertEquals } from '@std/assert';
import { databaseIn } from '#altay/program/data-folder.ts';
import { NOTIFY } from '#altay/program/settings.ts';
import { openReader, rows } from '#altay/store/database.ts';
import {
  browserAt,
  Household,
  pair,
  PASSWORD,
  setUp,
  statusFor,
  until,
} from './household.ts';

for (const notify of NOTIFY) {
  Deno.test(`Home knows a phone that is only ever at the Facade, with notify = ${notify}`, async () => {
    await using house = new Household();
    const { home: folder } = house;
    folder.environment.ALTAY_LINK_NOTIFY = notify;
    await house.startFacade();
    const path: [string] = [''];
    let firstSeen = 0;
    await folder.run(async (home) => {
      const browser = await setUp(home);
      await pair(browser, house.pairingCode());
      const { person } = await browser.signIn('anna', PASSWORD);
      const { device, password } = await browser.call('POST /devices', {
        body: { person: person.id, kind: 'iphone' },
      });
      path[0] = device.id;
      const read = () => browser.call('GET /devices/:device', { path });
      const phone = { username: 'anna', password };
      await until(
        async () =>
          (await browser.call('GET /server')).link.state === 'up' &&
          await statusFor(house.away, phone) === 207,
        'the phone at the Facade',
      );
      if (notify === 'poll') {
        // Nothing tells Home. It hears of the phone when it checks in the next time.
        assertEquals((await read()).lastSeen, null);
        await browser.call('POST /server/check');
        assert((await read()).lastSeen !== null);
      }
      // With the wake signal by itself. Without that it could take 5 minutes.
      firstSeen = await until(async () => (await read()).lastSeen, 'the phone');
      assert(Math.abs(Date.now() - firstSeen) < 10 * 60_000);
      const { devices } = await browser.call('GET /devices');
      assertEquals(devices.map(({ lastSeen }) => lastSeen), [firstSeen]);
      const { message } = await browser.refused(
        'POST /devices/:device/setup',
        'in_use',
        { path },
      );
      assert(message.includes('has connected already'), message);
      assertEquals(await statusFor(house.away, phone), 207);

      // Like a first time at Home it is on the disk at once.
      const db = openReader(databaseIn(folder.data));
      try {
        assertEquals(
          rows<{ seen: number }>(db, 'SELECT seen FROM device_details')
            .map(({ seen }) => seen),
          [firstSeen],
        );
      } finally {
        db.close();
      }
    });
    // Home alone still knows it. And nothing of all this is a failure.
    await house.stopFacade();
    await folder.run(async (home) => {
      const browser = browserAt(home);
      await browser.signIn('anna', PASSWORD);
      const { lastSeen } = await browser.call('GET /devices/:device', { path });
      assert(lastSeen !== null && lastSeen >= firstSeen);
    });
    for (const line of house.facadeLog) {
      assert(!line.includes(' error ') && !line.includes(path[0]), line);
    }
  });
}
