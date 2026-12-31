import { assertEquals, assertRejects } from '@std/assert';
import type { DeviceSetup } from '#altay/admin/types.ts';
import { createHandedOut } from '../../web/src/client/handed-out.ts';
import { createNavigation } from '../../web/src/client/navigation.ts';
import { fakeBrowser } from './fake-browser.ts';

const lost = { title: 'Close this setup?', text: 'Yes', leave: 'Close' };
const setupOf = (id: string) => ({ device: { id } }) as DeviceSetup;
const pageOf = (id: string) => `#/devices/${id}`;

function start(hash = '#/devices/old') {
  const browser = fakeBrowser('#/devices');
  const navigation = createNavigation(browser);
  navigation.open(hash);
  const handedOut = createHandedOut(navigation, lost);
  const answer = Promise.withResolvers<DeviceSetup>();
  return {
    browser,
    navigation,
    handedOut,
    answer,
    begin: () => handedOut.begin(() => answer.promise, pageOf),
    held: () => handedOut.store.get()?.device.id ?? null,
    hashes: () => browser.entries.map(({ hash }) => hash),
  };
}

Deno.test('the address names the new device at once, and Back does not lead to the old one', async () => {
  const { begin, answer, held, hashes, navigation } = start();
  const made = begin();
  answer.resolve(setupOf('new'));
  await made;
  assertEquals(held(), 'new');
  assertEquals(hashes(), ['#/devices', '#/devices/new']);
  assertEquals(navigation.place.get(), '#/devices/new');
  assertEquals(navigation.guarded(), true);
});

Deno.test('the password is gone with its page, after a question', async () => {
  const { begin, answer, held, navigation, browser } = start();
  answer.resolve(setupOf('new'));
  await begin();
  navigation.open('#/people');
  assertEquals(navigation.question.get(), lost);
  navigation.stay();
  assertEquals(held(), 'new');
  browser.go(-1);
  browser.tell();
  navigation.leave();
  assertEquals([held(), browser.location.hash], [null, '#/devices']);
  assertEquals(navigation.guarded(), false);
});

Deno.test('whoever leaves while Home still makes it is not brought back', async () => {
  const { begin, answer, held, navigation, hashes } = start();
  const made = begin();
  navigation.open('#/people');
  navigation.leave();
  // Also not when they are on the same page again.
  navigation.open('#/devices/old');
  answer.resolve(setupOf('new'));
  await made;
  assertEquals(held(), null);
  assertEquals(hashes().at(-1), '#/devices/old');
  assertEquals(navigation.guarded(), false);
});

Deno.test('an open question stays open when the answer comes', async () => {
  for (const choice of ['leave', 'stay'] as const) {
    const { begin, answer, held, navigation, browser } = start();
    const made = begin();
    browser.go(-1);
    browser.tell();
    assertEquals(navigation.question.get(), lost);
    answer.resolve(setupOf('new'));
    await made;
    assertEquals(navigation.question.get(), lost);
    navigation[choice]();
    assertEquals(
      [held(), browser.location.hash],
      choice === 'leave' ? [null, '#/devices'] : ['new', '#/devices/new'],
    );
  }
});

Deno.test('a setup that fails leaves nothing to lose, and nothing else is touched', async () => {
  const { begin, answer, held, navigation, hashes } = start();
  const form = navigation.protect(() => ({ ...lost, title: 'And this?' }));
  answer.reject(new Error('no'));
  await assertRejects(begin, Error, 'no');
  assertEquals([held(), hashes().at(-1)], [null, '#/devices/old']);
  navigation.open('#/people');
  assertEquals(navigation.question.get()?.title, 'And this?');
  navigation.stay();
  form();
  assertEquals(navigation.guarded(), false);
});

Deno.test('once nobody needs the password, nobody is asked, and it is still gone with the page', async () => {
  const { begin, answer, held, handedOut, navigation } = start();
  answer.resolve(setupOf('new'));
  await begin();
  handedOut.letGo();
  assertEquals([held(), navigation.guarded()], ['new', false]);
  navigation.open('#/people');
  assertEquals(navigation.question.get(), null);
  assertEquals(held(), null);
});

Deno.test('a page that the browser brings back has nothing of it', async () => {
  const { begin, answer, held, handedOut, navigation } = start();
  answer.resolve(setupOf('new'));
  await begin();
  handedOut.end();
  assertEquals([held(), navigation.guarded()], [null, false]);
  assertEquals(navigation.place.get(), '#/devices/new');
});

Deno.test('an answer that comes after signing out is thrown away', async () => {
  const { begin, answer, held, handedOut, navigation, hashes } = start();
  const made = begin();
  // Signing out leaves the address as it is.
  handedOut.end();
  answer.resolve(setupOf('new'));
  await made;
  assertEquals([held(), hashes().at(-1)], [null, '#/devices/old']);
  assertEquals(navigation.guarded(), false);
});
