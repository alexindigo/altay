// Everything without a mouse.
import { assert, assertEquals } from '@std/assert';
import type { Page } from './chromium.ts';
import { withWorld } from './world.ts';

/** Goes on with Tab until the control has the focus, as a person would. */
async function tabTo(page: Page, name: string): Promise<void> {
  const met: string[] = [];
  for (let count = 0; count < 60; count++) {
    await page.press('Tab');
    const now = await page.focused();
    if (now === name) {
      const ring = await page.evaluate<string>(
        `getComputedStyle(document.activeElement.closest('.frame') ?? document.activeElement).outline`,
      );
      assert(ring.includes('3px'), `"${name}" has no focus ring: ${ring}`);
      return;
    }
    met.push(now);
  }
  throw new Error(`Tab does not reach "${name}", only ${met.join(' | ')}`);
}

Deno.test('keyboard', async (t) => {
  await withWorld(async ({ open }) => {
    await t.step('through the menu, and out of it with Escape', async () => {
      const page = await open({ scenario: 'everyday', hash: '#/' });
      await tabTo(page, 'Account of Mara Vale');
      await page.press('Enter');
      await tabTo(page, 'Settings');
      await page.press('Escape');
      assertEquals(await page.focused(), 'Account of Mara Vale');
      assertEquals(
        await page.evaluate(`document.querySelector('.account').open`),
        false,
      );
      await page.press('Enter');
      await tabTo(page, 'Settings');
      await page.press('Enter');
      await page.title('Settings');
      assertEquals(await page.focused(), 'Settings');
      assertEquals(
        await page.evaluate(`document.querySelector('.account').open`),
        false,
      );
      await page.close();
    });

    await t.step('a new page has the focus on its heading', async () => {
      const page = await open({ scenario: 'everyday', hash: '#/' });
      await tabTo(page, 'Devices');
      await page.press('Enter');
      await page.title('Devices');
      await page.waitFor(`document.activeElement.tagName === 'H1'`);
      assertEquals(await page.evaluate('document.title'), 'Devices / Altay');
      await page.close();
    });

    await t.step('share a calendar', async () => {
      const page = await open({
        scenario: 'everyday',
        hash: '#/calendars/contacts',
      });
      await tabTo(page, 'Family member');
      await page.press('Tab');
      assertEquals(await page.focused(), 'View contacts');
      await page.press('ArrowDown');
      assertEquals(await page.focused(), 'View and change contacts');
      await tabTo(page, 'Share');
      await page.press('Enter');
      await page.sees('Jun can change it');
      await page.close();
    });

    await t.step('choose from a list', async () => {
      const page = await open({
        scenario: 'everyday',
        hash: '#/devices/add/jun',
      });
      const chosen =
        `document.querySelector('[name=person]').selectedOptions[0].text`;
      await tabTo(page, 'Family member');
      assertEquals(await page.evaluate(chosen), 'Jun Vale');
      await page.press('ArrowDown');
      await page.waitFor(`${chosen} !== 'Jun Vale'`);
      await page.close();
    });

    await t.step('a dialog keeps the focus and gives it back', async () => {
      const page = await open({
        scenario: 'everyday',
        hash: '#/calendars/weekends',
      });
      await tabTo(page, 'Stop sharing with Jun Vale');
      await page.press(' ');
      await page.sees('Jun will lose access');
      const inside =
        `document.querySelector('dialog').contains(document.activeElement)`;
      assertEquals(await page.evaluate(inside), true);
      await page.press('Tab');
      assertEquals(await page.focused(), 'Cancel');
      await page.press('Enter');
      await page.waitFor(`!document.querySelector('dialog')`);
      assertEquals(await page.focused(), 'Stop sharing with Jun Vale');
      await page.close();
    });

    await t.step('Enter in a name does not add a device', async () => {
      const page = await open({
        scenario: 'everyday',
        hash: '#/devices/add/jun',
      });
      await page.fill('Device name (optional)', 'Phone');
      await page.press('Enter');
      await page.title('Add a device');
      await tabTo(page, 'Set up iPhone');
      await page.press('Enter');
      await page.title('Connect iPhone');
      await page.close();
    });
  });
});
