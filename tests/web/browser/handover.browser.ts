// The profile on its way from the page to the phone, and every place where a person could get stuck.
import { assert, assertEquals, assertMatch } from '@std/assert';
import { DEVICE_PASSWORD } from '../../../web/dev/home.ts';
import { HOME, type Page } from './chromium.ts';
import { readCodes } from './qr-reader.ts';
import { type Start, withWorld } from './world.ts';

const PROFILE = 'application/x-apple-aspen-config';
const ADDRESS = /^http:\/\/altay\.home\/p\/([a-z]{4}-){2}[a-z]{4}$/;
const LINES = ['commodore-earthworm-', 'amusement-chamomile'] as const;

/** What a camera sees on the screen. */
async function scan(page: Page): Promise<string[]> {
  const file = await Deno.makeTempFile({ suffix: '.png' });
  try {
    await page.picture(file);
    return await readCodes(file);
  } finally {
    await Deno.remove(file);
  }
}

/** DAVx5 that was never started cannot reach Altay. */
const INSTALL =
  /^Install DAVx5 .* Start it once and allow .* the local network\.$/;
const firstStep = (page: Page) =>
  page.evaluate<string>(
    `document.querySelector('ol li').innerText.replace(/\\s+/g, ' ')`,
  );

const addressOn = (page: Page) =>
  page.evaluate<string>(`document.querySelector('.address').textContent`);

