// The built pages with a whole Home behind them, in a real browser: from the code in the log to a phone that syncs.
//   deno task test:pages     needs `web/dist` and Chromium
import {
  assert,
  assertEquals,
  assertMatch,
  assertStringIncludes,
} from '@std/assert';
import { HOME, startChromium } from '../../web/browser/chromium.ts';
import { readCodes } from '../../web/browser/qr-reader.ts';
import { until } from '../household.ts';
import { authority, event, HomeFolder, ICS, NAME } from '../setup.ts';
import { openSigned } from './openssl.ts';

Deno.test('from the code in the log to a phone that syncs', async () => {
  await using folder = new HomeFolder();
  const chromium = await startChromium();
  try {
    const page = await chromium.open();
    const lines = await folder.run(async (home) => {
      const at = `http://127.0.0.1:${home.ports.http}`;
      const code = / setup code=(\S+)$/m.exec(home.log.join('\n'))![1];
      await page.goto(`${at}/`);
      await page.title('Welcome to Altay');
      await page.fill('One-time code', 'wrong');
      await page.click('Continue');
      await page.sees('from the log of Altay.');
      await page.fill('One-time code', code);
      await page.click('Continue');
      await page.title('Your account');
      await page.fill('Full name', 'Ada Vale');
      await page.fill('Username', 'ada');
      await page.fill('Web password', 'a long web password');
      await page.click('Continue');
      await page.title('Your first calendar');
      await page.fill('Name', 'Family');
      await page.click('Finish setup');
      await page.title('Overview');

      await page.goto(`${at}/#/devices/add/ada`);
      await page.title('Add a device');
      await page.click('Set up DAVx5');
      await page.title('Connect DAVx5');
      await page.sees(`https://${NAME}`);
      const text = await page.evaluate<string>('document.body.innerText');
      // As it is shown, in two lines.
      const password = /([a-z]{3,9}-){2}\s*[a-z]{3,9}-[a-z]{3,9}/.exec(
        text.replace(/\s+/g, ' '),
      )![0];

      const person = { username: 'ada', password };
      const found = await home.send('PROPFIND', '/dav/calendars/ada/', {
        person,
        headers: { depth: '1' },
      });
      const list = await found.text();
      assertStringIncludes(list, '<d:displayname>Family</d:displayname>');
      const path = /<d:href>(\/dav\/calendars\/ada\/[^<]+\/)</.exec(list)![1];
      const saved = await home.send('PUT', `${path}a.ics`, {
        person,
        headers: ICS,
        body: event('a', 'Lunch'),
      });
      assertEquals(saved.status, 201);

      // From the screen of a computer to a phone on which nobody has signed in.
      const named = `http://${HOME}:${home.ports.http}`;
      const computer = await chromium.open();
      await computer.goto(`${named}/`);
      await computer.fill('Username', 'ada');
      await computer.fill('Web password', 'a long web password');
      await computer.click('Sign in');
      await computer.title('Overview');
      await computer.goto(`${named}/#/devices/add`);
      await computer.title('Add a device');
      await computer.click('Set up iPhone');
      await computer.title('Connect iPhone');
      const picture = `${folder.dir}/screen.png`;
      await computer.picture(picture);
      const [address] = await readCodes(picture);
      const phone = await chromium.open({ phone: true });
      await phone.goto(`${named}/p/bdkm-rtwx-hjqs`);
      await phone.title('This address does not work');
      await phone.sees('choose Set up again');
      // The page above may connect to nothing, so somebody else asks.
      const load = async () => {
        const answer = await fetch(address.replace(HOME, '127.0.0.1'));
        return { status: answer.status, bytes: await answer.bytes() };
      };
      const { status, bytes } = await load();
      assertEquals(status, 200);
      const profile = await openSigned(bytes, authority.root);
      assertMatch(profile, /^<\?xml .*<\/plist>\n$/s);
      const inside = (key: string) =>
        new RegExp(`<key>${key}</key>\\s*<string>([^<]+)`).exec(profile)![1];
      assertEquals(inside('CalDAVHostName'), NAME);
      // The page of the computer sees each step, without anybody touching it.
      await computer.sees('Profile loaded');
      const answer = await home.send('PROPFIND', '/dav/calendars/ada/', {
        headers: { depth: '0' },
        person: {
          username: inside('CardDAVUsername'),
          password: inside('CardDAVPassword'),
        },
      });
      assertEquals(answer.status, 207);
      await answer.body?.cancel();
      await computer.sees('Connected');
      await computer.sees('There is nothing more to do here.');
      await computer.click('Done');
      await computer.title('Devices');
      await until(
        async () => (await load()).status === 404,
        'the end of the address after Done',
      );

      // Somebody loads the profile, and then types the password after all: into Calendar first, then into Contacts.
      await computer.goto(`${named}/#/devices/add`);
      await computer.title('Add a device');
      await computer.click('Set up iPhone');
      await computer.title('Connect iPhone');
      const textOf = (selector: string) =>
        computer.evaluate<string>(
          `document.querySelector('${selector}').textContent`,
        );
      const { pathname } = new URL(await textOf('.address'));
      const loaded = await fetch(`${at}${pathname}`);
      assertEquals(loaded.status, 200);
      await loaded.body?.cancel();
      await computer.sees('Profile loaded');
      await computer.click('Set it up by hand instead');
      for (const kind of ['calendars', 'contacts']) {
        const typed = { username: 'ada', password: await textOf('.secret') };
        const account = await home.send('PROPFIND', `/dav/${kind}/ada/`, {
          headers: { depth: '0' },
          person: typed,
        });
        assertEquals(account.status, 207);
        await account.body?.cancel();
        await computer.sees('Connected');
        await computer.sees('Choose Done when everything has arrived.');
      }
      await computer.click('Done');
      await computer.title('Devices');
      assertEquals([...computer.errors, ...phone.errors], []);
      assertEquals([...computer.outside, ...phone.outside], []);
      await computer.close();
      await phone.close();
      assertEquals(page.errors, []);
      assertEquals(page.outside, []);
    });
    assert(!lines.some((line) => line.includes(' error ')));

    // After a restart the browser is still signed in, and another one has to sign in.
    await folder.run(async ({ ports }) => {
      const at = `http://127.0.0.1:${ports.http}/`;
      await page.goto(at);
      await page.title('Overview');
      await page.sees("Ada's Android phone");
      const other = await chromium.open({ phone: true });
      await other.goto(at);
      await other.title('Sign in at home');
      await other.fill('Username', 'ada');
      await other.fill('Web password', 'a long web password');
      await other.click('Sign in');
      await other.title('Overview');
      assertEquals([...page.errors, ...other.errors], []);
      await other.close();
    });
    await page.close();
  } finally {
    await chromium.close();
  }
});
