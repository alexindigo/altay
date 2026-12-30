import { assertEquals } from '@std/assert';
import { createNavigation } from '../../web/src/client/navigation.ts';
import { createUnsaved } from '../../web/src/client/unsaved.ts';
import {
  address,
  allowedRoute,
  parseRoute,
} from '../../web/src/client/routes.ts';

/**
 * The history of a browser. A move happens at once, but the page is told later, as real browsers do it, so several
 * moves can be over before it hears of the first.
 */
function fakeBrowser(hash = '') {
  type Entry = { hash: string; state: unknown };
  const entries: Entry[] = [{ hash, state: null }];
  let at = 0;
  let untold = 0;
  let moved = () => {};
  const put = (entry: Entry) => {
    entries.splice(++at, Infinity, entry);
  };
  return {
    entries,
    at: () => at,
    location: {
      get hash() {
        return entries[at].hash;
      },
    },
    history: {
      get state() {
        return entries[at].state;
      },
      pushState: (state: unknown, _: string, url: string) =>
        put({ state, hash: url === '#' ? '' : url }),
      replaceState(state: unknown, _?: string, url = entries[at].hash) {
        entries[at] = { state, hash: url === '#' ? '' : url };
      },
    },
    listen(listener: () => void) {
      moved = listener;
    },
    /** Back or Forward. */
    go(delta: number) {
      if (!entries[at + delta]) return;
      at += delta;
      untold++;
    },
    /** An address that was typed. */
    type(next: string) {
      if (next === entries[at].hash) return;
      put({ hash: next, state: null });
      untold++;
    },
    tell() {
      for (; untold; untold--) moved();
    },
  };
}

const lost = { title: 'Lost?', text: 'Yes', leave: 'Leave' };

Deno.test('who has nothing to lose any more ends only the own question', () => {
  const browser = fakeBrowser('#/devices/a');
  const navigation = createNavigation(browser);
  const other = { ...lost, title: 'And this?' };
  const endForm = navigation.protect(() => lost);
  const endSetup = navigation.protect(() => other);
  navigation.open('#/');
  // The latest first. While somebody is asked, it can end.
  assertEquals(navigation.question.get(), other);
  endSetup();
  assertEquals(navigation.question.get(), lost);
  assertEquals(navigation.guarded(), true);
  navigation.stay();
  endForm();
  endForm();
  assertEquals(navigation.guarded(), false);
  navigation.open('#/');
  assertEquals(navigation.place.get(), '#/');
  // What a page that is gone ends late does not touch the page after it.
  const late = navigation.protect(() => lost);
  navigation.release();
  navigation.open('#/people');
  navigation.protect(() => other);
  late();
  assertEquals(navigation.guarded(), true);
});

Deno.test('links, Back and Forward are followed', () => {
  const browser = fakeBrowser('#/');
  const navigation = createNavigation(browser);
  navigation.open('#/devices');
  navigation.open('#/people');
  assertEquals(navigation.place.get(), '#/people');
  browser.go(-2);
  browser.tell();
  assertEquals(navigation.place.get(), '#/');
  browser.go(1);
  browser.tell();
  assertEquals(navigation.place.get(), '#/devices');
});

Deno.test('the browser does not move for a link before the answer', () => {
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
  navigation.open('#/b');
  navigation.leave();
  assertEquals(navigation.place.get(), '#/b');
  assertEquals(browser.entries.map(({ hash }) => hash), ['#/a', '#/b']);
  assertEquals(navigation.guarded(), false);
});

Deno.test('after Back and "stay", Back leads to the same page again', () => {
  const browser = fakeBrowser('#/a');
  const navigation = createNavigation(browser);
  navigation.open('#/b');
  navigation.open('#/c');
  navigation.protect(() => lost);
  for (let times = 0; times < 3; times++) {
    browser.go(-1);
    browser.tell();
    assertEquals(navigation.place.get(), '#/c');
    assertEquals(navigation.question.get(), lost);
    navigation.stay();
    assertEquals(browser.location.hash, '#/c');
    assertEquals(browser.entries.map(({ hash }) => hash), [
      '#/a',
      '#/b',
      '#/c',
    ]);
  }
  browser.go(-1);
  browser.tell();
  navigation.leave();
  assertEquals(navigation.place.get(), '#/b');
  assertEquals(browser.at(), 1);
});

Deno.test('two moves before the page hears of the first', () => {
  const browser = fakeBrowser('#/a');
  const navigation = createNavigation(browser);
  navigation.protect(() => lost);
  browser.type('#/b');
  browser.type('#/c');
  browser.tell();
  assertEquals(navigation.place.get(), '#/a');
  navigation.stay();
  assertEquals(browser.location.hash, '#/a');
  browser.type('#/b');
  browser.type('#/c');
  browser.tell();
  navigation.leave();
  assertEquals(navigation.place.get(), '#/c');
});

