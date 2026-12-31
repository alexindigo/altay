// The whole product: Home and a Facade as two processes, a cable between them, phones, and the pages in a real
// browser. Each step goes on where the one before has ended.
//   deno task test:whole     needs `web/dist` and Chromium
import { assert, assertEquals } from '@std/assert';
import { type Page, startChromium } from '../../web/browser/chromium.ts';
import type { Browser } from '../../admin/web.ts';
import { Cable } from '../cable.ts';
import {
  addDevice,
  afterCheckIn,
  appsAt,
  browserAt,
  calendarOf,
  facadeEnvironment,
  pair,
  pairingCodeIn,
  PASSWORD,
  setUp,
  startAuthority,
  statusFor,
  until,
} from '../household.ts';
import {
  FACADE_AT,
  FACADE_LINK_AT,
  HOME_AT,
  NAME,
  NEW_FACADE_AT,
} from '../network.ts';
import type { Login } from '../people.ts';
import { type Node, Phone } from '../phones.ts';
import { altay, altayPassword, Program } from '../processes.ts';
import { event, HomeFolder } from '../setup.ts';

type Titles = Record<string, string>;

/** An event that begins at this hour of the one day. */
function at(uid: string, title: string, hour: number): string {
  return event(uid, title)
    .replace('T090000Z', `T${hour}0000Z`)
    .replace('T100000Z', `T${hour + 1}0000Z`);
}

