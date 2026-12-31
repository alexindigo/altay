// Every screen, in both sizes and both themes: no errors, nothing outside, nothing cut or covered, and accessible.
// With ALTAY_PICTURES set to a folder, a picture of each is written there.
import { assertEquals } from '@std/assert';
import { SETUP_CODE } from '../../../web/dev/home.ts';
import { type Screen, screens } from '../../../web/dev/screens.ts';
import type { Page } from './chromium.ts';
import {
  edgeProblems,
  fieldProblems,
  layoutProblems,
  middleProblems,
  smallFields,
} from './layout.ts';
import { withWorld } from './world.ts';

const pictures = Deno.env.get('ALTAY_PICTURES');
const only = Deno.env.get('ALTAY_SCREENS')?.split(',');
const axe = await Deno.readTextFile(
  new URL('../../../web/node_modules/axe-core/axe.min.js', import.meta.url),
);

async function follow(page: Page, steps: Screen['steps']): Promise<void> {
  if (!steps) return;
  if (steps === 'sign-in') {
    await page.fill('Username', 'mara');
    await page.fill('Web password', 'wrong');
    await page.click('Sign in');
    return await page.sees('Sign-in is paused');
  }
  if (steps === 'expired' || steps === 'unreachable') {
    await page.fill('Pairing code', steps);
    await page.fill('Address of the public server', '203.0.113.7');
    await page.click('Pair server');
    return await page.sees(
      steps === 'expired'
        ? 'This code no longer works'
        : 'The public server does not answer',
    );
  }
  if (steps === 'public-name') {
    await page.fill('Address', 'sync.vale.example');
    await page.click('Save address');
    return await page.sees('This is the public name.');
  }
  if (steps === 'exposed') {
    await page.click('Somebody may have had access to it.');
    return await page.sees('remove each device and add it again');
  }
  if (steps === 'again') {
    await page.click('Set up again');

    return await page.title('Connect iPhone');
  }
  if (steps === 'over') {
    await page.click('Set up iPhone');
    return await page.sees('The time is over.');
  }
  if (steps === 'code' || steps === 'person' || steps === 'typed-code') {
    await page.fill('One-time code', SETUP_CODE);
    if (steps === 'typed-code') return;
    await page.click('Continue');
    await page.title('Your account');
    if (steps === 'code') return;
    await page.fill('Full name', 'Mara Vale');
    await page.fill('Username', 'mara');
    await page.fill('Web password', 'example');
    await page.click('Continue');
    return await page.title('Your first calendar');
  }
  await page.click(`Set up ${steps.connect}`);
  await page.title(`Connect ${steps.connect}`);
  if (steps.unfold) {
    await page.evaluate(
      `document.querySelectorAll('main details').forEach((one) => one.open = true)`,
    );
  }
  if (steps.then) {
    const isLoaded = await page.evaluate<boolean>(`(async () => {
      const address = document.querySelector('.address');
      if (address) await fetch(address.textContent);
      return address !== null;
    })()`);
    // Whoever types the password has none.
    if (isLoaded || steps.then === 'loaded') await page.sees('Profile loaded');
  }
  if (steps.then === 'connected') {
    await page.evaluate(
      `fetch('/dev/sign-in/' + location.hash.split('/').pop())`,
    );
    await page.sees('Connected');
  }
  if (steps.reload) await page.reload();
}

async function accessibilityProblems(page: Page): Promise<string[]> {
  await page.evaluate(`window.axe || (() => { ${axe} })();0`);
  return await page.evaluate(`axe.run(document, { resultTypes: ['violations'] })
    .then(({ violations }) => violations.map(({ id, nodes }) => id + ': ' + nodes[0].html.slice(0, 160) + ' ' + nodes[0].failureSummary))`);
}

/** Desktop or phone, light or dark: named as the pictures of the design. */
const views = [
  { name: 'dl', phone: false, dark: false },
  { name: 'dd', phone: false, dark: true },
  { name: 'pd', phone: true, dark: true },
  { name: 'pl', phone: true, dark: false },
];

Deno.test('screens', async (t) => {
  if (pictures) await Deno.mkdir(pictures, { recursive: true });
  await withWorld(async ({ open }) => {
    for (const screen of screens) {
      if (only && !only.includes(screen.name)) continue;
      await t.step(screen.name, async (t) => {
        const page = await open(screen);
        try {
          await follow(page, screen.steps);
          await page.settled();
          await page.evaluate('document.activeElement.blur()');
          for (const { name, phone, dark } of views) {
            await t.step(name, async () => {
              await page.show({ phone, dark });
              if (pictures) {
                await page.picture(`${pictures}/${screen.name}-${name}.png`);
              }
              assertEquals(await page.evaluate(layoutProblems), []);
              assertEquals(await page.evaluate(middleProblems), []);
              assertEquals(await page.evaluate(fieldProblems), []);
              assertEquals(await page.evaluate(edgeProblems), []);
              if (phone) assertEquals(await page.evaluate(smallFields), []);
              // The colors are the same in both sizes.
              if (!phone || !dark) {
                assertEquals(await accessibilityProblems(page), []);
              }
            });
          }
          assertEquals(page.errors, []);
          assertEquals(page.outside, []);
        } finally {
          await page.close();
        }
      });
    }
  });
});