Deno.test('handover', async (t) => {
  await withWorld(async ({ open, chromium }) => {
    async function step(
      name: string,
      start: Partial<Start>,
      work: (page: Page) => Promise<void>,
    ): Promise<void> {
      await t.step(name, async () => {
        const page = await open({
          scenario: 'everyday',
          hash: '#/devices/add/jun',
          named: true,
          ...start,
        });
        try {
          await work(page);
          assertEquals(page.errors, []);
          assertEquals(page.outside, []);
        } finally {
          await page.close();
        }
      });
    }

    // Somebody who has never signed in.
    const phone = await chromium.open({ phone: true });
    await phone.goto(`http://${HOME}/dev/`);
    const get = (address: string) =>
      phone.evaluate<{ status: number; type: string }>(`(async () => {
        const answer = await fetch(${JSON.stringify(address)});
        return { status: answer.status, type: answer.headers.get('content-type') };
      })()`);
    const statusOf = async (address: string) => (await get(address)).status;

    await step(
      'a phone gets the profile without signing in',
      {},
      async (page) => {
        await page.click('Set up iPhone');
        await page.title('Connect iPhone');
        const codes = await scan(page);
        assertEquals(codes.length, 1, 'there is no QR code on the page');
        assertMatch(codes[0], ADDRESS);
        assertEquals(await addressOn(page), codes[0]);
        await page.sees('until 10:57 AM');
        // The button is for the phone itself, and this is none.
        assertEquals(await page.has('Get iPhone profile'), false);
        assertEquals(await get(codes[0]), { status: 200, type: PROFILE });
        await page.click('Done');
        await page.title('Devices');
        await page.waitFor(
          `(async () => (await fetch(${
            JSON.stringify(codes[0])
          })).status === 404)()`,
          'the end of the address after Done',
        );
      },
    );

    const INSTALLED = 'until it says Profile Installed.';
    const UNVERIFIED =
      `iOS may mention that the profile is not verified: just tap Install again ${INSTALLED}`;
    const UNSIGNED =
      `iOS mentions that the profile is not signed: just tap Install again ${INSTALLED}`;
    /** What the steps say, on a computer and on the iPhone itself. */
    async function saysAboutSignature(
      name: string,
      scenario: string,
      words: string | null,
    ): Promise<void> {
      for (const agent of [undefined, 'iphone'] as const) {
        await step(`${name}, ${agent ?? 'computer'}`, {
          scenario,
          agent,
        }, async (page) => {
          await page.click('Set up iPhone');
          await page.title('Connect iPhone');
          await page.sees(words ?? `Tap Install again ${INSTALLED}`);
          for (const other of [UNVERIFIED, UNSIGNED]) {
            assertEquals(await page.has(other), other === words);
          }
        });
      }
    }
    await saysAboutSignature('the steps say what iOS asks', 'everyday', null);
    await saysAboutSignature(
      'a profile without a signature is mentioned calmly',
      'unsigned',
      UNSIGNED,
    );
    await saysAboutSignature(
      'so is a certificate by an authority that Home does not know',
      'unverified',
      UNVERIFIED,
    );
    await saysAboutSignature(
      'and one that ends while the page is open',
      'certificate-ends',
      UNVERIFIED,
    );

    await step(
      'a camera reads the code in both themes and sizes',
      {},
      async (page) => {
        await page.click('Set up iPhone');
        await page.title('Connect iPhone');
        const address = await addressOn(page);
        for (const phone of [false, true]) {
          for (const dark of [false, true]) {
            await page.show({ phone, dark });
            assertEquals(
              await scan(page),
              [address],
              JSON.stringify({ phone, dark }),
            );
            // About 6 cm on a usual screen: enough for a camera 60 cm away.
            assert(
              await page.evaluate<number>(
                `document.querySelector('.qr').getBoundingClientRect().width`,
              ) >= 260,
            );
          }
        }
      },
    );

    await step('a new address when the time is over', {
      scenario: 'short-address',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      const old = await addressOn(page);
      await page.sees('The time is over.');
      assertEquals(await scan(page), []);
      assertEquals(await statusOf(old), 404);
      await page.click('New address');
      await page.waitFor(`document.querySelector('.qr')`);
      const [fresh] = await scan(page);
      assertMatch(fresh, ADDRESS);
      assert(fresh !== old);
      assertEquals(await statusOf(fresh), 200);
      await page.waitFor(`document.activeElement.tagName === 'H1'`);
      // Also before the time is over: the phone may have been too late.
      await page.click('New address');
      await page.waitFor(
        `document.querySelector('.address').textContent !== ${
          JSON.stringify(fresh)
        }`,
      );
      assertEquals(await statusOf(fresh), 404);
      assertEquals(await statusOf(await addressOn(page)), 200);
    });

    await step(
      'a new address that fails says why, and can be tried again',
      {},
      async (page) => {
        await page.click('Set up iPhone');
        await page.title('Connect iPhone');
        await page.answerNext(500, { error: 'internal', message: 'Not now.' });
        await page.click('New address');
        await page.sees('Not now.');
        await page.click('New address');
        await page.waitFor(
          `!document.querySelector('.outcome.problem')?.textContent`,
        );
      },
    );

    await step('on the iPhone itself there is the button, and no code', {
      agent: 'iphone',
    }, async (page) => {
      await page.show({ phone: true });
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      assertEquals(await scan(page), []);
      const [href, download] = await page.evaluate<[string, string | null]>(
        `(() => {
        const button = document.querySelector('a.primary');
        return [button.href, button.getAttribute('download')];
      })()`,
      );
      assertMatch(href, ADDRESS);
      // Safari would only save the file.
      assertEquals(download, null);
      assertEquals(await get(href), { status: 200, type: PROFILE });
      // The button is wrong for the phone of somebody else.
      await page.click('For another iPhone');
      await page.sees('Do not use the button.');
      assertEquals(await addressOn(page), href);
    });

    await step('from an address that no phone can open it says so', {
      named: false,
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.sees('The iPhone cannot get the profile from here');
      await page.sees('https://sync.vale.example/');
      assertEquals(await scan(page), []);
      await page.click('Set it up by hand instead');
      await page.sees(LINES[0]);
    });

    await step(
      'a Mac has the button, and the address for another one',
      {},
      async (page) => {
        await page.click('Set up Mac');
        await page.title('Connect Mac');
        assertEquals(await scan(page), []);
        assertEquals(
          await page.evaluate(`document.querySelector('a.primary').href`),
          await addressOn(page),
        );
        assertEquals(await statusOf(await addressOn(page)), 200);
      },
    );

    await step(
      'an address breaks between the server and the code, not inside',
      {},
      async (page) => {
        await page.show({ phone: true });
        await page.click('Set up Mac');
        await page.title('Connect Mac');
        const address = await addressOn(page);
        assertMatch(address, ADDRESS);
        const lines = await page.evaluate<number[]>(`(() => {
        const parts = [...document.querySelectorAll('.address span')];
        // As long as a real one can be.
        parts[0].textContent = 'http://altay-home.local:18082';
        const line = parseFloat(getComputedStyle(parts[0]).lineHeight);
        return parts.map((one) => Math.round(one.getBoundingClientRect().height / line));
      })()`);
        assertEquals(lines, [1, 1]);
      },
    );

    await step('a button below its text has room above it', {
      scenario: 'unconnected-local',
      hash: '#/devices/jun-new',
    }, async (page) => {
      await page.show({ phone: true });
      await page.title("Jun's new iPhone");
      const gap = await page.evaluate<number>(`(() => {
        const notice = document.querySelector('.notice');
        const text = notice.querySelector('p').getBoundingClientRect();
        return notice.querySelector('button').getBoundingClientRect().top - text.bottom;
      })()`);
      assert(gap >= 8, `${gap}`);
    });

    await step(
      'Done while a new address is made: that one ends too',
      {},
      async (page) => {
        await page.click('Set up iPhone');
        await page.title('Connect iPhone');
        // Notes what was made and ended, in the order in which it ends.
        await page.evaluate(`(() => {
        const real = window.fetch;
        window.asked = [];
        window.fetch = async (url, init) => {
          const answer = await real(url, init);
          const body = await answer.clone().json().catch(() => null);
          window.asked.push([init.method, body?.path]);
          return answer;
        };
      })()`);
        await page.hold();
        await page.click('New address');
        await page.waitFor('window.letGo');
        await page.click('Done');
        await page.title('Devices');
        await page.release();
        await page.waitFor(
          `['POST', 'DELETE'].every((method) => window.asked.some(([one]) => one === method))`,
          'the new address and the end of it',
        );
        const made = await page.evaluate<string>(
          `window.asked.find(([method]) => method === 'POST')[1]`,
        );
        assertEquals(await statusOf(`http://${HOME}${made}`), 404);
      },
    );

    await step('details that are too long for a code are still there as text', {
      scenario: 'long-name',
    }, async (page) => {
      await page.click('Set up DAVx5');
      await page.title('Connect DAVx5');
      await page.sees(LINES[0]);
      await page.click('Fill it in with a QR code');
      await page.sees('This is too long for a QR code.');
      assertEquals(await scan(page), []);
    });

    await step('while the link is down the old password is named', {
      scenario: 'unconnected-down',
      hash: '#/devices/jun-new',
    }, async (page) => {
      await page.click('Set up again');
      await page.waitFor(`document.querySelector('dialog')`);
      await page.click('Set up again');
      await page.title('Connect iPhone');
      await page.click('Done');
      await page.title('Devices');
      await page.sees("Jun's new iPhone / New password not everywhere yet");
    });

    const davx5 = `davx5://jun:${DEVICE_PASSWORD}@sync.vale.example/`;

    await step(
      'DAVx5 gets a code with everything, for a scanner that can open it',
      {},
      async (page) => {
        await page.click('Set up DAVx5');
        await page.title('Connect DAVx5');
        assertEquals(await scan(page), []);
        assertMatch(await firstStep(page), INSTALL);
        await page.sees(LINES[1]);
        await page.click('Fill it in with a QR code');
        assertEquals(await scan(page), [davx5]);
      },
    );

    await step('on an Android phone DAVx5 opens at once', {
      agent: 'android',
    }, async (page) => {
      await page.click('Set up DAVx5');
      await page.title('Connect DAVx5');
      assertEquals(
        await page.evaluate(`document.querySelector('a.primary').href`),
        davx5,
      );
      assertEquals(await page.has('Fill it in with a QR code'), false);
      assertMatch(await firstStep(page), INSTALL);
      // For somebody who has gone past that step.
      assertEquals(
        await page.evaluate(
          `document.querySelector('a.primary').nextElementSibling.textContent`,
        ),
        'Nothing happens? DAVx5 is not installed yet.',
      );
      // In windows of their own, because the password is on this one.
      assertEquals(
        await page.evaluate(
          `[...document.querySelectorAll('li a.inline')].map((one) => [one.hostname, one.target])`,
        ),
        [['f-droid.org', '_blank'], ['play.google.com', '_blank']],
      );
    });

    await step('the browser asks before the page is left, but not for an app', {
      agent: 'android',
    }, async (page) => {
      await page.click('Set up DAVx5');
      await page.title('Connect DAVx5');
      await page.click('Open DAVx5');
      await page.title('Connect DAVx5');
      assertEquals(page.outside.splice(0), [davx5]);
      assertEquals(page.questions, []);
      // The same for every other app, and still not for a page.
      await page.evaluate(`document.querySelector('main').insertAdjacentHTML(
        'afterbegin',
        '<a href="mailto:jun@vale.example">Mail</a> <a href="/dev/">Page</a>',
      )`);
      await page.click('Mail');
      await page.title('Connect DAVx5');
      assertEquals(page.outside.splice(0), ['mailto:jun@vale.example']);
      assertEquals(page.questions, []);
      await page.click('Page');
      await page.waitFor(`location.pathname === '/dev/'`);
      assertEquals(page.questions, ['beforeunload']);
    });

    await step('after another app was opened, closing the page asks', {
      agent: 'android',
    }, async (page) => {
      await page.click('Set up DAVx5');
      await page.title('Connect DAVx5');
      await page.click('Open DAVx5');
      await page.reload();
      assertEquals(page.outside.splice(0), [davx5]);
      assertEquals(page.questions, ['beforeunload']);
    });

    await step('a device that never connected is set up again', {
      scenario: 'unconnected-local',
      hash: '#/devices/jun-new',
    }, async (page) => {
      await page.sees('Not connected yet');
      await page.click('Set up again');
      await page.title('Connect iPhone');
      await page.sees("Jun's new iPhone");
      assertEquals(await statusOf(await addressOn(page)), 200);
      await page.click('People');
      await page.sees('Close this setup?');
      await page.click('Stay here');
      await page.click('Done');
      await page.title('Devices');
      // Still one, under its name.
      assertEquals(
        await page.evaluate(
          `[...document.querySelectorAll('.identity')].filter((one) => one.textContent.includes("Jun's new iPhone")).length`,
        ),
        1,
      );
      await page.click("Jun's new iPhone");
      await page.sees('The profile was loaded');
    });

    await step(
      'with a public server it asks first, because the old password works there for a while',
      {
        scenario: 'unconnected',
        hash: '#/devices/jun-new',
      },
      async (page) => {
        await page.sees('Home has not seen this device yet');
        await page.click('Set up again');
        await page.sees('The old one stops working at home immediately');
        assertEquals(await page.has('already in use'), false);
        await page.press('Escape');
        await page.waitFor(`!document.querySelector('dialog')`);
        assertEquals(await page.focused(), 'Set up again');
        await page.title("Jun's new iPhone");
        await page.click('Set up again');
        await page.waitFor(`document.querySelector('dialog')`);
        await page.click('Set up again');
        await page.title('Connect iPhone');
      },
    );

    await step(
      'while Home does not sync with the public server, it says that the device may be in use there',
      {
        scenario: 'unconnected-down',
        hash: '#/devices/jun-new',
      },
      async (page) => {
        await page.sees('Home has not seen this device yet');
        await page.click('Set up again');
        await page.sees('If the device is already in use away from home');
      },
    );

    await step(
      'a name that is not saved yet is still asked about after a failed setup',
      {
        scenario: 'unconnected-local',
        hash: '#/devices/jun-new',
      },
      async (page) => {
        await page.fill('Name', 'Green phone');
        await page.answerNext(500, { error: 'internal', message: 'Not now.' });
        await page.click('Set up again');
        await page.sees('Not now.');
        await page.click('People');
        await page.sees('Discard your changes?');
        await page.click('Stay here');
        assertEquals(
          await page.evaluate(`document.querySelector('[name=name]').value`),
          'Green phone',
        );
        // And when it works, the password is asked about, although the form is gone.
        await page.click('Set up again');
        await page.title('Connect iPhone');
        await page.click('People');
        await page.sees('Close this setup?');
      },
    );

    await step(
      'a page that the browser brings back has no password and no device that is gone',
      {
        scenario: 'unconnected-local',
        hash: '#/devices/jun-new',
      },
      async (page) => {
        await page.click('Set up again');
        await page.title('Connect iPhone');
        await page.evaluate(
          `dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`,
        );
        await page.title("Jun's new iPhone");
        await page.sees('Not connected yet');
        assertEquals(await page.has(LINES[0]), false);
        // Nothing is on the page any more that could be lost.
        await page.click('People');
        await page.title('People');
      },
    );

    /** What a phone does, on which nobody has signed in. */
    const load = async (page: Page) =>
      assertEquals(await statusOf(await addressOn(page)), 200);
    /** An app on the newest device signs in at Home. */
    const signIn = (page: Page) =>
      page.evaluate(
        `fetch('/dev/sign-in/' + location.hash.split('/').pop())`,
      );
    const spoken = (page: Page) =>
      page.evaluate<string>(
        `document.querySelector('.sr[role=status]').textContent`,
      );
    const styleOfDone = (page: Page) =>
      page.evaluate<string>(
        `[...document.querySelectorAll('button')].find((one) => one.textContent.trim() === 'Done').className`,
      );

    await step('the page at the computer follows the phone', {
      scenario: 'local',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      await page.sees('Not connected yet');
      await page.sees('This page shows when the iPhone has signed in.');
      assertEquals(await styleOfDone(page), 'secondary');
      await load(page);
      await page.sees('Profile loaded');
      await page.sees('At 10:42 AM. Now install it in Settings on the iPhone.');
      assert((await spoken(page)).startsWith('Profile loaded.'));
      // It can be scanned again for some minutes, and the page knows how long.
      await page.sees('This address works until 10:47 AM.');
      assertEquals((await scan(page)).length, 1);
      await signIn(page);
      await page.sees('Connected');
      await page.sees(
        "Jun's iPhone signed in at 10:42 AM. There is nothing more to do here.",
      );
      assert((await spoken(page)).startsWith('Connected.'));
      // Only one thing is left.
      assertEquals(await scan(page), []);
      assertEquals(await styleOfDone(page), 'primary');
      assertEquals(
        await page.evaluate(
          `document.querySelectorAll('main button').length`,
        ),
        1,
      );
      await page.click('Done');
      await page.title('Devices');
    });

    await step('once it is connected, leaving asks nothing', {
      scenario: 'local',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      await load(page);
      await page.sees('Profile loaded');
      await signIn(page);
      await page.sees('There is nothing more to do here.');
      await page.click('People');
      await page.title('People');
    });

    await step('with a public server the page follows the phone too', {
      agent: 'iphone',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      await page.sees('This page shows when the iPhone has signed in.');
      assertEquals(await page.has('public server'), false);
      await signIn(page);
      await page.sees('Connected');
      await page.click('Done');
      await page.title('Devices');
      await page.sees('Last seen');
    });

    await step('while the link is down, a sign-in away is shown later', {
      scenario: 'down',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      await page.sees(
        'This page shows when the iPhone has signed in. Home does not sync with the public server now, so it hears of a sign-in there later.',
      );
    });

    await step('while Home does not answer, the page says so', {
      scenario: 'local',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      await page.evaluate(`(() => {
        window.real = window.fetch;
        window.fetch = () => Promise.reject(new TypeError('no'));
      })()`);
      await page.sees('This page may be out of date');
      // Nothing is lost by it.
      assertEquals((await scan(page)).length, 1);
      await page.evaluate('window.fetch = window.real');
      await page.waitFor(`!document.querySelector('.notice.warn')`);
    });

    await step('the code goes when the phone has had it for its time', {
      scenario: 'short-again',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      const address = await addressOn(page);
      await load(page);
      await page.sees('The time is over.');
      await page.sees('The profile was loaded.');
      assertEquals(await scan(page), []);
      assertEquals(await statusOf(address), 404);
      await page.click('New address');
      await page.waitFor(`document.querySelector('.qr')`);
      await page.sees('Not connected yet');
      assertEquals(await statusOf(await addressOn(page)), 200);
    });

    await step('who types the password still has it for the second account', {
      scenario: 'local',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      await page.click('Set it up by hand instead');
      await signIn(page);
      await page.sees('Choose Done when everything has arrived.');
      await page.sees(LINES[0]);
      assertEquals(await styleOfDone(page), 'primary');
    });

    await step('also after the profile was loaded', {
      scenario: 'local',
    }, async (page) => {
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      await load(page);
      await page.sees('Profile loaded');
      await page.click('Set it up by hand instead');
      await signIn(page);
      await page.sees('Choose Done when everything has arrived.');
      await page.sees(LINES[0]);
      // Also when it is folded up again, and nobody loses it by a wrong click.
      await page.click('Set it up by hand instead');
      await page.click('Set it up by hand instead');
      await page.sees(LINES[0]);
      await page.click('People');
      await page.sees('Close this setup?');
    });

    await step('after the profile was loaded, the page can load again', {
      scenario: 'unconnected-local',
      hash: '#/devices/mara-new',
      agent: 'iphone',
    }, async (page) => {
      await page.click('Set up again');
      await page.title('Connect iPhone');
      assertEquals(
        await statusOf(
          await page.evaluate<string>(
            `document.querySelector('a.primary').href`,
          ),
        ),
        200,
      );
      await page.reload();
      await page.title("Mara's new iPhone");
      await page.sees('The profile was loaded');
      await page.sees('If it is not installed yet, do that in Settings');
      // That would end the password that the iPhone has just got.
      await page.click('Set up again');
      await page.sees('The profile that was loaded stops working');
      await page.press('Escape');
      await signIn(page);
      await page.sees('This device has signed in.');
      assertEquals(await page.has('Set up again'), false);
    });

    await step('the setup ends when the device is set up on another page', {
      scenario: 'unconnected-local',
      hash: '#/devices/jun-new',
    }, async (page) => {
      await page.click('Set up again');
      await page.title('Connect iPhone');
      await page.evaluate(
        `fetch('/api/v1/devices/' + location.hash.split('/').pop() + '/setup', { method: 'POST' })`,
      );
      await page.title("Jun's new iPhone");
      await page.sees('Not connected yet');
      assertEquals(await scan(page), []);
      // Nothing of it can be lost any more.
      await page.click('People');
      await page.title('People');
    });

    // Safari loads all its pages again after it has installed a profile.
    for (
      const { who, start, device } of [
        {
          who: 'a member on the iPhone',
          start: { as: 'jun', hash: '#/my/devices/jun-new' },
          device: "Jun's new iPhone",
        },
        {
          who: 'the admin on the iPhone',
          start: { hash: '#/devices/mara-new' },
          device: "Mara's new iPhone",
        },
      ]
    ) {
      await step(`${who} sets it up again, and the page loads again`, {
        scenario: 'unconnected-local',
        agent: 'iphone',
        ...start,
      }, async (page) => {
        const place = () => page.evaluate<string>('location.hash');
        await page.title(device);
        await page.click('Set up again');
        await page.title('Connect iPhone');
        assert(await place() !== start.hash, 'the address names the old one');
        await page.reload();
        await page.title(device);
        await page.sees('Not connected yet');
        const fresh = await place();
        // An address from before: in another tab, or in the bookmarks.
        await page.evaluate(`location.hash = '#/nothing'`);
        await page.title('Page not found');
        await page.evaluate(`location.hash = ${JSON.stringify(start.hash)}`);
        await page.title(device);
        await page.click('Set up again');
        await page.title('Connect iPhone');
        assert(await place() !== fresh);
        // Back leads to the page before, not to the device that is gone.
        await page.back();
        await page.sees('Close this setup?');
        await page.click('Close setup');
        await page.title('Page not found');
      });
    }

    await step(
      'a device is added, and the page loads again',
      {},
      async (page) => {
        await page.click('Set up iPhone');
        await page.title('Connect iPhone');
        await page.reload();
        // Not the page for adding: nobody should add it a second time.
        await page.title("Jun's iPhone");
        await page.sees('Set up again');
      },
    );

    await step('after signing out nobody finds the password', {
      scenario: 'local',
    }, async (page) => {
      await page.click('Set up DAVx5');
      await page.title('Connect DAVx5');
      await page.sees(LINES[0]);
      await page.evaluate(`document.querySelector('.account summary').click()`);
      await page.click('Sign out');
      await page.sees('Close this setup?');
      await page.click('Close setup');
      await page.title('Sign in at home');
      await page.fill('Username', 'mara');
      await page.fill('Web password', 'example');
      await page.click('Sign in');
      await page.title("Jun's Android phone");
      assertEquals(await page.has(LINES[0]), false);
    });

    await step('signing out while Home still makes the password', {
      scenario: 'local',
    }, async (page) => {
      // Home has made it, and only the answer is late.
      await page.evaluate(`(() => {
        const real = fetch;
        window.fetch = async (...asked) => {
          window.fetch = real;
          const answer = await real(...asked);
          await new Promise((done) => window.letGo = done);
          return answer;
        };
      })()`);
      await page.click('Set up DAVx5');
      await page.waitFor('window.letGo');
      await page.evaluate(`document.querySelector('.account summary').click()`);
      await page.click('Sign out');
      await page.sees('Close this setup?');
      await page.click('Close setup');
      await page.title('Sign in at home');
      await page.release();
      await page.sees('was added.');
      await page.fill('Username', 'mara');
      await page.fill('Web password', 'example');
      await page.click('Sign in');
      await page.title('Add a device');
      assertEquals(await page.has(LINES[0]), false);
    });

    await step('somebody else has set it up again on another page', {
      scenario: 'unconnected-local',
      hash: '#/devices/jun-new',
    }, async (page) => {
      await page.sees('Not connected yet');
      await page.evaluate(
        `fetch('/api/v1/devices/jun-new/setup', { method: 'POST' })`,
      );
      await page.click('Set up again');
      await page.sees('This has changed meanwhile.');
      await page.title("Jun's new iPhone");
      await page.click('Set up again');
      await page.title('Connect iPhone');
    });

    await step('a member sets up their own iPhone on the iPhone', {
      scenario: 'unconnected-local',
      hash: '#/my/devices/jun-new',
      as: 'jun',
      agent: 'iphone',
    }, async (page) => {
      await page.click('Set up again');
      await page.title('Connect iPhone');
      const href = await page.evaluate<string>(
        `document.querySelector('a.primary').href`,
      );
      assertEquals(await statusOf(href), 200);
      await page.click('New address');
      await page.waitFor(
        `document.querySelector('a.primary').href !== ${JSON.stringify(href)}`,
      );
      await page.click('Done');
      await page.title('My devices');
      await page.sees("Jun's new iPhone");
    });

    await step('a device in use is not set up again', {
      hash: '#/devices/jun-phone',
    }, async (page) => {
      await page.title("Jun's Pixel 8");
      assertEquals(await page.has('Set up again'), false);
      assertEquals(await page.has('Remove device'), true);
    });

    await step('it connected while the page was open', {
      scenario: 'unconnected-local',
      hash: '#/devices/jun-new',
    }, async (page) => {
      await page.sees('Not connected yet');
      await page.answerNext(409, {
        error: 'in_use',
        message: 'This device has connected already.',
      });
      await page.click('Set up again');
      await page.sees('This device has connected already.');
      await page.title("Jun's new iPhone");
      // Nothing is lost here, so nobody is asked.
      await page.click('People');
      await page.title('People');
    });

    await phone.close();
  });
});
