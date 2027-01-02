// The main tasks from start to end, as a person does them.
import { assert, assertEquals } from '@std/assert';
import { PASSWORD, SETUP_CODE } from '../../../web/dev/home.ts';
import { encodePairingCode } from '../../../src/net/pairing-code.ts';
import type { Page } from './chromium.ts';
import { layoutProblems, smallFields } from './layout.ts';
import { type Start, withWorld } from './world.ts';

/** For work on one of them: a part of its name. */
const only = Deno.env.get('ALTAY_TASK') ?? '';
const SECRET = 'commodore-earthworm';

Deno.test('tasks', async (t) => {
  await withWorld(async ({ open }) => {
    async function task(
      name: string,
      start: Partial<Start>,
      work: (page: Page) => Promise<void>,
    ): Promise<void> {
      if (!name.includes(only)) return;
      await t.step(name, async () => {
        const page = await open({ scenario: 'everyday', hash: '#/', ...start });
        try {
          await work(page);
          assertEquals(page.errors, []);
          assertEquals(page.outside, []);
        } finally {
          await page.close();
        }
      });
    }

    await task('first setup', { scenario: 'setup' }, async (page) => {
      await page.title('Welcome to Altay');
      await page.fill('One-time code', 'wrong');
      await page.click('Continue');
      await page.sees('This is not the setup code from the log of Altay.');
      assertEquals(await page.focused(), 'One-time code');
      await page.fill('One-time code', SETUP_CODE);
      await page.click('Continue');
      await page.title('Your account');
      await page.fill('Full name', 'Ada Vale');
      await page.fill('Username', 'ada vale');
      await page.fill('Web password', 'secret');
      await page.click('Continue');
      await page.sees('Use a name without spaces');
      assertEquals(await page.focused(), 'Username');
      await page.fill('Username', 'ada');
      await page.click('Continue');
      await page.title('Your first calendar');
      await page.back();
      await page.title('Your account');
      assertEquals(
        await page.evaluate(`document.querySelector('[name=username]').value`),
        'ada',
      );
      await page.fill('Web password', 'secret');
      await page.click('Continue');
      await page.fill('Name', 'Family');
      await page.click('Finish setup');
      await page.title('Overview');
      await page.sees('Ready to connect');
      await page.sees('Ada Vale / Admin');
    });

    await task('the whole setup code is seen on a phone, and Enter sends it', {
      scenario: 'setup',
    }, async (page) => {
      const field = `document.querySelector('[name=code]')`;
      const height = () =>
        page.evaluate<number>(`${field}.getBoundingClientRect().height`);
      for (const width of [320, 390, 1280]) {
        await page.show({ phone: width < 1280, width });
        await page.fill('One-time code', '');
        const empty = await height();
        // As it comes from the clipboard.
        await page.type(`${SETUP_CODE}\n`);
        assertEquals(
          await page.evaluate(
            `[${field}.scrollWidth <= ${field}.clientWidth, ${field}.scrollHeight <= ${field}.clientHeight]`,
          ),
          [true, true],
          `cut at ${width}`,
        );
        // One line where there is room for it.
        assertEquals(await height() > empty, width < 1280, String(width));
        assertEquals(await page.evaluate(smallFields), []);
      }
      await page.fill('One-time code', SETUP_CODE);
      await page.press('Enter');
      await page.title('Your account');
    });

    await task('nothing stays marked after a tap', {}, async (page) => {
      // Touch screens keep `:hover` until something else is tapped.
      assertEquals(
        await page.evaluate(`(() => {
          const found = [];
          const look = (rules, isFine) => {
            for (const rule of rules) {
              const fine = isFine || rule.conditionText === '(hover: hover)';
              if (rule.selectorText?.includes(':hover') && !fine) found.push(rule.selectorText);
              look(rule.cssRules ?? [], fine);
            }
          };
          for (const sheet of document.styleSheets) look(sheet.cssRules, false);
          return found;
        })()`),
        [],
      );
    });

    await task('setup starts again after a reload', {
      scenario: 'setup',
    }, async (page) => {
      await page.fill('One-time code', SETUP_CODE);
      await page.click('Continue');
      await page.title('Your account');
      await page.reload();
      await page.title('Welcome to Altay');
      assertEquals(await page.evaluate('location.hash'), '#/');
    });

    await task('sign in, sign out, and the pause', {
      scenario: 'signed-out',
      hash: '#/people',
    }, async (page) => {
      await page.click('Sign in');
      await page.sees('Fill this in.');
      assertEquals(await page.focused(), 'Username');
      await page.fill('Username', 'mara');
      await page.fill('Web password', PASSWORD);
      await page.press('Enter');
      await page.title('People');
      await page.click('Account of Mara Vale');
      await page.click('Sign out');
      await page.title('Sign in at home');
      await page.fill('Username', 'mara');
      await page.fill('Web password', 'wrong');
      for (let tries = 1; tries < 11; tries++) {
        await page.click('Sign in');
        await page.waitFor(
          `document.querySelector('[role=alert]').textContent.includes('wrong') && !document.querySelector('[aria-disabled]')`,
        );
      }
      await page.click('Sign in');
      await page.sees('Sign-in is paused');
      await page.sees('Try again at 10:57 AM.');
    });

    await task('add a person, then their device', {}, async (page) => {
      await page.click('People');
      await page.click('Add a person');
      await page.title('Add a person');
      await page.fill('Full name', 'Ada Vale');
      await page.fill('Username', 'jun');
      await page.click('Add a person');
      await page.sees('Someone has this username already.');
      assertEquals(await page.focused(), 'Username');
      await page.fill('Username', 'ada');
      await page.click('Add a person');
      await page.title('Ada Vale');
      await page.sees("Ada's calendar");
      await page.click('Add a device');
      await page.title('Add a device');
      assertEquals(
        await page.evaluate(
          `document.querySelector('[name=person]').selectedOptions[0].text`,
        ),
        'Ada Vale',
      );
      await page.click('Set up DAVx5');
      await page.title('Connect DAVx5');
      await page.sees("Ada's Android phone");
      await page.sees(SECRET);
      await page.sees('https://sync.vale.example/');
    });

    await task('the device password is gone after Done, Back and reload', {
      hash: '#/devices/add/jun',
    }, async (page) => {
      await page.fill('Device name (optional)', 'Blue phone');
      await page.click('Set up iPhone');
      await page.title('Connect iPhone');
      await page.click('Set it up by hand instead');
      await page.sees(SECRET);
      await page.click('People');
      await page.sees('Close this setup?');
      await page.click('Stay here');
      await page.sees(SECRET);
      await page.click('Done');
      await page.title('Devices');
      await page.sees('Blue phone');
      await page.back();
      await page.title('Blue phone');
      assertEquals(await page.has(SECRET), false);
      await page.evaluate(`location.hash = '#/devices/add/jun'`);
      await page.click('Set up Mac');
      await page.click('Set it up by hand instead');
      await page.sees(SECRET);
      await page.reload();
      await page.title("Jun's Mac");
      assertEquals(await page.has(SECRET), false);
      const kept = await page.evaluate<string>(
        `JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state, location.href])`,
      );
      assert(!kept.includes('commodore'), kept);
    });

    await task('the profile works again until Done', {
      hash: '#/devices/add/jun',
    }, async (page) => {
      await page.click('Set up Mac');
      await page.title('Connect Mac');
      const [first, second] = await page.evaluate<number[]>(`(async () => {
        const { href } = document.querySelector('a.primary');
        return [(await fetch(href)).status, (await fetch(href)).status];
      })()`);
      assertEquals([first, second], [200, 200]);
      const profile = await page.evaluate<string>(
        `document.querySelector('a.primary').href`,
      );
      await page.click('Done');
      await page.title('Devices');
      await page.waitFor(
        `(async () => (await fetch(${
          JSON.stringify(profile)
        })).status === 404)()`,
      );
    });

    await task('rename and remove a device while the link is down', {
      scenario: 'down',
      hash: '#/devices/jun-phone',
    }, async (page) => {
      await page.fill('Name', "Jun's old phone");
      await page.click('Save name');
      await page.title("Jun's old phone");
      await page.sees('Saved.');
      await page.click('Remove device');
      await page.title("Remove Jun's old phone?");
      await page.click('Remove device');
      await page.title('Devices');
      await page.sees("Jun's old phone / Removal pending");
    });

    await task('share a calendar, then stop', {
      hash: '#/calendars/weekends',
    }, async (page) => {
      await page.choose('Family member', 'Nina Alexandrov-Winterbourne');
      await page.click('View and change events');
      await page.click('Share');
      await page.sees('Nina can change it on all their devices');
      await page.sees('Everyone in the family has access already.');
      await page.click('Stop sharing with Jun Vale');
      await page.sees('Jun will lose access to this calendar');
      await page.press('Escape');
      await page.waitFor(`!document.querySelector('dialog')`);
      assertEquals(await page.focused(), 'Stop sharing with Jun Vale');
      await page.click('Stop sharing with Jun Vale');
      await page.click('Stop sharing');
      await page.waitFor(`!document.querySelector('dialog')`);
      assertEquals(
        await page.evaluate(
          `!!document.querySelector('[aria-label="Stop sharing with Jun Vale"]')`,
        ),
        false,
      );
      await page.waitFor(
        `document.activeElement.tagName === 'H1'`,
        'the focus on the heading',
      );
    });

    await task('a calendar for several kinds names all of them', {
      scenario: 'mixed',
      hash: '#/calendars',
    }, async (page) => {
      await page.sees('Events and tasks / Mara Vale');
      await page.sees('Events, tasks and notes / Jun Vale');
      await page.click('Manage Garden');
      await page.title('Garden');
      await page.sees('Events and tasks');
      await page.sees('View and change events and tasks');
      await page.evaluate(`location.hash = '#/conflicts'`);
      await page.click('Compare Order seeds');
      await page.sees('Your choice replaces the whole task for everyone');
      await page.evaluate(`location.hash = '#/history/note'`);
      await page.title('Note history');
      await page.sees('Note without a title');
    });

    await task('make, rename and remove a calendar', {
      hash: '#/calendars/new',
    }, async (page) => {
      await page.click('Create calendar');
      await page.sees('Fill this in.');
      await page.fill('Name', 'Lessons');
      await page.click('Tasks');
      await page.click('Create calendar');
      await page.title('Lessons');
      await page.sees('Tasks');
      await page.fill('Name', 'Winter lessons');
      await page.choose('Color', 'Pine');
      await page.click('Save changes');
      await page.title('Winter lessons');
      await page.click('Remove calendar');
      await page.click('Remove calendar');
      await page.sees('Confirm this first.');
      await page.click('I understand this affects everyone who uses it.');
      await page.click('Remove calendar');
      await page.title('Calendars and address books');
      assertEquals(await page.has('Winter lessons'), false);
    });

    await task('what is typed during a save is not lost', {
      hash: '#/calendars/weekends',
    }, async (page) => {
      await page.hold();
      await page.fill('Name', 'First');
      await page.click('Save changes');
      await page.sees('Saving...');
      await page.fill('Name', 'Second');
      await page.release();
      await page.sees('Saved for everyone who uses it.');
      assertEquals(
        await page.evaluate(`document.querySelector('[name=name]').value`),
        'Second',
      );
      await page.click('Devices');
      await page.sees('Discard your changes?');
      await page.click('Stay here');
      await page.click('Save changes');
      await page.title('Second');
      await page.click('Devices');
      await page.title('Devices');
    });

    await task('a setup that fails says why where it is corrected', {
      scenario: 'setup',
    }, async (page) => {
      await page.fill('One-time code', SETUP_CODE);
      await page.click('Continue');
      await page.fill('Full name', '   ');
      await page.fill('Username', 'ada');
      await page.fill('Web password', 'secret');
      await page.click('Continue');
      await page.sees('Fill this in.');
      await page.fill('Full name', 'Ada');
      await page.click('Continue');
      await page.title('Your first calendar');
      await page.fill('Name', 'Family');
      await page.answerNext(409, {
        error: 'username_taken',
        message: 'This username cannot be used.',
        field: 'username',
      });
      await page.click('Finish setup');
      await page.title('Your account');
      await page.sees('This username cannot be used.');
      assertEquals(
        await page.evaluate(
          `document.querySelector('[name=username]').ariaInvalid`,
        ),
        'true',
      );
    });

    await task('a failed sign-out says so', {}, async (page) => {
      await page.answerNext(500, { error: 'internal', message: 'Not now.' });
      await page.click('Account of Mara Vale');
      await page.click('Sign out');
      await page.sees('Not now.');
      await page.title('Overview');
      await page.click('Account of Mara Vale');
      await page.click('Sign out');
      await page.title('Sign in at home');
    });

    await task(
      'an unknown family list is not an empty one',
      {},
      async (page) => {
        await page.failPeople();
        await page.evaluate(`location.hash = '#/calendars/weekends'`);
        await page.title('Family weekends');
        await page.sees('No people now.');
        assertEquals(
          await page.has('Everyone in the family has access already.'),
          false,
        );
        await page.evaluate(`location.hash = '#/people/theo/remove'`);
        await page.sees('This page could not be loaded');
        assertEquals(await page.has('Remove Theo'), false);
      },
    );

    await task('leaving while a device is added is asked about', {
      hash: '#/devices/add/jun',
    }, async (page) => {
      await page.hold();
      await page.click('Set up DAVx5');
      await page.click('People');
      await page.sees('Close this setup?');
      await page.click('Close setup');
      await page.release();
      await page.title('People');
      await page.click('Calendars');
      await page.title('Calendars and address books');
    });

    await task('a confirmed removal goes away by itself', {
      scenario: 'down',
      hash: '#/devices',
    }, async (page) => {
      await page.sees("Theo's old iPad / Removal pending");
      await page.evaluate(`(() => {
        const real = fetch;
        window.fetch = async (...asked) => {
          const answer = await (await real(...asked)).json();
          return Response.json({ ...answer, removals: [] });
        };
        document.dispatchEvent(new Event('visibilitychange'));
      })()`);
      await page.waitFor(`!document.querySelector('.notice.warn')`);
    });

    await task('the certificate is shown without a public server', {
      scenario: 'local-no-certificate',
      hash: '#/devices/add',
    }, async (page) => {
      await page.click('See certificate');
      await page.title('Public server');
      await page.sees('The certificate files have expired');
      await page.sees('One address, at home and away');
    });

    await task('expired files are named also with a public server', {
      scenario: 'expired-files',
    }, async (page) => {
      await page.sees('The certificate files have expired');
      await page.click('Public server');
      await page.sees('Replace the certificate files on the home machine.');
      assertEquals(await page.has('port 80'), false);
    });

    await task('A calendar that has lost its name gets one', {
      scenario: 'nameless',
    }, async (page) => {
      await page.sees('One calendar has lost its name');
      await page.click('Give it a name');
      await page.sees('Save changes');
    });

    await task('Home is full until there is room', {
      scenario: 'home-full',
    }, async (page) => {
      await page.sees('Home has no room left');
      await page.sees('Deletions still work.');
      await page.evaluate(`(() => {
        const real = fetch;
        window.fetch = async (...asked) => {
          const answer = await (await real(...asked)).json();
          return Response.json({ ...answer, attention: [], attentionTotal: 0 });
        };
        document.dispatchEvent(new Event('visibilitychange'));
      })()`);
      await page.sees('Nothing needs attention');
    });

    await task('an edit that was not applied is deleted', {
      scenario: 'attention',
      hash: '#/refused/concert',
    }, async (page) => {
      await page.click('Delete edit at 4:30 PM');
      await page.sees('This edit is then gone for good.');
      await page.sees('The event stays as it is.');
      await page.click('Cancel');
      await page.click('Delete edit at 4:30 PM');
      await page.click('Delete');
      await page.title('Conflicts and history');
      await page.sees('Two versions');
      assertEquals(await page.has('Edit not applied'), false);
      await page.back();
      await page.sees('There is no such edit any more');
    });

    await task('unsaved changes are asked about', {
      hash: '#/calendars/weekends',
    }, async (page) => {
      await page.fill('Name', 'Changed');
      await page.click('Devices');
      await page.sees('Discard your changes?');
      assertEquals(
        await page.evaluate('location.hash'),
        '#/calendars/weekends',
      );
      await page.click('Stay here');
      assertEquals(
        await page.evaluate(`document.querySelector('[name=name]').value`),
        'Changed',
      );
      await page.click('Devices');
      await page.click('Discard');
      await page.title('Devices');
      await page.back();
      await page.title('Family weekends');
    });

    await task('Back and signing out are asked about too', {
      hash: '#/calendars',
    }, async (page) => {
      await page.click('Manage Family weekends');
      await page.title('Family weekends');
      await page.fill('Name', 'Changed');
      const kept = `document.querySelector('[name=name]').value === 'Changed'`;
      for (let times = 0; times < 2; times++) {
        await page.back();
        await page.sees('Discard your changes?');
        await page.click('Stay here');
        await page.waitFor(`location.hash === '#/calendars/weekends'`);
        assertEquals(await page.evaluate(kept), true);
      }
      await page.evaluate(
        `location.hash = '#/devices'; location.hash = '#/people'`,
      );
      await page.sees('Discard your changes?');
      await page.click('Stay here');
      assertEquals(await page.evaluate(kept), true);
      await page.click('Account of Mara Vale');
      await page.click('Sign out');
      await page.sees('Discard your changes?');
      await page.click('Stay here');
      assertEquals(await page.evaluate(kept), true);
      await page.answerNext(500, { error: 'internal', message: 'Not now.' });
      await page.click('Account of Mara Vale');
      await page.click('Sign out');
      await page.click('Discard');
      await page.sees('Not now.');
      assertEquals(await page.evaluate(kept), true);
      // The first of the two moves was a step of its own, so Back leads there.
      await page.back();
      await page.sees('Discard your changes?');
      await page.click('Discard');
      await page.title('Devices');
    });

    await task('who has left is not taken along', {
      scenario: 'local',
      hash: '#/server/pair',
    }, async (page) => {
      await page.fill('Pairing code', 'x'.repeat(200));
      await page.fill('Address of the public server', '203.0.113.7');
      await page.hold();
      await page.click('Pair server');
      await page.click('People');
      await page.click('Discard');
      await page.title('People');
      await page.release();
      await page.waitFor(
        `document.querySelector('[role=status].sr').textContent.includes('paired')`,
      );
      await page.title('People');
      assertEquals(await page.evaluate('location.hash'), '#/people');
    });

    await task('choose a version in a conflict', {
      scenario: 'attention',
    }, async (page) => {
      await page.click('Compare edits');
      await page.title('One conflict');
      await page.sees('Altay shows 5:00 PM because Home recorded');
      await page.sees('The server clocks differ by 2 minutes');
      await page.click('Restore 4:00 PM');
      await page.title('Conflict settled');
      assertEquals(await page.focused(), 'Conflict settled');
      assertEquals(
        await page.evaluate('document.title'),
        'Conflict settled / Altay',
      );
      await page.sees('This conflict is settled');
      await page.sees('Everyone gets 4:00 PM on their next sync.');
      await page.click('View history');
      await page.title('Event history');
      assertEquals(
        await page.evaluate(
          `document.querySelector('.row strong').textContent`,
        ),
        '4:00 PM / Cedar Hall / 1 hour',
      );
    });

    await task('restore from the history', {
      hash: '#/history/concert',
    }, async (page) => {
      const name = await page.evaluate<string>(
        `[...document.querySelectorAll('.row button')].at(-1).ariaLabel`,
      );
      assert(name.startsWith('Restore 3:30 PM'), name);
      await page.click(name);
      await page.sees('Restore 3:30 PM?');
      await page.click('Restore');
      await page.sees('Saved. Everyone gets 3:30 PM');
      assertEquals(
        await page.evaluate(`document.querySelectorAll('.row').length`),
        4,
      );
    });

    await task('an edit that was not applied is restored', {
      scenario: 'attention',
    }, async (page) => {
      await page.sees(
        "Altay kept the 4:30 PM time of Winter concert rehearsal from Mara's iPhone.",
      );
      await page.click('View edit');
      await page.title('Edit not applied');
      await page.sees('will permanently delete it on June 24, 2027.');
      await page.click('Restore 4:30 PM');
      await page.sees('Restore 4:30 PM?');
      await page.click('Restore');
      await page.title('Edit restored');
      assertEquals(await page.focused(), 'Edit restored');
      await page.sees('The edit was restored');
      await page.sees('Everyone gets 4:30 PM on their next sync.');
      assertEquals(await page.has('There is no such edit any more'), false);
      await page.click('View event');
      await page.title('Event history');
      assertEquals(
        await page.evaluate(
          `document.querySelector('.row strong').textContent`,
        ),
        '4:30 PM / Cedar Hall / 1 hour',
      );
      await page.click('Conflicts');
      await page.title('Conflicts and history');
      assertEquals(await page.has('Edit not applied'), false);
      assertEquals(await page.has('Two versions'), false);
    });

    await task('versions at one time are told apart by what differs', {
      scenario: 'alike',
      hash: '#/refused/titles',
    }, async (page) => {
      await page.sees('"Winter concert rehearsal" stays.');
      await page.click('Delete edit "Winter concert"');
      await page.sees('Delete the edit "Winter concert"?');
      await page.click('Cancel');
      await page.click('Restore "Winter concert"');
      await page.sees('Restore "Winter concert"?');
      await page.click('Restore');
      await page.sees('Everyone gets "Winter concert" on their next sync.');
      await page.evaluate(`location.hash = '#/conflicts/places'`);
      await page.title('One conflict');
      await page.sees('Altay shows "Cedar Hall" because Home recorded');
      await page.sees('delete "Town hall" on June 24, 2027');
      await page.click('Keep "Cedar Hall"');
      await page.sees('Everyone gets "Cedar Hall" on their next sync.');
      await page.evaluate(`location.hash = '#/refused/notes'`);
      await page.title('Edit not applied');
      await page.sees('the version shown now stays.');
      await page.click('Restore this version');
      await page.sees('Restore this version?');
    });

    await task('an edit brings a deleted event back', {
      scenario: 'edit-to-deleted',
      hash: '#/refused/concert',
    }, async (page) => {
      await page.sees('The event stays deleted.');
      await page.click('View history');
      await page.title('Event history');
      await page.sees('This event was deleted today at 10:41 AM.');
      assertEquals(await page.has('Shown now'), false);
      await page.back();
      await page.title('Edit not applied');
      await page.click('Restore 4:30 PM');
      await page.click('Restore');
      await page.click('View event');
      await page.sees('Shown now');
    });

    await task('a shorter time for conflicts is confirmed', {
      scenario: 'attention',
      hash: '#/conflicts',
    }, async (page) => {
      await page.sees('Auto-delete: June 24, 2027');
      await page.click('180 days');
      await page.title('Delete conflicts');
      for (const wrong of ['0', '1.5', '']) {
        await page.fill('Delete conflicts after (days)', wrong);
        await page.click('Save changes');
        await page.sees(
          wrong ? 'Use a whole number of days' : 'Fill this in.',
        );
      }
      await page.fill('Delete conflicts after (days)', '30');
      await page.click('Save changes');
      await page.sees('Delete conflicts after 30 days?');
      await page.click('Cancel');
      await page.click('Save changes');
      await page.click('Save changes');
      await page.sees('Saved. Conflicts are deleted after 30 days.');
      await page.click('View conflicts');
      await page.sees('Auto-delete: January 25, 2027');
    });

    await task('a conflict without a day says what it waits for', {
      scenario: 'undeletable',
      hash: '#/conflicts',
    }, async (page) => {
      await page.sees('Deleted once the public server has it');
      // The earliest day counts for the list. Each version has its own on its page.
      await page.sees('Auto-delete: June 24, 2027');
      await page.evaluate("location.hash = '#/conflicts/concert'");
      await page.sees('delete 4:00 PM once the public server has it.');
      await page.evaluate("location.hash = '#/history/filed-twice'");
      await page.sees('Deleted once the other version is gone');
      await page.evaluate("location.hash = '#/conflicts/filed-twice'");
      await page.sees(
        '4:00 PM on June 24, 2027 and 3:00 PM once the other version is gone.',
      );
    });

    await task('an unreadable edit is finished', {
      scenario: 'attention',
      hash: '#/unreadable/edit-1',
    }, async (page) => {
      await page.click('Mark as checked');
      await page.title('Conflicts and history');
      assertEquals(await page.has('Set aside'), false);
    });

    await task('more history is read on demand', {
      scenario: 'many',
      hash: '#/conflicts',
    }, async (page) => {
      const count =
        `[...document.querySelectorAll('a')].filter((a) => a.textContent === 'History').length`;
      assertEquals(await page.evaluate(count), 25);
      await page.click('Show more');
      await page.waitFor(`${count} === 45`);
      assertEquals(await page.has('Show more'), false);
    });

    await task('pair, then remove the public server', {
      scenario: 'local',
      hash: '#/server',
    }, async (page) => {
      await page.click('Pair a public server');
      await page.fill('Pairing code', 'short');
      await page.click('Pair server');
      await page.sees('Fill this in.');
      await page.fill('Address of the public server', '203.0.113.7');
      await page.click('Pair server');
      await page.sees('This is not a whole pairing code.');
      await page.fill('Pairing code', 'taken');
      await page.click('Pair server');
      await page.sees('It belongs to another Home');
      await page.fill('Pairing code', 'unreachable');
      await page.click('Pair server');
      await page.sees('The public server does not answer');
      await page.sees('Home tried 203.0.113.7.');
      await page.fill('Pairing code', 'another-server');
      await page.click('Pair server');
      await page.sees('Another server answers at this address');
      assertEquals(
        await page.evaluate(`document.querySelector('[name=code]').value`),
        'another-server',
      );
      // A real one, with line breaks as from a terminal.
      const code = encodePairingCode({
        name: 'sync.vale.example',
        port: 8443,
        pin: `${'A'.repeat(43)}=`,
        secret: 'a'.repeat(32),
      });
      await page.fill('Pairing code', code);
      await page.sees('This code is from sync.vale.example.');
      await page.fill('Address of the public server', 'sync.vale.example');
      await page.click('Pair server');
      await page.sees('This is the public name.');
      await page.fill('Address of the public server', '2001:DB8::7');
      await page.click('Pair server');
      await page.title('Public server');
      await page.sees('Waiting for the certificate');
      await page.sees('No check since Home started');
      await page.sees('2001:db8::7, port 8443');
      await page.click('Remove server');
      await page.click(
        'I understand that changes still waiting to reach Home will be lost.',
      );
      await page.click('Remove public server');
      await page.title('Overview');
      await page.sees('Home only');
    });

    for (const hash of ['#/', '#/server']) {
      const name =
        `a check that fails says so, and fits beside the button at ${hash}`;
      await task(name, { hash }, async (page) => {
        const said =
          `document.querySelector('.checks .outcome.problem')?.textContent ?? ''`;
        await page.evaluate(
          `window.fetch = () => Promise.reject(new TypeError('offline'))`,
        );
        await page.click('Check now');
        await page.waitFor(`${said} !== ''`);
        assertEquals(await page.has('Checking...'), false);
        for (const phone of [false, true]) {
          await page.show({ phone });
          assertEquals(await page.evaluate(layoutProblems), []);
        }
      });
    }

    await task('tell Home the new address of the public server', {
      scenario: 'down',
      hash: '#/server',
    }, async (page) => {
      await page.sees('The public server does not answer');
      await page.sees('Home tries 203.0.113.7, port 8443.');
      await page.click('Change address');
      await page.title('Address of the public server');
      assertEquals(
        await page.evaluate(`document.querySelector('[name=address]').value`),
        '203.0.113.7',
      );
      await page.fill('Address', 'https://203.0.113.9/');
      await page.click('Save address');
      await page.sees('without https:// and without a port');
      await page.fill('Address', '203.0.113.9');
      await page.click('Save address');
      await page.title('Public server');
      await page.sees('203.0.113.9, port 8443');
      assertEquals(await page.has('The public server does not answer'), false);
    });

    await task('tell Home where the public server is, for the first time', {
      scenario: 'no-address',
    }, async (page) => {
      await page.sees('Home needs the address of the public server');
      await page.click('Public server');
      await page.click('Enter address');
      await page.title('Address of the public server');
      await page.fill('Address', 'vps.example.com');
      await page.click('Save address');
      await page.title('Public server');
      await page.sees('vps.example.com, port 8443');
    });

    await task('read why there is no certificate', {
      scenario: 'certificate-unreachable',
      hash: '#/server',
    }, async (page) => {
      await page.sees('could not reach the certificate service');
      assertEquals(await page.has('transport'), false);
    });

    await task('read why the certificate could not be renewed', {
      scenario: 'port-closed',
      hash: '#/server',
    }, async (page) => {
      await page.sees('The current one still works until Jan 4, 2027.');
      await page.sees('could not connect to port 80 of the public name.');
      assertEquals(await page.has('The certificate service said'), false);
    });

    await task('see that a removed server still knows keys', {
      scenario: 'keys-left',
    }, async (page) => {
      await page.sees('The public server is not fully removed yet');
      await page.sees('2 calendars or address books are not done.');
    });

    await task('what a restore says of deletions, also with an old backup', {
      scenario: 'restored',
      hash: '#/recovery',
    }, async (page) => {
      await page.sees('Deleted items may reappear.');
      await page.sees('Most of what was deleted since the backup stays');
      await page.sees('deletions of the last 180 days');
    });

    await task('remove a public server that somebody broke into', {
      hash: '#/server/remove',
    }, async (page) => {
      const left = 'remove each device and add it again';
      assertEquals(await page.has(left), false);
      await page.click('Somebody may have had access to it.');
      await page.sees(left);
      await page.click('Somebody may have had access to it.');
      assertEquals(await page.has(left), false);
      await page.click('Somebody may have had access to it.');
      await page.click(
        'I understand that changes still waiting to reach Home will be lost.',
      );
      await page.click('Remove public server');
      await page.title('Devices');
      await page.sees(`Now ${left}.`);
    });

    await task('remove a person and hand a calendar over', {
      scenario: 'shared-by-member',
      hash: '#/people/theo/remove',
    }, async (page) => {
      await page.sees("Theo's contacts will be removed for good.");
      await page.choose(
        "Theo's calendar / also used by Jun",
        'Give to Jun Vale',
      );
      await page.click('I have checked the calendars and contacts of Theo.');
      await page.click('Remove Theo');
      await page.title('People');
      assertEquals(await page.has('theo'), false);
      await page.click('Calendars');
      await page.sees("Theo's calendar");
      assertEquals(await page.has("Theo's contacts"), false);
    });

    await task('a new web password for a member, who then changes it', {
      hash: '#/people/nina',
    }, async (page) => {
      await page.sees('Nina has none and cannot sign in here.');
      await page.fill('New web password', 'first');
      await page.click('Set web password');
      await page.sees('Now tell Nina the new password.');
      assertEquals(
        await page.evaluate(`document.querySelector('[name=password]').value`),
        '',
      );
      await page.click('Account of Mara Vale');
      await page.click('Sign out');
      await page.fill('Username', 'nina');
      await page.fill('Web password', 'first');
      await page.click('Sign in');
      await page.title('My devices');
      assertEquals(
        await page.evaluate(
          `[...document.querySelectorAll('nav a')].map((a) => [a.textContent, a.getAttribute('aria-current')])`,
        ),
        [['Devices', 'page'], ['Calendars', null]],
      );
      await page.click('Account of Nina Alexandrov-Winterbourne');
      await page.click('Change password');
      await page.title('Web password');
      await page.fill('Current web password', 'first');
      await page.fill('New web password', 'second');
      await page.fill('Repeat web password', 'other');
      await page.click('Change password');
      await page.sees('The two new passwords are not the same.');
      await page.fill('Repeat web password', 'second');
      await page.fill('Current web password', 'wrong');
      await page.click('Change password');
      await page.sees('The current password is wrong.');
      await page.fill('Current web password', 'first');
      await page.click('Change password');
      await page.sees('Your web password was changed.');
    });

    await task('a restore that Home does not know is asked about first', {
      scenario: 'asked',
    }, async (page) => {
      for (const phone of [false, true]) {
        await page.show({ phone });
        await page.sees('Did you restore Home?');
        await page.sees('Syncing waits for your answer');
        await page.sees('again when you have answered.');
        for (const wrong of ['reach', 'Next try', 'tries again']) {
          assertEquals(await page.has(wrong), false, wrong);
        }
        assertEquals(
          await page.evaluate(
            `document.querySelector('.strip').getAttribute('aria-label').includes('Out of reach')`,
          ),
          false,
        );
        const order = await page.evaluate<string[]>(
          `[...document.querySelectorAll('h1, .notice, .status')].slice(0, 3).map((el) => el.className || el.tagName)`,
        );
        assertEquals(order, ['H1', 'notice warn', 'panel status']);
        // Without scrolling, with both answers.
        assert(
          await page.evaluate(
            `scrollY === 0 && document.querySelector('.notice').getBoundingClientRect().bottom <= innerHeight`,
          ),
        );
        assertEquals(await page.has('Nothing needs attention'), false);
      }
    });

    await task(
      'while Home waits for an answer the page of the server leads to the question',
      {
        scenario: 'asked',
        hash: '#/server',
      },
      async (page) => {
        await page.sees('Syncing waits for your answer');
        assertEquals(await page.has('cannot be reached'), false);
        await page.evaluate(
          `document.querySelector('.notice.warn a').click()`,
        );
        await page.title('Overview');
        await page.sees('Did you restore Home?');
      },
    );

    await task('a restore that Home does not know: yes', {
      scenario: 'asked',
    }, async (page) => {
      await page.sees('Did you restore Home?');
      await page.click('Yes, I did');
      await page.title('Check devices and access');
      await page.sees('Home was put back to an earlier state');
    });

    await task('a restore that Home does not know: no', {
      scenario: 'asked',
    }, async (page) => {
      await page.click('No');
      await page.title('Remove the public server?');
      // Already chosen, so it says what that means.
      await page.sees(
        'Phones at home may not connect until you pair a new public server.',
      );
    });

    await task('review after a restore', {
      scenario: 'restored',
    }, async (page) => {
      await page.click('Start review');
      await page.sees('Home was restored from May 18, 2026');
      await page.click('Allow changes in Family weekends for Jun Vale');
      await page.sees('Give Jun Vale access again?');
      await page.click('Allow changes');
      await page.sees('Now: can change');
      await page.click("Remove Theo's old iPad");
      await page.click('Remove device');
      await page.title('Devices');
      await page.back();
      await page.back();
      await page.title('Check devices and access');
      await page.click('Finish review');
      await page.sees('Confirm this first.');
      await page.click('I checked all devices and their access.');
      await page.click('Finish review');
      await page.title('Overview');
      await page.sees("Theo's old iPad / Removal pending");
    });

    await task('go on without a lost calendar', {
      scenario: 'unrecoverable',
      hash: '#/recovery',
    }, async (page) => {
      await page.click('I accept the loss of this calendar.');
      await page.click('Continue without calendar');
      await page.title('Check devices and access');
    });

    await task('sign another browser out', {
      hash: '#/settings/browsers',
    }, async (page) => {
      await page.click('Sign out of Firefox on Linux');
      await page.sees('Firefox on Linux was signed out.');
      await page.click('Sign out of Safari on Mac');
      await page.title('Sign in at home');
    });

    await task('a member never asks for more than their own', {
      as: 'jun',
      hash: '#/people/theo',
    }, async (page) => {
      await page.title('My devices');
      assertEquals(
        await page.evaluate(
          `[...document.querySelectorAll('nav a')].map((a) => [a.textContent, a.getAttribute('aria-current')])`,
        ),
        [['Devices', 'page'], ['Calendars', null]],
      );
      const asked = await page.evaluate<string[]>(
        `performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname).filter((path) => path.startsWith('/api/'))`,
      );
      assert(
        asked.every((path) => /^\/api\/v1\/(session|my\/)/.test(path)),
        asked.join(),
      );
      await page.click('Calendars');
      await page.title('My calendars');
      assertEquals(await page.has('Mara'), false);
      assertEquals(await page.has('Theo'), false);
    });

    await task('text of others is only text', {
      scenario: 'odd',
      hash: '#/conflicts/odd',
    }, async (page) => {
      await page.sees('<img src=x');
      assertEquals(
        await page.evaluate(`(() => {
          const images = [...document.querySelectorAll('img')];
          return images.length === 1 && images[0].matches('.brand img') &&
            images[0].alt === '' && new URL(images[0].src).origin === location.origin &&
            document.querySelectorAll('main img').length === 0;
        })()`),
        true,
      );
      assertEquals(
        await page.evaluate('document.title'),
        'One conflict / Altay',
      );
    });

    await task('the theme is remembered as it was chosen', {}, async (page) => {
      const dark = `document.documentElement.classList.contains('dark')`;
      const paint = `(() => {
        const html = document.documentElement;
        const header = document.querySelector('.top');
        return [getComputedStyle(document.body).backgroundColor,
          getComputedStyle(header).backgroundColor,
          getComputedStyle(header).color,
          getComputedStyle(document.querySelector('.signed-in')).fontFamily,
          html.style.colorScheme,
          document.querySelector('meta[name="theme-color"]').content];
      })()`;
      const lightPaint = [
        'rgb(245, 248, 252)',
        'rgb(255, 255, 255)',
        'rgb(17, 40, 73)',
        '"Instrument Sans", system-ui, sans-serif',
        'light',
        '#ffffff',
      ];
      const darkPaint = [
        'rgb(0, 20, 52)',
        'rgb(0, 22, 56)',
        'rgb(247, 251, 255)',
        '"Instrument Sans", system-ui, sans-serif',
        'dark',
        '#001638',
      ];
      assertEquals(await page.evaluate(dark), false);
      assertEquals(await page.evaluate(paint), lightPaint);
      await page.show({ dark: true });
      assertEquals(await page.evaluate(paint), darkPaint);
      await page.click('Account of Mara Vale');
      await page.choose('Appearance', 'Light');
      assertEquals(await page.evaluate(paint), lightPaint);
      await page.reload();
      assertEquals(await page.evaluate(paint), lightPaint);
      await page.click('Account of Mara Vale');
      await page.choose('Appearance', 'Dark');
      await page.show({ dark: false });
      assertEquals(await page.evaluate(paint), darkPaint);
      await page.reload();
      assertEquals(await page.evaluate(paint), darkPaint);
      await page.click('Account of Mara Vale');
      await page.choose('Appearance', 'As the system');
      assertEquals(
        await page.evaluate(`localStorage.getItem('altay-theme')`),
        'system',
      );
      assertEquals(await page.evaluate(dark), false);
      assertEquals(await page.evaluate(paint), lightPaint);
      await page.show({ dark: true });
      assertEquals(await page.evaluate(paint), darkPaint);
      await page.click('Settings');
      await page.title('Settings');
      assertEquals(await page.evaluate(paint), darkPaint);
      await page.click('Account of Mara Vale');
      await page.click('Sign out');
      await page.title('Sign in at home');
      assertEquals(
        await page.evaluate(
          `[document.documentElement.hasAttribute('data-signed-in'),
          getComputedStyle(document.body).backgroundColor,
          document.querySelector('meta[name="theme-color"]').content]`,
        ),
        [false, 'rgb(11, 23, 40)', '#0b1728'],
      );
    });
  });
});
