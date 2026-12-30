// The built pages with a whole Home behind them, in a real browser: from the code in the log to a phone that syncs.
//   deno task test:pages     needs `web/dist` and Chromium
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { startChromium } from '../../web/browser/chromium.ts';
import { event, HomeFolder, ICS, NAME } from '../setup.ts';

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