Deno.test('anything that ends the page is asked about, and can fail', () => {
  const navigation = createNavigation(fakeBrowser('#/a'));
  let done = 0;
  navigation.ask(() => done++);
  assertEquals(done, 1);
  navigation.protect(() => lost);
  navigation.ask(() => done++);
  navigation.stay();
  assertEquals(done, 1);
  navigation.ask(() => done++);
  navigation.leave();
  assertEquals(done, 2);
  // The page is still there, and so is what was typed.
  assertEquals(navigation.guarded(), true);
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

Deno.test('a question ends when there is nothing to lose any more', () => {
  const browser = fakeBrowser('#/a');
  const navigation = createNavigation(browser);
  navigation.open('#/b');
  navigation.protect(() => lost);
  browser.go(-1);
  browser.tell();
  navigation.release();
  assertEquals(navigation.question.get(), null);
  assertEquals(navigation.place.get(), '#/a');
});

Deno.test('a replaced place is not a step of its own', () => {
  const browser = fakeBrowser('#/a');
  const navigation = createNavigation(browser);
  navigation.open('#/b');
  navigation.replace('#/c');
  assertEquals(browser.entries.length, 2);
  browser.go(-1);
  browser.tell();
  assertEquals(navigation.place.get(), '#/a');
});

/** The same numbers for the same seed. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return Math.floor(state / 4294967296 * sides);
  };
}

Deno.test('one form is saved while Back asks about another one', () => {
  const browser = fakeBrowser('#/');
  const navigation = createNavigation(browser);
  const changed = createUnsaved(navigation, lost);
  const [name, password] = [{}, {}];
  navigation.open('#/people/a');
  changed(name, true);
  changed(password, true);
  browser.go(-1);
  browser.tell();
  assertEquals(navigation.question.get(), lost);
  changed(name, false);
  assertEquals(navigation.question.get(), lost);
  assertEquals(navigation.place.get(), '#/people/a');
  // With the last one there is nothing to ask any more.
  changed(password, false);
  assertEquals(navigation.question.get(), null);
  assertEquals(navigation.place.get(), '#/');
});

Deno.test('any sequence of moves and answers keeps the page and its work', () => {
  for (let seed = 1; seed <= 3000; seed++) {
    const roll = dice(seed);
    const browser = fakeBrowser('#/0');
    const navigation = createNavigation(browser);
    const { place, question } = navigation;
    const forms = [{}, {}];
    const typed = new Set<object>();
    let changed = createUnsaved(navigation, lost);
    const story: string[] = [];
    const hash = () => `#/${roll(6)}`;
    const check = (right: boolean, what: string) => {
      if (!right) throw new Error(`Seed ${seed}: ${what}\n${story.join('\n')}`);
    };
    /** Something that must not lose typed work. */
    const safely = (name: string, step: () => void) => {
      const before = place.get();
      step();
      story.push(
        `${name}: page ${place.get()}, browser ${browser.location.hash}, question ${!!question
          .get()}`,
      );
      check(!typed.size || place.get() === before, 'typed work was lost');
    };
    for (let step = 0; step < 40; step++) {
      const next = hash();
      const steps: (() => void)[] = [
        () => safely(`open ${next}`, () => navigation.open(next)),
        () => safely('back', () => browser.go(-1 - roll(3))),
        () => safely('forward', () => browser.go(1 + roll(3))),
        () => safely(`type ${next}`, () => browser.type(next)),
        () => safely('tell', browser.tell),
        () => {
          const form = roll(2);
          story.push(`typed in ${form}`);
          typed.add(forms[form]);
          changed(forms[form], true);
        },
        () => {
          if (!question.get()) return;
          const before = place.get();
          safely('stay', navigation.stay);
          check(place.get() === before, 'stay changed the page');
          check(browser.location.hash === before, 'stay left the address');
          check(!question.get(), 'the question stayed');
        },
        () => {
          if (!question.get()) return;
          const before = place.get();
          navigation.leave();
          story.push(`leave: page ${place.get()}`);
          check(place.get() === browser.location.hash, 'leave went elsewhere');
          check(!question.get(), 'the question stayed');
          // Somebody can open the page that is there already. Then it stays, with what is typed in it.
          if (navigation.guarded()) {
            return check(place.get() === before, 'still guarded');
          }
          // Another page, with forms of its own.
          typed.clear();
          changed = createUnsaved(navigation, lost);
        },
        () => {
          // The last one can let the page go to where the browser is.
          const form = roll(2);
          typed.delete(forms[form]);
          safely(`saved ${form}`, () => changed(forms[form], false));
          check(navigation.guarded() === typed.size > 0, 'guarded wrongly');
        },
        () => {
          typed.clear();
          navigation.release();
          changed = createUnsaved(navigation, lost);
          story.push('nothing to lose');
        },
      ];
      steps[roll(steps.length)]();
      if (roll(3)) continue;
      safely('tell', browser.tell);
      check(
        !!question.get() || place.get() === browser.location.hash,
        'page and address differ, and nobody asks',
      );
      check(!question.get() || typed.size > 0, 'a question about nothing');
    }
    // Whatever has happened: it still goes where it is told to.
    typed.clear();
    navigation.release();
    browser.tell();
    navigation.open('#/end');
    check(place.get() === '#/end', 'stuck');
    const below = browser.entries[browser.at() - 1].hash;
    browser.go(-1);
    browser.tell();
    check(place.get() === below, 'Back is stuck');
  }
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
