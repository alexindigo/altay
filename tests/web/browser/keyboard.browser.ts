// Everything without a mouse.
import { assert, assertEquals } from '@std/assert';
import type { Page } from './chromium.ts';
import { withWorld } from './world.ts';
import { accountProblems, layoutProblems } from './layout.ts';
import {
  type Appearance,
  appearanceProblems,
  observeAppearance,
} from './appearance.ts';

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
      assertEquals(
        await page.evaluate(
          `getComputedStyle(document.activeElement.closest('.frame') ?? document.activeElement).outlineOffset`,
        ),
        '3px',
      );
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

    await t.step(
      'the signed-in header has local faces, mark and stable two-theme geometry',
      async () => {
        const output = Deno.env.get('ALTAY_HEADER_OUTPUT');
        if (output) await Deno.mkdir(output, { recursive: true });
        for (const phone of [false, true]) {
          const frames: unknown[] = [];
          for (const dark of [false, true]) {
            const page = await open({ scenario: 'everyday', hash: '#/' }, {
              phone,
              dark,
              width: phone ? 390 : 1360,
              height: phone ? 844 : 768,
              deviceScaleFactor: 1.5,
            });
            try {
              assertEquals(
                await page.evaluate(`(async () => {
                const faces = await Promise.all([400,700].map((weight) => document.fonts.load(weight + ' 16px "Instrument Sans"')));
                await document.fonts.ready;
                const logo = document.querySelector('.brand img');
                await logo.decode();
                return [faces.map((set) => set.length), logo.naturalWidth, logo.naturalHeight,
                  [...document.querySelectorAll('nav a')].map((a) => a.textContent)];
              })()`),
                [[1, 1], 128, 128, [
                  'Overview',
                  'Devices',
                  'Calendars',
                  'People',
                  'Conflicts',
                ]],
              );
              await page.show({
                phone,
                dark,
                width: phone ? 390 : 1360,
                height: phone ? 844 : 768,
                deviceScaleFactor: 1.5,
              });
              const geometry = await page.evaluate<number[][]>(
                `['.top','.bar','.brand','nav','.profile'].map((selector) => {
              const b = document.querySelector(selector).getBoundingClientRect();
              return [b.x,b.y,b.width,b.height];
            })`,
              );
              frames.push(geometry);
              if (!phone) {
                const expected = [
                  [0, 0, 1360, 60],
                  [68, 0, 1224, 60],
                  [68, 8.5, 115.45, 43],
                  [364.61, 0, 633.94, 60],
                  [1179.69, 11, 112.31, 38],
                ];
                for (let i = 0; i < expected.length; i++) {
                  geometry[i].forEach((value, j) =>
                    assert(
                      Math.abs(value - expected[i][j]) <= .5,
                      `header ${i}/${j}: ${value} != ${expected[i][j]}`,
                    )
                  );
                }
              }
              assertEquals(await page.evaluate(layoutProblems), []);
              if (output) {
                await page.picture(
                  `${output}/2-header-${phone ? 'phone' : 'desktop'}-${
                    dark ? 'dark' : 'light'
                  }.png`,
                );
                await Deno.writeTextFile(
                  `${output}/2-header-${phone ? 'phone' : 'desktop'}-${
                    dark ? 'dark' : 'light'
                  }.json`,
                  JSON.stringify(geometry),
                );
              }
              assertEquals(page.errors, []);
              assertEquals(page.outside, []);
            } finally {
              await page.close();
            }
          }
          assertEquals(frames[0], frames[1]);
        }
      },
    );

    await t.step(
      'signed-in header reflows without clipping at every breakpoint and enlarged text',
      async () => {
        const page = await open({ scenario: 'everyday', hash: '#/settings' });
        try {
          for (const dark of [false, true]) {
            for (
              const width of [
                320,
                390,
                640,
                780,
                781,
                1040,
                1041,
                1280,
                1360,
                1440,
                1920,
                2048,
              ]
            ) {
              await page.show({ width, dark, phone: width <= 780 });
              assertEquals(
                await page.evaluate(layoutProblems),
                [],
                `${width}/${dark}`,
              );
              await page.click('Account of Mara Vale');
              assertEquals(
                await page.evaluate(accountProblems),
                [],
                `menu ${width}/${dark}`,
              );
              await page.press('Escape');
              assertEquals(await page.focused(), 'Account of Mara Vale');
            }
          }
          // Root text zoom is a real user setting, not reference-only layout CSS.
          await page.evaluate(
            `document.documentElement.style.fontSize = '200%'`,
          );
          for (const width of [390, 680, 1280]) {
            await page.show({ width, dark: true, phone: width <= 780 });
            assertEquals(
              await page.evaluate(layoutProblems),
              [],
              `200%/${width}`,
            );
          }
          assertEquals(page.errors, []);
          assertEquals(page.outside, []);
        } finally {
          await page.close();
        }
      },
    );

    await t.step(
      'Settings retains its page and control metrics outside the header',
      async () => {
        const page = await open({ scenario: 'everyday', hash: '#/settings' });
        try {
          for (const phone of [false, true]) {
            for (const dark of [false, true]) {
              await page.show({ phone, dark });
              const size = phone ? 15.36 : 16;
              const metrics = await page.evaluate<number[][]>(
                `['body','.signed-in','main','.row .identity','main a'].map((selector) => {
                const style = getComputedStyle(document.querySelector(selector));
                return [parseFloat(style.fontSize), parseFloat(style.lineHeight)];
              })`,
              );
              for (const [font, line] of metrics) {
                assert(
                  Math.abs(font - size) < .01,
                  `Settings font ${font} != ${size}`,
                );
                assert(
                  Math.abs(line - size * 1.45) < .01,
                  `Settings line ${line} != ${size * 1.45}`,
                );
              }
              assertEquals(
                await page.evaluate(
                  `[getComputedStyle(document.querySelector('main')).width,
                  getComputedStyle(document.querySelector('main a')).minHeight,
                  getComputedStyle(document.querySelector('main .end a')).minHeight,
                  getComputedStyle(document.querySelector('main a')).fontFamily,
                  getComputedStyle(document.querySelector('.top')).fontSize,
                  getComputedStyle(document.querySelector('.top')).lineHeight]`,
                ),
                [
                  phone ? '358.797px' : '1120px',
                  '0px',
                  '44px',
                  '"Instrument Sans", system-ui, sans-serif',
                  '16px',
                  '20.8px',
                ],
              );
            }
          }
          assertEquals(page.errors, []);
          assertEquals(page.outside, []);
        } finally {
          await page.close();
        }
      },
    );

    await t.step(
      'signed-in first paint respects OS, stored overrides and unavailable storage',
      async () => {
        for (
          const { dark, stored, blocked, expected } of [
            { dark: true, stored: null, blocked: false, expected: 'dark' },
            { dark: false, stored: null, blocked: false, expected: 'light' },
            { dark: true, stored: 'light', blocked: false, expected: 'light' },
            { dark: false, stored: 'dark', blocked: false, expected: 'dark' },
            {
              dark: true,
              stored: 'malformed',
              blocked: false,
              expected: 'dark',
            },
            { dark: true, stored: null, blocked: true, expected: 'dark' },
          ]
        ) {
          const page = await open(
            { scenario: 'everyday', hash: '#/settings' },
            {
              dark,
              beforeLoad: (blocked
                ? `Object.defineProperty(window, 'localStorage', {get() {throw new Error('Blocked')}});`
                : stored
                ? `localStorage.setItem('altay-theme', ${
                  JSON.stringify(stored)
                });`
                : '') + observeAppearance,
            },
          );
          try {
            await page.title('Settings');
            await page.waitFor('window.appearanceFrames.length > 0');
            const initial = await page.evaluate<Appearance[]>(
              'finishAppearance()',
            );
            assertEquals(appearanceProblems(initial, expected === 'dark'), []);
            const painted = () =>
              page.evaluate(`[
            document.documentElement.style.colorScheme,
            getComputedStyle(document.body).backgroundColor,
            getComputedStyle(document.querySelector('.top')).backgroundColor,
            document.querySelector('meta[name="theme-color"]').content]`);
            const colors = expected === 'dark'
              ? ['dark', 'rgb(0, 20, 52)', 'rgb(0, 22, 56)', '#001638']
              : [
                'light',
                'rgb(245, 248, 252)',
                'rgb(255, 255, 255)',
                '#ffffff',
              ];
            assertEquals(await painted(), colors);
            await page.reload();
            await page.waitFor('window.appearanceFrames.length > 0');
            const reloaded = await page.evaluate<Appearance[]>(
              'finishAppearance()',
            );
            assertEquals(appearanceProblems(reloaded, expected === 'dark'), []);
            assertEquals(await painted(), colors);
            assertEquals(page.errors, []);
            assertEquals(page.outside, []);
          } finally {
            await page.close();
          }
        }
      },
    );

    await t.step(
      'preload appearance observation catches a wrong initial frame before recovery',
      async () => {
        const page = await open({ scenario: 'everyday', hash: '#/settings' }, {
          dark: true,
          beforeLoad: `
          function wrongInitialFrame() {
            if (!document.body || !document.styleSheets.length) {
              requestAnimationFrame(wrongInitialFrame);
              return;
            }
            document.documentElement.classList.remove('dark');
            requestAnimationFrame(() => document.documentElement.classList.add('dark'));
          }
          requestAnimationFrame(wrongInitialFrame);
        ` + observeAppearance,
        });
        try {
          await page.title('Settings');
          await page.waitFor('window.appearanceFrames.length >= 2');
          const frames = await page.evaluate<Appearance[]>(
            'finishAppearance()',
          );
          assertEquals(frames[0].dark, false);
          assertEquals(frames.at(-1)?.dark, true);
          assert(appearanceProblems(frames, true).length > 0);
          assertEquals(
            await page.evaluate(
              `document.documentElement.classList.contains('dark')`,
            ),
            true,
          );
          assertEquals(page.errors, []);
          assertEquals(page.outside, []);
        } finally {
          await page.close();
        }
      },
    );
  });
});
