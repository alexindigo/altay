import { assertEquals } from '@std/assert';
import { createNavigation } from '../../web/src/client/navigation.ts';
import {
  address,
  allowedRoute,
  parseRoute,
} from '../../web/src/client/routes.ts';

/** The history of a browser: entries, a present one, and an event after each move. */
function fakeBrowser(hash = '') {
  const entries: { hash: string; state: unknown }[] = [{ hash, state: null }];
  let at = 0;
  let changed = () => {};
  return {
    entries,
    at: () => at,
    location: {
      get hash() {
        return entries[at].hash;
      },
      set hash(next: string) {
        if (next === entries[at].hash) return;
        entries.splice(at + 1, Infinity, { hash: next, state: null });
        at++;
        changed();
      },
    },
    history: {
      get state() {
        return entries[at].state;
      },
      replaceState(state: unknown, _unused: string, url?: string) {
        entries[at] = { hash: url ?? entries[at].hash, state };
      },
      go(delta: number) {
        if (!entries[at + delta]) return;
        at += delta;
        changed();
      },
    },
    listen(listener: () => void) {
      changed = listener;
    },
  };
}

const lost = { title: 'Lost?', text: 'Yes', leave: 'Leave' };

Deno.test('links, Back and Forward are followed', () => {
  const browser = fakeBrowser('#/');
  const navigation = createNavigation(browser);
  navigation.open('#/devices');
  navigation.open('#/people');
  assertEquals(navigation.place.get(), '#/people');
  browser.history.go(-2);
  assertEquals(navigation.place.get(), '#/');
  browser.history.go(1);
  assertEquals(navigation.place.get(), '#/devices');
});

Deno.test('unsaved work holds a link until the person decides', () => {
  const browser = fakeBrowser('#/a');
  const navigation = createNavigation(browser);
  navigation.protect(() => lost);
  assertEquals(navigation.guarded(), true);
  navigation.open('#/b');
  assertEquals(navigation.place.get(), '#/a');
  assertEquals(browser.location.hash, '#/a');
  assertEquals(navigation.question.get(), lost);
  navigation.stay();
  assertEquals(navigation.question.get(), null);
  assertEquals(navigation.place.get(), '#/a');
  navigation.open('#/b');
  navigation.leave();
  assertEquals(navigation.place.get(), '#/b');
  assertEquals(browser.location.hash, '#/b');
  assertEquals(navigation.guarded(), false);
});

Deno.test('unsaved work holds Back too, and leaving goes back', () => {
  const browser = fakeBrowser('#/a');
  const navigation = createNavigation(browser);
  navigation.open('#/b');
  navigation.open('#/c');
  navigation.protect(() => lost);
  browser.history.go(-2);
  assertEquals(browser.location.hash, '#/c');
  assertEquals(navigation.place.get(), '#/c');
  navigation.leave();
  assertEquals(navigation.place.get(), '#/a');
  assertEquals(browser.at(), 0);
});

Deno.test('a guard that has nothing to say lets go', () => {
  const navigation = createNavigation(fakeBrowser('#/a'));
  navigation.protect(() => null);
  assertEquals(navigation.guarded(), false);
  navigation.open('#/b');
  assertEquals(navigation.place.get(), '#/b');
  navigation.protect(() => lost);
  navigation.release();
  navigation.open('#/c');
  assertEquals(navigation.place.get(), '#/c');
});

Deno.test('a replaced place is not a step of its own', () => {
  const browser = fakeBrowser('#/a');
  const navigation = createNavigation(browser);
  navigation.open('#/b');
  navigation.replace('#/c');
  assertEquals(browser.entries.length, 2);
  browser.history.go(-1);
  assertEquals(navigation.place.get(), '#/a');
});

Deno.test('addresses and pages belong together', () => {
  assertEquals(address('device', 'a/b c'), '#/devices/a%2Fb%20c');
  assertEquals(parseRoute(address('device', 'a/b $& c')), {
    page: 'device',
    id: 'a/b $& c',
  });
  assertEquals(parseRoute(''), { page: 'home', id: '' });
  assertEquals(parseRoute('#/devices/add'), { page: 'addDevice', id: '' });
  assertEquals(parseRoute('#/nothing'), null);
  assertEquals(parseRoute('#/devices/%E0%A4%A'), null);
});

Deno.test('a member only gets to their own pages', () => {
  const start = { page: 'myDevices', id: '' };
  assertEquals<unknown>(allowedRoute(parseRoute('#/people'), 'member'), start);
  assertEquals<unknown>(allowedRoute(parseRoute(''), 'member'), start);
  assertEquals(
    allowedRoute(parseRoute('#/my/calendars'), 'member')?.page,
    'myCalendars',
  );
  assertEquals(allowedRoute(parseRoute('#/people'), 'admin')?.page, 'people');
  assertEquals(
    allowedRoute(parseRoute('#/setup/person'), 'admin')?.page,
    'home',
  );
  assertEquals(allowedRoute(null, 'admin'), null);
});

Deno.test('a quick answer waits until the browser has gone back', () => {
  const browser = fakeBrowser('#/a');
  const later: (() => void)[] = [];
  const { go } = browser.history;
  browser.history.go = (delta) => void later.push(() => go(delta));
  const navigation = createNavigation(browser);
  navigation.protect(() => lost);
  navigation.open('#/b');
  navigation.leave();
  while (later.length) later.shift()!();
  assertEquals(navigation.place.get(), '#/b');
  assertEquals(browser.location.hash, '#/b');
});
