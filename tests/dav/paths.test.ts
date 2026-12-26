import { assertEquals } from '@std/assert';
import {
  collectionHref,
  homeHref,
  isCollectionPath,
  itemHref,
  parsePath,
  pathOfHref,
  principalHref,
  type Target,
} from '#altay/dav/paths.ts';

Deno.test('every kind of URL is recognized', () => {
  const cases: [string, Target][] = [
    ['/', { kind: 'discovery', href: '/' }],
    ['/.well-known/caldav', {
      kind: 'discovery',
      href: '/.well-known/caldav',
    }],
    ['/.well-known/carddav/', {
      kind: 'discovery',
      href: '/.well-known/carddav/',
    }],
    ['/dav', { kind: 'root' }],
    ['/dav/', { kind: 'root' }],
    ['/dav/principals', { kind: 'principals' }],
    ['/dav/principals/anna/', { kind: 'principal', user: 'anna' }],
    ['/dav/calendars/', { kind: 'homes', type: 'calendar' }],
    ['/dav/contacts/anna', { kind: 'home', type: 'contacts', user: 'anna' }],
    ['/dav/calendars/anna/work/', {
      kind: 'collection',
      type: 'calendar',
      user: 'anna',
      path: 'work',
    }],
    ['/dav/calendars/a%40b.c/WORK/x%20%2B.ics', {
      kind: 'item',
      type: 'calendar',
      user: 'a@b.c',
      path: 'work',
      name: 'x +.ics',
    }],
  ];
  for (const [path, target] of cases) assertEquals(parsePath(path), target);
});

Deno.test('other URLs are unknown', () => {
  for (
    const path of [
      '/.well-known/',
      '/.well-known/caldav/x',
      '/davx',
      '/dav/other/',
      '/dav//anna',
      '/dav/principals/anna/x',
      '/dav/calendars/anna/work/a.ics/',
      '/dav/calendars/anna/work/a/b',
      '/dav/calendars/anna/work/a%2Fb',
      '/dav/calendars/anna/work/a%00b',
      '/dav/calendars/anna/work/%FF',
    ]
  ) assertEquals(parsePath(path), { kind: 'unknown' }, path);
});

Deno.test('hrefs lead back to the same resource', () => {
  const name = "\u00fc @:;%'.ics";
  assertEquals(
    parsePath(itemHref('calendar', 'a b@c', 'work', name)),
    { kind: 'item', type: 'calendar', user: 'a b@c', path: 'work', name },
  );
  assertEquals(principalHref('a@b'), '/dav/principals/a%40b/');
  assertEquals(homeHref('contacts', 'anna'), '/dav/contacts/anna/');
  assertEquals(
    collectionHref('calendar', 'anna', 'work'),
    '/dav/calendars/anna/work/',
  );
});

Deno.test('collection names of the store', () => {
  assertEquals(isCollectionPath('a-1'), true);
  assertEquals(isCollectionPath('a'.repeat(64)), true);
  for (const path of ['', 'A', 'a.b', 'a b', 'a'.repeat(65)]) {
    assertEquals(isCollectionPath(path), false, path);
  }
});

Deno.test('an href is a path or an http URL', () => {
  assertEquals(pathOfHref(' /dav/a%40b '), '/dav/a%40b');
  assertEquals(pathOfHref('https://host:1/dav/x'), '/dav/x');
  assertEquals(pathOfHref('mailto:a@b'), null);
  assertEquals(pathOfHref('dav/x'), null);
});