class World implements AsyncDisposable {
  readonly folder = new HomeFolder();
  readonly cable = new Cable(FACADE_AT);
  readonly logs: string[] = [];
  readonly facadeLog: string[] = [];
  /** Its port for Home is the one of the cable, so that the code from its log is right as it is. */
  readonly #facadeSettings = facadeEnvironment(
    `${this.folder.dir}/facade`,
    this.cable.port,
    { linkAt: FACADE_LINK_AT },
  );
  readonly #root = `${this.folder.dir}/root.pem`;
  #ca: Awaited<ReturnType<typeof startAuthority>> | null = null;
  #home: Program | null = null;
  #facade: Program | null = null;

  constructor() {
    delete this.folder.environment.ALTAY_HTTPS_CERTIFICATE;
    delete this.folder.environment.ALTAY_HTTPS_KEY;
  }

  async #serve(environment: Record<string, string>): Promise<Program> {
    this.#ca ??= await startAuthority(() => this.#facade!.ports.http);
    const { directory, roots: [root] } = this.#ca;
    await Deno.writeTextFile(this.#root, root);
    return await Program.serve(environment, directory, this.#root);
  }

  get revoked(): number {
    return this.#ca!.revoked.length;
  }

  get home(): Program {
    return this.#home!;
  }

  async startHome(): Promise<void> {
    this.#home = await this.#serve(this.folder.environment);
  }

  async stopHome(): Promise<void> {
    await this.home.stop();
    this.logs.push(...this.home.log);
  }

  async startFacade(): Promise<void> {
    this.#facade = await this.#serve(this.#facadeSettings);
    this.cable.target = {
      hostname: FACADE_LINK_AT,
      port: this.#facade.ports.link,
    };
  }

  async stopFacade(): Promise<void> {
    await this.#facade!.stop();
    this.logs.push(...this.#facade!.log);
    this.facadeLog.push(...this.#facade!.log);
  }

  /** The commands of `altay` for the operator of each. */
  atHome(...args: string[]): Promise<string> {
    return altay(args, this.folder.environment);
  }

  newPassword(username: string, password: string): Promise<string> {
    return altayPassword(username, password, this.folder.environment);
  }

  atFacade(...args: string[]): Promise<string> {
    return altay(args, this.#facadeSettings);
  }

  get code(): string {
    return pairingCodeIn(this.#facade!.log);
  }

  get near(): Node {
    return appsAt(HOME_AT, this.home.ports.https, this.#ca!.roots);
  }

  get away(): Node {
    return appsAt(FACADE_AT, this.#facade!.ports.https, this.#ca!.roots);
  }

  /** Until an app that has nothing yet gets exactly these events, on both nodes. */
  async everywhere(login: Login, path: string, wanted: Titles): Promise<void> {
    for (const [where, node] of [['home', this.near], ['away', this.away]]) {
      let seen: unknown = null;
      await until(async () => {
        const phone = new Phone(login, path);
        seen = await phone.refresh(node as Node).then(
          () => phone.titles(),
          String,
        );
        return JSON.stringify(seen) === JSON.stringify(wanted);
      }, `${JSON.stringify(wanted)} ${where}`).catch((error) => {
        throw new Error(`${error.message}, but there was ${format(seen)}`);
      });
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#home?.[Symbol.asyncDispose]();
    await this.#facade?.[Symbol.asyncDispose]();
    this.cable[Symbol.dispose]();
    await this.#ca?.close();
    await this.folder[Symbol.asyncDispose]();
  }
}

const format = (value: unknown) => JSON.stringify(value);

Deno.test('Home and a public server, from the first start to a new pairing', async (test) => {
  await using world = new World();
  const chromium = await startChromium();
  const secrets: string[] = [PASSWORD];
  let api: Browser;
  let page: Page;
  let one: Phone, two: Phone;
  let second: Awaited<ReturnType<typeof addDevice>>;

  const step = async (name: string, work: () => Promise<void>) => {
    if (!await test.step(name, work)) throw new Error(`failed: ${name}`);
  };
  const newDevice = async () => {
    const device = await addDevice(api);
    secrets.push(device.password);
    return device;
  };
  const everywhere = (wanted: Titles) =>
    world.everywhere(one.login, one.calendar, wanted);
  const open = (hash: string) =>
    page.goto(`http://127.0.0.1:${world.home.ports.http}/${hash}`);

  try {
    await step('pair', async () => {
      await world.startFacade();
      await world.startHome();
      api = await setUp(world.home);
      const { certificate } = await pair(api, world.code);
      assert('source' in certificate && certificate.source === 'server');
      const first = await newDevice();
      second = await newDevice();
      const path = await calendarOf(world.near, first);
      [one, two] = [new Phone(first, path), new Phone(second, path)];
    });

    await step('changes cross in both directions', async () => {
      await one.save(world.near, 'a.ics', at('a', 'Lunch', 12));
      await one.save(world.near, 'b.ics', at('b', 'Dentist', 12));
      await everywhere({ 'a.ics': 'Lunch', 'b.ics': 'Dentist' });
      await two.refresh(world.away);
      assertEquals(
        await one.save(world.near, 'a.ics', at('a', 'Lunch at home', 12)),
        204,
      );
      assertEquals(
        await two.save(world.away, 'b.ics', at('b', 'Dentist away', 12)),
        204,
      );
      await everywhere({ 'a.ics': 'Lunch at home', 'b.ics': 'Dentist away' });
      await one.refresh(world.near);
      await two.refresh(world.away);
      assertEquals(one.titles(), two.titles());
    });

    await step('both change one event while the link is cut', async () => {
      world.cable.cut();
      await afterCheckIn(api, async () => {
        return (await api.call('GET /server')).link.state === 'down';
      }, 'Home to notice that the link is cut');
      const [mine, theirs] = [
        await one.save(world.near, 'a.ics', at('a', 'Early lunch', 11)),
        await two.save(world.away, 'a.ics', at('a', 'Late lunch', 14)),
      ];
      assertEquals([mine, theirs], [204, 204]);
      await one.refresh(world.near);
      await two.refresh(world.away);
      assertEquals(one.titles()['a.ics'], 'Early lunch');
      assertEquals(two.titles()['a.ics'], 'Late lunch');
      world.cable.mend();
      // The later edit wins.
      await everywhere({ 'a.ics': 'Late lunch', 'b.ics': 'Dentist away' });
    });

    await step(
      'the page shows the conflict, and Restore works everywhere',
      async () => {
        page = await chromium.open();
        await open('');
        await page.title('Sign in at home');
        await page.fill('Username', 'anna');
        await page.fill('Web password', PASSWORD);
        await page.click('Sign in');
        await page.title('Overview');
        await page.click('Compare edits');
        await page.title('One conflict');
        await page.sees('Keep 2:00 PM');
        await page.click('Restore 11:00 AM');
        await page.sees('This conflict is settled');
        await everywhere({ 'a.ics': 'Early lunch', 'b.ics': 'Dentist away' });
        await one.refresh(world.near);
        await two.refresh(world.away);
        assertEquals(one.titles(), two.titles());
        assertEquals((await api.call('GET /conflicts')).conflicts, []);
      },
    );

    await step(
      'a phone that only ever talks to the public server is connected on the page',
      async () => {
        await open('#/devices/add');
        await page.title('Add a device');
        await page.fill('Device name (optional)', 'Travel phone');
        await page.click('Set up DAVx5');
        await page.title('Connect DAVx5');
        await page.sees('This page shows when DAVx5 has signed in.');
        const password = await page.evaluate<string>(
          `document.querySelector('.secret').innerText.trim()`,
        );
        secrets.push(password, 'Travel phone');
        const phone = { username: 'anna', password };
        await until(
          async () => await statusFor(world.away, phone) === 207,
          'the phone at the public server',
        );
        await page.sees('Travel phone signed in at');
        await page.click('Done');
        await page.title('Devices');
        await page.sees('Last seen');
        assertEquals(await page.has('Not yet'), false);
        await page.click('Travel phone');
        await page.title('Travel phone');
        assertEquals(await page.has('Set up again'), false);
        await page.click('Remove device');
        await page.title('Remove Travel phone?');
        await page.click('Remove device');
        await page.title('Devices');
        await until(
          async () => await statusFor(world.away, phone) === 401,
          'the end of that phone',
        );
      },
    );

    await step(
      'an edit that the public server refused is on the page of Home',
      async () => {
        await one.save(world.near, 'b.ics', at('b', 'Dentist at one', 13));
        await everywhere({ 'a.ics': 'Early lunch', 'b.ics': 'Dentist at one' });
        const lost = at('b', 'Dentist at four', 16);
        assertEquals(await two.save(world.away, 'b.ics', lost), 412);
        const edit = await afterCheckIn(api, async () => {
          const { refused } = await api.call('GET /conflicts');
          return refused[0] ?? null;
        }, 'the refused edit at Home');
        assertEquals(edit.device?.id, second.id);
        await open('#/conflicts');
        await page.sees('Edit not applied');
        await open(`#/refused/${edit.item.id}`);
        await page.title('Edit not applied');
        await page.click('Restore 4:00 PM');
        await page.sees('Restore 4:00 PM?');
        await page.click('Restore');
        await page.sees('The edit was restored');
        await everywhere({
          'a.ics': 'Early lunch',
          'b.ics': 'Dentist at four',
        });
      },
    );

    await step('Home comes back from a backup, and is reviewed', async () => {
      const file = `${world.folder.dir}/backup.sqlite`;
      await world.atHome('backup', file);
      await one.refresh(world.near);
      await one.save(world.near, 'c.ics', at('c', 'After the backup', 15));
      const late = await newDevice();
      const login = async (node: Node) =>
        (await node.send('PROPFIND', '/dav/', { person: late })).status;
      const all = {
        'a.ics': 'Early lunch',
        'b.ics': 'Dentist at four',
        'c.ics': 'After the backup',
      };
      await everywhere(all);
      await until(async () => await login(world.away) !== 401, 'the device');
      await world.stopHome();
      await world.atHome('restore', file);
      await world.startHome();

      api = browserAt(world.home);
      await api.signIn('anna', PASSWORD);
      const recovery = await until(async () => {
        const state = await api.call('GET /recovery');
        return state.state === 'review' && !state.waiting && state;
      }, 'everything from the public server');
      assertEquals([recovery.paired, recovery.lostDevices], [true, 1]);
      await everywhere(all);
      // Home does not know that device any more, so nobody lets it in.
      await until(async () => {
        const both = [await login(world.near), await login(world.away)];
        return format(both) === format([401, 401]);
      }, 'the end of the lost device');

      await open('');
      await page.title('Sign in at home');
      await page.fill('Username', 'anna');
      await page.fill('Web password', PASSWORD);
      await page.click('Sign in');
      await page.click('Start review');
      await page.title('Check devices and access');
      await page.sees('Added after the backup.');
      await page.click('I checked all devices and their access.');
      await page.click('Finish review');
      await page.title('Overview');
      assertEquals(await api.call('GET /recovery'), { state: 'none' });
    });

    await step('the admin has forgotten the web password', async () => {
      const next = 'one more web password';
      secrets.push(next);
      await world.newPassword('anna', next);
      await api.refused('GET /overview', 'signed_out');
      await open('');
      await page.title('Sign in at home');
      await page.fill('Username', 'anna');
      await page.fill('Web password', next);
      await page.click('Sign in');
      await page.title('Overview');
      await api.signIn('anna', next);
    });

    await step(
      'the public server is unpaired, and a new one paired',
      async () => {
        await open('#/server/remove');
        await page.title('Remove the public server?');
        await page.click('Somebody may have had access to it.');
        await page.click(
          'I understand that changes still waiting to reach Home will be lost.',
        );
        await page.click('Remove public server');
        await page.title('Devices');
        await page.sees('Now remove each device and add it again.');
        await until(
          () => Promise.resolve(world.revoked === 1),
          'the end of the certificate',
        );
        await world.stopFacade();
        await world.atFacade('unpair', '--yes');
        await world.startFacade();
        await open('#/server/pair');
        await page.fill('Pairing code', world.code);
        await page.sees(`This code is from ${NAME}.`);
        await page.fill('Address of the public server', FACADE_AT);
        await page.click('Pair server');
        await page.title('Public server');
        const all = {
          'a.ics': 'Early lunch',
          'b.ics': 'Dentist at four',
          'c.ics': 'After the backup',
        };
        await everywhere(all);
        for (const phone of [one, two]) {
          // It names something that only the server before had. Home says at its next visit that nobody has it.
          await afterCheckIn(api, async () => {
            phone.items.clear();
            const isRead = await phone.refresh(world.away)
              .then(() => true, () => false);
            return isRead && format(phone.titles()) === format(all);
          }, 'the same on a phone that knows the server before');
        }
        await two.save(world.away, 'd.ics', at('d', 'From the new one', 17));
        await everywhere({ ...all, 'd.ics': 'From the new one' });
      },
    );

    await step('the public server gets a new address', async () => {
      world.cable.move(NEW_FACADE_AT);
      await afterCheckIn(api, async () => {
        const { link } = await api.call('GET /server');
        return link.state === 'down' && link.unanswered;
      }, 'nobody at the old address');
      await open('#/people');
      await page.title('People');
      await open('#/server');
      await page.sees('The public server does not answer');
      await page.click('Change address');
      await page.title('Address of the public server');
      await page.fill('Address', NAME);
      await page.click('Save address');
      await page.sees('This is the public name.');
      await page.fill('Address', NEW_FACADE_AT);
      await page.click('Save address');
      await page.title('Public server');
      await page.sees(`${NEW_FACADE_AT}, port ${world.cable.port}`);
      assertEquals(await page.has('The public server does not answer'), false);
      await one.refresh(world.near);
      await one.save(world.near, 'e.ics', at('e', 'After the move', 18));
      await world.everywhere(one.login, one.calendar, {
        'a.ics': 'Early lunch',
        'b.ics': 'Dentist at four',
        'c.ics': 'After the backup',
        'd.ics': 'From the new one',
        'e.ics': 'After the move',
      });
    });

    assertEquals([page!.errors, page!.outside], [[], []]);
  } finally {
    await chromium.close();
  }

  await world.stopHome();
  await world.stopFacade();
  // The code of the first setup is meant to be there, and its words can be anything, such as `launch`.
  const text = world.logs.filter((line) => !line.includes(' setup code='))
    .join('\n');
  for (const line of [' paired', ' link-up']) {
    assert(world.facadeLog.some((one) => one.endsWith(line)), line);
  }
  for (const word of [...secrets, 'anna', 'Family', 'unch', 'entist', '.ics']) {
    assert(!text.includes(word), `the log has "${word}"`);
  }
  const events = world.logs.map((line) => line.split(' '))
    .filter(([, level]) => level === 'error')
    .map(([, , name]) => name);
  // A cut link is one, and nothing else went wrong.
  assertEquals(events.filter((name) => name !== 'link-failed'), []);
});
