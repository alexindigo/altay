// The arrow of a list belongs to it, for the mouse and for long names.
import { assert, assertEquals } from '@std/assert';
import { fieldProblems } from './layout.ts';
import { withWorld } from './world.ts';

const person = `document.querySelector('[name=person]')`;

Deno.test('dropdown', async (t) => {
  await withWorld(async ({ open }) => {
    await t.step('a click on the arrow opens the list', async () => {
      const page = await open({
        scenario: 'everyday',
        hash: '#/devices/add/jun',
      });
      const arrow = await page.evaluate<{ x: number; y: number }>(`(() => {
        const box = ${person}.parentElement.querySelector('.icon').getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`);
      assertEquals(await page.evaluate(`${person}.matches(':open')`), false);
      await page.clickAt(arrow);
      await page.waitFor(`${person}.matches(':open')`);
      await page.close();
    });

    await t.step('a long name ends before the arrow', async () => {
      const page = await open({
        scenario: 'everyday',
        hash: '#/devices/add/jun',
      }, { phone: true });
      await page.evaluate(
        `${person}.selectedOptions[0].text = 'Maximiliana '.repeat(20)`,
      );
      assert(await page.evaluate(`${person}.checkVisibility()`));
      assertEquals(await page.evaluate(fieldProblems), []);
      assertEquals(
        await page.evaluate(`getComputedStyle(${person}).textOverflow`),
        'ellipsis',
      );
      await page.close();
    });
  });
});
